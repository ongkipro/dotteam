import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { clientSnapshotSchema, type ClientSnapshot } from "@dotteam/shared/contracts/client-journey";
import type { FileContentType } from "../../src/db/files-schema";
import { generateShareLinkToken, hashShareLinkToken } from "../../src/lib/client-journey/share-link-token";
import worker from "../../worker/index";
import { FIXTURE_NOW, renderFixture } from "../e2e/fixtures/client-journey/render-fixtures";
import { AUTH_ORIGIN } from "./auth-fixtures";
import { resetClientJourneyTables } from "./db-client-journey-reset";
import { resetFilesState, sha256Hex, syntheticPdf, syntheticPng } from "./files-fixtures";

// Synthetic TASK-102 rows for the public `/p/*` tests, written straight to D1
// and R2 as the publish, sharing and archive commands would leave them, so the
// suite needs no TASK-100 or TASK-101 API. Every internal text carries
// `SENTINEL`, which no public byte or header may contain.

/** The Worker clock of these tests: 24 Dec 2026, 09:00 WIB. */
export const PUBLIC_NOW = FIXTURE_NOW;
export const PUBLIC_USER = "usr-SENTINEL-publisher";
/** Internal wording and ids that must never reach a `/p/*` response. */
export const INTERNAL_MARK = /SENTINEL/i;
const STAMP = "2026-12-23T07:05:00Z";
const IMAGE = "homepageDesignAsset01";
const PDF = "contentPlanDocument03";
const LINK = "stagingPreviewLink004";

export interface PublicFile {
  readonly fileId: string;
  readonly revisionId: string;
  readonly objectKey: string;
  readonly bytes: Uint8Array;
}

export interface PublicProject {
  readonly projectId: string;
  readonly journeyId: string;
}

export interface PublishedVersion {
  readonly publicationId: string;
  readonly snapshot: ClientSnapshot;
  /** Public asset ids of this version's deliverables. */
  readonly assets: { readonly image: string; readonly pdf: string; readonly link: string };
  readonly image: PublicFile;
  readonly pdf: PublicFile;
}

export async function resetPublicJourneyState(): Promise<void> {
  await resetClientJourneyTables();
  await resetFilesState();
  await env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, 'SENTINEL Publisher', 'sentinel@dotteam.test')")
    .bind(PUBLIC_USER)
    .run();
}

/** A project with a client journey and nothing published. */
export async function insertPublicProject(key: string): Promise<PublicProject> {
  const projectId = `prj-SENTINEL-${key}`;
  const journeyId = `cj-SENTINEL-${key}`;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    ).bind(projectId, `SENTINEL ${key}`, `sentinel ${key}`, PUBLIC_USER, PUBLIC_USER),
    env.DB.prepare(
      "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES (?, ?, ?, ?)",
    ).bind(journeyId, projectId, JSON.stringify({ headline: "SENTINEL draft" }), PUBLIC_USER),
  ]);
  return { projectId, journeyId };
}

/** An attached single-revision file with its R2 bytes. */
export async function insertPublicFile(
  key: string,
  contentType: FileContentType,
  bytes: Uint8Array,
): Promise<PublicFile> {
  const fileId = `file-SENTINEL-${key}`;
  const revisionId = `${fileId}-r1`;
  const objectKey = `files/${fileId}/${revisionId}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES (?, 'create', ?, ?, 'SENTINEL-internal-name.bin', ?, 'attached', ?)`,
    ).bind(revisionId, fileId, objectKey, bytes.byteLength, PUBLIC_USER),
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES (?, ?)").bind(fileId, PUBLIC_USER),
    env.DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES (?, ?, 1, ?, 'SENTINEL-internal-name.bin', ?, ?, ?, ?)`,
    ).bind(revisionId, fileId, objectKey, contentType, bytes.byteLength, await sha256Hex(bytes), PUBLIC_USER),
  ]);
  await env.FILES.put(objectKey, bytes);
  return { fileId, revisionId, objectKey, bytes };
}

export async function insertPublicationRow(input: {
  publicationId: string;
  projectId: string;
  pubVersion: number;
  payloadJson: string;
  publishedAt: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_publication
       (id, project_id, pub_version, payload_json, content_hash, source_versions_json, change_note, published_by_user_id, published_at)
     VALUES (?, ?, ?, ?, ?, '{"signature":"SENTINEL"}', 'SENTINEL change note', ?, ?)`,
  )
    .bind(
      input.publicationId,
      input.projectId,
      input.pubVersion,
      input.payloadJson,
      "d".repeat(64),
      PUBLIC_USER,
      input.publishedAt,
    )
    .run();
}

