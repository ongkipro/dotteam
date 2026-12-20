import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { createAuth } from "../../src/lib/auth/create-auth";
import worker from "../../worker/index";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  resetAuthTables,
  signIn,
} from "./auth-fixtures";
import { resetFileEvidenceTables } from "./files-evidence";

// TASK-009 file lifecycle fixtures, with TASK-042 idempotency keys and
// audit/receipt counters. Synthetic users and bytes only.

export const FILES_API_PATH = "/api/v1/files";
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

let ipCounter = 0;
/** A fresh client IP per sign-in keeps each one in its own rate-limit bucket. */
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${ipCounter % 250}`;
}

export async function deleteAllObjects(): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.FILES.list({ cursor });
    if (page.objects.length > 0) {
      await env.FILES.delete(page.objects.map((object) => object.key));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function listObjectKeys(): Promise<string[]> {
  const page = await env.FILES.list();
  return page.objects.map((object) => object.key);
}

/**
 * Clears TASK-058 evidence and its project/team graph, then file rows
 * (children first), identity tables and the local R2 bucket.
 */
export async function resetFilesState(): Promise<void> {
  await resetFileEvidenceTables();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM file_revision"),
    env.DB.prepare("DELETE FROM file_object"),
    env.DB.prepare("DELETE FROM upload_reservation"),
  ]);
  await resetAuthTables();
  await deleteAllObjects();
}

export interface TestMember {
  userId: string;
  cookie: string;
}

async function signInCookie(email: string, password: string): Promise<string> {
  const response = await signIn({ email, password }, { ip: nextIp() });
  if (response.status !== 200) {
    throw new Error(`sign-in for ${email} failed with ${response.status}`);
  }
  return cookieHeaderFrom(response);
}

export async function bootstrapSignedInOwner(): Promise<TestMember> {
  const result = await bootstrapTestOwner();
  if (!result.ok) {
    throw new Error("owner bootstrap refused");
  }
  return {
    userId: result.userId,
    cookie: await signInCookie(TEST_OWNER.email, TEST_OWNER.password),
  };
}

/**
 * Inserts an active non-owner member with a credential account directly in
 * D1 (the invitation flow belongs to TASK-008) and signs them in.
 */
export async function createSignedInMember(
  role: "director" | "cto" | "staff",
  email: string,
): Promise<TestMember> {
  const password = "synthetic-member-passphrase-1";
  const context = await createAuth(env).$context;
  const passwordHash = await context.password.hash(password);
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 0)").bind(
      userId,
      `Synthetic ${role}`,
      email,
    ),
    env.DB.prepare(
      "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, ?)",
    ).bind(crypto.randomUUID(), userId, userId, passwordHash),
    env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, 'active')").bind(
      crypto.randomUUID(),
      userId,
      role,
    ),
  ]);
  return { userId, cookie: await signInCookie(email, password) };
}

export async function setMemberStatus(
  userId: string,
  status: "active" | "suspended" | "removed",
): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, userId).run();
}

export async function setMemberRole(userId: string, role: "director" | "cto" | "staff"): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = ? WHERE user_id = ?").bind(role, userId).run();
}

// Synthetic payloads: real leading signatures followed by filler bytes.
function bytesWithPrefix(prefix: readonly number[], length: number, fill: number): Uint8Array {
  const bytes = new Uint8Array(length).fill(fill);
  bytes.set(prefix);
  return bytes;
}

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
export const JPEG_SIGNATURE = [0xff, 0xd8, 0xff, 0xe0] as const;

export function syntheticPng(length = 2048, fill = 0x11): Uint8Array {
  return bytesWithPrefix(PNG_SIGNATURE, length, fill);
}

export function syntheticJpeg(length = 3072, fill = 0x22): Uint8Array {
  return bytesWithPrefix(JPEG_SIGNATURE, length, fill);
}

export function syntheticPdf(length = 1024): Uint8Array {
  return bytesWithPrefix([...new TextEncoder().encode("%PDF-1.7\n")], length, 0x20);
}

export function syntheticWebp(length = 512): Uint8Array {
  const riff = [...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")];
  return bytesWithPrefix(riff, length, 0x33);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ChunkedStreamOptions {
  chunkSize?: number;
  /** Error the stream (a dropped client) once this many bytes were delivered. */
  errorAfterBytes?: number;
  /** Runs once before the chunk that starts at or after this offset. */
  beforeOffset?: { offset: number; run: () => Promise<void> };
}

export interface TrackedStream {
  stream: ReadableStream<Uint8Array>;
  /** Bytes the consumer has pulled so far. */
  readonly deliveredBytes: number;
}

/** Lazily yields `totalBytes` bytes (`source` first, then `fill`) without buffering them. */
export function chunkedStream(
  source: Uint8Array,
  totalBytes: number = source.byteLength,
  { chunkSize = 16 * 1024, errorAfterBytes, beforeOffset }: ChunkedStreamOptions = {},
  fill = 0,
): TrackedStream {
  let delivered = 0;
  let hookRan = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (errorAfterBytes !== undefined && delivered >= errorAfterBytes) {
        controller.error(new Error("synthetic client disconnect"));
        return;
      }
      if (delivered >= totalBytes) {
        controller.close();
        return;
      }
      if (beforeOffset && !hookRan && delivered >= beforeOffset.offset) {
        hookRan = true;
        await beforeOffset.run();
      }
      const size = Math.min(chunkSize, totalBytes - delivered);
      const chunk = new Uint8Array(size).fill(fill);
      if (delivered < source.byteLength) {
        chunk.set(source.subarray(delivered, Math.min(source.byteLength, delivered + size)));
      }
      delivered += size;
      controller.enqueue(chunk);
    },
  });
  return {
    stream,
    get deliveredBytes() {
      return delivered;
    },
  };
}

export interface UploadOptions {
  cookie?: string;
  filename?: string;
  body: Uint8Array | ReadableStream<Uint8Array>;
  /** Defaults to the byte length of a `Uint8Array` body; `null` omits the header. */
  contentLength?: string | null;
  /** Replace this attachment instead of creating one. */
  fileId?: string;
  /** `Origin` request header; defaults to the serving origin, `null` omits it. */
  origin?: string | null;
  /** `Idempotency-Key` header; defaults to a fresh key, `null` omits it. */
  idempotencyKey?: string | null;
}

/**
 * Sends an upload straight to the Worker `fetch` handler, so tests control
 * `Content-Length` independently of the body (a lying client) and can stream
 * or error the body mid-way.
 */
export async function sendUpload({
  cookie,
  filename,
  body,
  contentLength,
  fileId,
  origin = AUTH_ORIGIN,
  idempotencyKey = crypto.randomUUID(),
}: UploadOptions): Promise<Response> {
  const path = fileId ? `${FILES_API_PATH}/${fileId}/revisions` : FILES_API_PATH;
  const url = new URL(`${AUTH_ORIGIN}${path}`);
  if (filename !== undefined) {
    url.searchParams.set("filename", filename);
  }
  const headers = new Headers({ "Content-Type": "application/octet-stream" });
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  if (origin !== null) {
    headers.set("Origin", origin);
  }
  if (idempotencyKey !== null) {
    headers.set(IDEMPOTENCY_KEY_HEADER, idempotencyKey);
  }
  const length =
    contentLength === undefined && body instanceof Uint8Array ? String(body.byteLength) : contentLength;
  if (length !== null && length !== undefined) {
    headers.set("Content-Length", length);
  }
  return callWorker(new Request(url, { method: "POST", headers, body }));
}

export interface FileRequestOptions {
  /** Origin the request URL is served on; defaults to `BETTER_AUTH_URL`. */
  servingOrigin?: string;
  /**
   * `Origin` request header. Defaults to what a same-origin browser sends:
   * the serving origin on `DELETE`, nothing on `GET`. `null` omits it.
   */
  origin?: string | null;
  /** `Idempotency-Key` header; defaults to a fresh key on `DELETE`, none on `GET`. `null` omits it. */
  idempotencyKey?: string | null;
  /** Bindings the Worker sees; defaults to the test `env` (a tracing wrapper in TASK-058 tests). */
  workerEnv?: typeof env;
}

export function sendFileRequest(
  method: "GET" | "DELETE",
  path: string,
  cookie?: string,
  { servingOrigin = AUTH_ORIGIN, origin, idempotencyKey, workerEnv = env }: FileRequestOptions = {},
): Promise<Response> {
  const headers = new Headers();
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  const key = idempotencyKey === undefined ? (method === "DELETE" ? crypto.randomUUID() : null) : idempotencyKey;
  if (key !== null) {
    headers.set(IDEMPOTENCY_KEY_HEADER, key);
  }
  const originHeader = origin === undefined ? (method === "GET" ? null : servingOrigin) : origin;
  if (originHeader !== null) {
    headers.set("Origin", originHeader);
  }
  return callWorker(new Request(`${servingOrigin}${path}`, { method, headers }), workerEnv);
}

async function callWorker(
  request: Request<unknown, IncomingRequestCfProperties>,
  workerEnv: typeof env = env,
): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export interface UploadedFileBody {
  ok: true;
  file: { id: string };
  revision: {
    id: string;
    revisionNumber: number;
    filename: string;
    contentType: string;
    byteSize: number;
    sha256: string;
  };
}

export interface ReservationRow {
  id: string;
  kind: string;
  file_object_id: string;
  object_key: string;
  status: string;
  failure_reason: string | null;
  declared_byte_size: number;
  created_at: string;
}

export async function listReservations(): Promise<ReservationRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, kind, file_object_id, object_key, status, failure_reason, declared_byte_size, created_at FROM upload_reservation ORDER BY created_at, id",
  ).all<ReservationRow>();
  return results;
}

export async function countFileRows(): Promise<{ objects: number; revisions: number }> {
  const row = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM file_object) AS objects, (SELECT COUNT(*) FROM file_revision) AS revisions",
  ).first<{ objects: number; revisions: number }>();
  return row ?? { objects: 0, revisions: 0 };
}

/** Every row and object a file write can leave behind (TASK-042 counts). */
export interface FileLedgerCounts {
  reservations: number;
  objects: number;
  revisions: number;
  fileAuditEvents: number;
  receipts: number;
  r2Objects: number;
}

export async function countFileLedger(): Promise<FileLedgerCounts> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM upload_reservation) AS reservations,
            (SELECT COUNT(*) FROM file_object) AS objects,
            (SELECT COUNT(*) FROM file_revision) AS revisions,
            (SELECT COUNT(*) FROM audit_event WHERE resource_type = 'file_object') AS fileAuditEvents,
            (SELECT COUNT(*) FROM mutation_receipt) AS receipts`,
  ).first<Omit<FileLedgerCounts, "r2Objects">>();
  if (!row) {
    throw new Error("file ledger count returned no row");
  }
  return { ...row, r2Objects: (await listObjectKeys()).length };
}

export interface AuditEventRow {
  id: string;
  actor_id: string;
  transport: string;
  action: string;
  resource_type: string;
  resource_id: string;
  resource_version: number;
  mutation_id: string;
  payload_json: string;
  occurred_at: string;
}

/** File audit events in insertion order (the owner bootstrap writes its own event). */
export async function listFileAuditEvents(): Promise<AuditEventRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM audit_event WHERE action LIKE 'file.%' OR resource_type = 'file_object' ORDER BY rowid",
  ).all<AuditEventRow>();
  return results;
}

export interface ReceiptRow {
  id: string;
  actor_id: string;
  idempotency_key: string;
  operation: string;
  payload_digest: string;
  mutation_id: string;
  resource_type: string;
  resource_id: string;
  resource_version: number;
  result_json: string;
  created_at: string;
}

export async function findReceipt(actorId: string, idempotencyKey: string): Promise<ReceiptRow | null> {
  return env.DB.prepare("SELECT * FROM mutation_receipt WHERE actor_id = ? AND idempotency_key = ?")
    .bind(actorId, idempotencyKey)
    .first<ReceiptRow>();
}