export async function setCurrentPublication(projectId: string, publicationId: string | null): Promise<void> {
  await env.DB.prepare("UPDATE client_journey SET current_publication_id = ?, last_published_at = ? WHERE project_id = ?")
    .bind(publicationId, STAMP, projectId)
    .run();
}

export async function insertPublicAsset(
  publicationId: string,
  projectId: string,
  publicId: string,
  kind: "image" | "pdf" | "link",
  fileRevisionId: string | null,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_publication_asset (id, publication_id, project_id, public_id, kind, file_revision_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(assetRowId(publicationId, publicId), publicationId, projectId, publicId, kind, fileRevisionId)
    .run();
}

function assetRowId(publicationId: string, publicId: string): string {
  return `asset-${publicationId}-${publicId}`;
}

/**
 * Publishes version `pubVersion` as the current one: an image, a pdf and a
 * link deliverable with ids of their own, and versions `1..pubVersion - 1` in
 * the release log.
 */
export async function publishVersion(
  { projectId }: PublicProject,
  pubVersion: number,
  overrides: Partial<ClientSnapshot> = {},
): Promise<PublishedVersion> {
  const key = `${projectId}-v${pubVersion}`;
  const publicationId = `pub-${key}`;
  const suffix = `_${projectId.slice(-1)}${pubVersion}`;
  const assets = { image: `${IMAGE}${suffix}`, pdf: `${PDF}${suffix}`, link: `${LINK}${suffix}` };
  const image = await insertPublicFile(`${key}-image`, "image/png", syntheticPng(2048, pubVersion));
  const pdf = await insertPublicFile(`${key}-pdf`, "application/pdf", syntheticPdf());
  const snapshot = clientSnapshotSchema.parse({
    ...renderFixture("finite-50").snapshot,
    pubVersion,
    headline: `Client headline ${projectId.slice(-1)} v${pubVersion}`,
    deliverables: [
      { kind: "image", assetId: assets.image, title: "Homepage design", altText: "Homepage", available: true },
      { kind: "pdf", assetId: assets.pdf, title: "Content plan", available: true },
      { kind: "link", assetId: assets.link, title: "Staging preview", url: "https://staging.example.com/northwind", available: true },
    ],
    releaseLog: Array.from({ length: pubVersion - 1 }, (_, index) => {
      const version = pubVersion - 1 - index;
      return { version, publishedAt: "2026-12-09T03:00:00Z", headline: `Log headline ${version}`, summary: `Log summary ${version}` };
    }),
    ...overrides,
  });
  await insertPublicationRow({
    publicationId,
    projectId,
    pubVersion,
    payloadJson: JSON.stringify(snapshot),
    publishedAt: snapshot.publishedAt,
  });
  await insertPublicAsset(publicationId, projectId, assets.image, "image", image.revisionId);
  await insertPublicAsset(publicationId, projectId, assets.pdf, "pdf", pdf.revisionId);
  await insertPublicAsset(publicationId, projectId, assets.link, "link", null);
  await setCurrentPublication(projectId, publicationId);
  return { publicationId, snapshot, assets, image, pdf };
}

export interface PublicLink {
  readonly linkId: string;
  readonly token: string;
}

/** An active link; `pinnedPublicationId` makes it the `Final Handover` link (default expiry 30 days). */
export async function insertPublicLink(
  projectId: string,
  options: { expiresAt?: string | null; pinnedPublicationId?: string } = {},
): Promise<PublicLink> {
  const token = generateShareLinkToken();
  const linkId = `link-SENTINEL-${crypto.randomUUID()}`;
  const pinned = options.pinnedPublicationId ?? null;
  await env.DB.prepare(
    `INSERT INTO share_link (id, project_id, token_hash, label, expires_at, final_handover, pinned_publication_id, created_by_user_id)
     VALUES (?, ?, ?, 'SENTINEL label', ?, ?, ?, ?)`,
  )
    .bind(
      linkId,
      projectId,
      await hashShareLinkToken(token),
      options.expiresAt ?? (pinned === null ? null : "2027-01-23T02:00:00Z"),
      pinned === null ? 0 : 1,
      pinned,
      PUBLIC_USER,
    )
    .run();
  return { linkId, token };
}

export async function revokePublicLink(linkId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE share_link SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ?, revoke_reason = 'SENTINEL reason'
     WHERE id = ?`,
  )
    .bind(STAMP, PUBLIC_USER, linkId)
    .run();
}

/** Inserts the withdrawal row only; the journey pointer keeps naming the publication. */
export async function withdrawPublicVersion(publicationId: string, projectId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_publication_withdrawal (id, publication_id, project_id, reason, withdrawn_by_user_id)
     VALUES (?, ?, ?, 'SENTINEL reason', ?)`,
  )
    .bind(crypto.randomUUID(), publicationId, projectId, PUBLIC_USER)
    .run();
}

export async function withdrawPublicAsset(publicationId: string, publicId: string, projectId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO client_asset_withdrawal (id, asset_id, project_id, reason, withdrawn_by_user_id)
     VALUES (?, ?, ?, 'SENTINEL reason', ?)`,
  )
    .bind(crypto.randomUUID(), assetRowId(publicationId, publicId), projectId, PUBLIC_USER)
    .run();
}

export async function tombstonePublicFile(fileId: string): Promise<void> {
  await env.DB.prepare("UPDATE file_object SET deleted_at = ?, deleted_by_user_id = ? WHERE id = ?")
    .bind(STAMP, PUBLIC_USER, fileId)
    .run();
}

export async function setPublicProjectArchived(projectId: string, archived: boolean): Promise<void> {
  await env.DB.prepare("UPDATE project SET archived_at = ?, archived_by_user_id = ? WHERE id = ?")
    .bind(archived ? STAMP : null, archived ? PUBLIC_USER : null, projectId)
    .run();
}

export async function setPublicCadence(projectId: string, cadenceDays: number): Promise<void> {
  await env.DB.prepare("UPDATE project SET publication_cadence_days = ? WHERE id = ?").bind(cadenceDays, projectId).run();
}

export const pagePath = (token: string): string => `/p/${token}`;
export const mediaPath = (token: string, assetId: string): string => `/p/${token}/assets/${assetId}`;

/** Sends one request through the real Worker entry. */
export async function requestPublic(
  path: string,
  options: { method?: string; headers?: Record<string, string>; workerEnv?: typeof env } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request(`${AUTH_ORIGIN}${path}`, { method: options.method ?? "GET", headers: options.headers }) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    options.workerEnv ?? env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

export interface ComparableResponse {
  status: number;
  /** Every response header except the per-request `X-Request-Id`. */
  headers: Record<string, string>;
  body: string;
}

export async function comparable(response: Response): Promise<ComparableResponse> {
  const headers = Object.fromEntries(response.headers);
  delete headers["x-request-id"];
  return { status: response.status, headers, body: await response.text() };
}

export interface PublicBindingTrace {
  /** SQL of every `DB.prepare()`, in call order. */
  readonly prepared: string[];
  /** Statement count of every `DB.batch()`, in call order. */
  readonly batches: number[];
  /** Keys of every `FILES.get()`, in call order. */
  readonly r2Gets: string[];
}

export interface PublicBindingFaults {
  /** Thrown by the D1 statement or batch a handler runs. */
  database?: Error;
  /** Replaces what `FILES.get()` answers. */
  files?: (key: string) => Promise<R2ObjectBody | null>;
}

/** A read-only view of the test bindings that records their use and can fail them. */
export function publicWorkerEnv(faults: PublicBindingFaults = {}): { workerEnv: typeof env; trace: PublicBindingTrace } {
  const trace: PublicBindingTrace = { prepared: [], batches: [], r2Gets: [] };
  const database = {
    prepare(sql: string) {
      trace.prepared.push(sql);
      if (faults.database !== undefined) {
        throw faults.database;
      }
      return env.DB.prepare(sql);
    },
    batch(statements: D1PreparedStatement[]) {
      trace.batches.push(statements.length);
      return env.DB.batch(statements);
    },
  };
  const files = {
    get(key: string) {
      trace.r2Gets.push(key);
      return faults.files === undefined ? env.FILES.get(key) : faults.files(key);
    },
  };
  const workerEnv = new Proxy(env, {
    get(target, property) {
      if (property === "DB") return database;
      if (property === "FILES") return files;
      return Reflect.get(target, property) as unknown;
    },
  });
  return { workerEnv, trace };
}
