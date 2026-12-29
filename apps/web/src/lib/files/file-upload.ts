import { CLIENT_JOURNEY_REJECTION_REASONS } from "@dotteam/shared/contracts/client-journey";
import {
  FILE_TOMBSTONED_OPERATION,
  attachUploadedRevision,
  isFileInUse,
  isFilePublished,
  markUploadFailed,
  readFileMutationState,
  reserveUpload,
  tombstoneFile,
  uploadOperation,
  type FileMutationOperation,
  type FileMutationState,
  type StoredFileReceipt,
} from "../../db/file-store";
import {
  FILE_CONTENT_TYPES,
  type FileContentType,
  type UploadReservationKind,
} from "../../db/files-schema";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import {
  checkIdempotencyKey,
  decideStoredReceipt,
  parseJsonObject,
  tombstonePayloadDigest,
  uploadPayloadDigest,
  type FileIdempotencyConflictReason,
  type IdempotencyKeyRejection,
} from "./file-idempotency";
import { detectFileTypeByExtension } from "./file-signature";
import {
  MAX_UPLOAD_BYTES,
  digestUploadBody,
  writeUploadToBucket,
  type UploadStreamFailureReason,
} from "./upload-stream";

// Upload orchestration (TASK-009, docs/spec/06 §File lifecycle): validate the
// request metadata, reserve in D1, stream into a new immutable private R2 key,
// then attach in one guarded D1 batch. Error codes follow docs/spec/07.
//
// Idempotency (TASK-042): after the stateless request checks (filename,
// type, length, `Idempotency-Key`), `gateFileMutation` decides in a fixed
// order: inactive actor 403, an attachment the actor cannot read 404 (TASK-058,
// like an absent one), no right to modify the replaced attachment 403, stored
// receipt for (actor, key), missing or tombstoned attachment 404. With
// a receipt, the body is only hashed (no reservation, no R2 write) and the
// stored result replays when filename, attachment, size and payload digest
// match; anything else is `409 IDEMPOTENCY_CONFLICT`. Without one, the attach
// batch writes the audit event and receipt with the revision. A concurrent
// duplicate that loses the receipt deletes only the object its own
// conditional put created, then re-reads and decides in the same order.

/** Longest accepted original filename, in UTF-16 code units. */
export const MAX_FILENAME_LENGTH = 255;

/** Request-metadata rejections raised before any reservation or byte is stored. */
export type UploadRequestRejection =
  | "FILENAME_INVALID"
  | "TYPE_NOT_ALLOWED"
  | "LENGTH_REQUIRED"
  | "EMPTY_FILE"
  | "SIZE_LIMIT_EXCEEDED";

export type UploadValidationReason =
  | UploadRequestRejection
  | IdempotencyKeyRejection
  | Exclude<UploadStreamFailureReason, "STORAGE_FAILED" | "OBJECT_KEY_TAKEN">;

export interface UploadedRevision {
  id: string;
  revisionNumber: number;
  filename: string;
  contentType: FileContentType;
  byteSize: number;
  sha256: string;
}

/** What an upload commits and what its receipt replays. */
export interface StoredUpload {
  fileId: string;
  revision: UploadedRevision;
}

export type FileUploadResult =
  | ({
      ok: true;
      /** `true` when a committed upload with the same key and payload was returned. */
      replayed: boolean;
    } & StoredUpload)
  | { ok: false; code: "VALIDATION_FAILED"; reason: UploadValidationReason }
  | { ok: false; code: "FORBIDDEN" }
  | { ok: false; code: "NOT_FOUND" }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: FileIdempotencyConflictReason }
  | { ok: false; code: "TEMPORARILY_UNAVAILABLE" };

export interface FileUploadRequest {
  userId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Existing attachment to replace; omit to create a new attachment. */
  fileId?: string;
  filename: string | undefined;
  /** Raw `Content-Length` header; streaming to R2 needs the exact length up front. */
  contentLength: string | null;
  body: ReadableStream<Uint8Array> | null;
}

export interface FileStorageBindings {
  DB: D1Database;
  FILES: R2Bucket;
}

const DECIMAL_PATTERN = /^[0-9]+$/;
// Control characters (C0, DEL, C1), Unicode BiDi controls (which can spoof
// the visible extension, for example `invoice\u202egnp.pdf`) and path
// separators never belong in a stored filename.
const FORBIDDEN_FILENAME_CHARACTERS = /[\p{Cc}\p{Bidi_Control}/\\]/u;

function filenameIsValid(filename: string | undefined): filename is string {
  return (
    filename !== undefined &&
    filename.length >= 1 &&
    filename.length <= MAX_FILENAME_LENGTH &&
    filename.trim() === filename &&
    !FORBIDDEN_FILENAME_CHARACTERS.test(filename)
  );
}

type ParsedLength = { ok: true; byteSize: number } | { ok: false; reason: UploadRequestRejection };

function parseContentLength(header: string | null): ParsedLength {
  if (header === null || !DECIMAL_PATTERN.test(header)) {
    return { ok: false, reason: "LENGTH_REQUIRED" };
  }
  // Compare digits before converting, so huge values never lose precision.
  const digits = header.replace(/^0+(?=\d)/, "");
  if (digits.length > String(MAX_UPLOAD_BYTES).length) {
    return { ok: false, reason: "SIZE_LIMIT_EXCEEDED" };
  }
  const byteSize = Number.parseInt(digits, 10);
  if (byteSize === 0) {
    return { ok: false, reason: "EMPTY_FILE" };
  }
  if (byteSize > MAX_UPLOAD_BYTES) {
    return { ok: false, reason: "SIZE_LIMIT_EXCEEDED" };
  }
  return { ok: true, byteSize };
}

function emptyBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
}

async function deleteRejectedObject(bucket: R2Bucket, objectKey: string): Promise<void> {
  await bucket.delete(objectKey).catch((error: unknown) => {
    console.error(
      "unattached upload object not deleted; left for 24 h cleanup",
      error instanceof Error ? error.message : "unknown error",
    );
  });
}

async function recordUploadFailure(
  d1: D1Database,
  reservationId: string,
  reason: Parameters<typeof markUploadFailed>[2],
): Promise<void> {
  // If this write fails the reservation stays `uploading`, which the 24 h
  // cleanup also collects.
  await markUploadFailed(d1, reservationId, reason).catch((error: unknown) => {
    console.error(
      "upload reservation not marked failed",
      error instanceof Error ? error.message : "unknown error",
    );
  });
}

type FileMutationGate =
  | { outcome: "denied"; code: "FORBIDDEN" | "NOT_FOUND" }
  | { outcome: "receipt"; receipt: StoredFileReceipt }
  | { outcome: "open" };

/**
 * Whether the active actor may replace or tombstone `fileId`, even once the
 * attachment is tombstoned: an attachment outside the actor's read scope is
 * `NOT_FOUND`, exactly like an absent one (TASK-058); otherwise the uploader
 * or a file manager role may modify it and anyone else is `FORBIDDEN`. An
 * absent attachment is `NOT_FOUND` too, before any receipt for another
 * resource, unless the actor's stored receipt names it: a hard-purged
 * attachment can no longer prove its uploader or scope, so only a manager may
 * replay it.
 */
function targetModifyDenial(
  state: FileMutationState,
  userId: string,
  fileId: string,
): "FORBIDDEN" | "NOT_FOUND" | null {
  if (state.target !== null) {
    if (!state.target.readable) {
      return "NOT_FOUND";
    }
    return state.target.createdBy === userId || state.actorIsFileManager ? null : "FORBIDDEN";
  }
  // An absent attachment the actor's own receipt does not name is `NOT_FOUND`
  // before the receipt branch, so a reused spent key answers an absent id
  // exactly like a hidden one instead of `409 PAYLOAD_MISMATCH`.
  if (state.receipt?.resourceId !== fileId) {
    return "NOT_FOUND";
  }
  return state.actorIsFileManager ? null : "FORBIDDEN";
}

/**
 * Decision order of the pre-check, a refused reservation and the re-read
 * after a rejected batch (docs/spec/07: recheck access before replaying):
 * an inactive actor is `403`; for a replacement or tombstone
 * (`targetFileId`), a target outside the actor's read scope is `404` and an
 * actor without the right to modify it `403`; then a stored receipt decides;
 * then a missing or tombstoned target is `404`.
 */
function gateFileMutation(
  state: FileMutationState,
  userId: string,
  targetFileId: string | undefined,
): FileMutationGate {
  if (!state.actorActive) {
    return { outcome: "denied", code: "FORBIDDEN" };
  }
  const targetDenial =
    targetFileId === undefined ? null : targetModifyDenial(state, userId, targetFileId);
  if (targetDenial !== null) {
    return { outcome: "denied", code: targetDenial };
  }
  if (state.receipt !== null) {
    return { outcome: "receipt", receipt: state.receipt };
  }
  if (targetFileId !== undefined && (state.target === null || state.target.tombstoned)) {
    return { outcome: "denied", code: "NOT_FOUND" };
  }
  return { outcome: "open" };
}

/**
 * After a rejected batch, an open gate means the actor is active, may still
 * modify the target and has no receipt: a receipt for this key blocked the
 * batch and was purged (30-day retention) before the re-read.
 */
const PURGED_RECEIPT_CONFLICT = {
  ok: false,
  code: "IDEMPOTENCY_CONFLICT",
  reason: "REPLAY_WINDOW_EXPIRED",
} as const;

const SHA256_HEX = /^[0-9a-f]{64}$/;

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** Parses an upload receipt's `result_json`; `null` when it is not a stored upload. */
function parseStoredUpload(resultJson: string): StoredUpload | null {
  const stored = parseJsonObject(resultJson);
  const revision =
    stored !== null && typeof stored.revision === "object" && stored.revision !== null
      ? (stored.revision as Record<string, unknown>)
      : null;
  if (
    stored === null ||
    revision === null ||
    typeof stored.mutationId !== "string" ||
    typeof stored.fileId !== "string" ||
    typeof revision.id !== "string" ||
    !isPositiveSafeInteger(revision.revisionNumber) ||
    typeof revision.filename !== "string" ||
    !(FILE_CONTENT_TYPES as readonly unknown[]).includes(revision.contentType) ||
    !isPositiveSafeInteger(revision.byteSize) ||
    typeof revision.sha256 !== "string" ||
    !SHA256_HEX.test(revision.sha256)
  ) {
    return null;
  }
  return {
    fileId: stored.fileId,
    revision: {
      id: revision.id,
      revisionNumber: revision.revisionNumber,
      filename: revision.filename,
      contentType: revision.contentType as FileContentType,
      byteSize: revision.byteSize,
      sha256: revision.sha256,
    },
  };
}

function resolveUploadReceipt(
  receipt: StoredFileReceipt,
  operation: FileMutationOperation,
  payloadDigest: string,
): FileUploadResult {
  const decision = decideStoredReceipt(receipt, operation, payloadDigest, parseStoredUpload);
  return decision.replay
    ? { ok: true, replayed: true, ...decision.result }
    : { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: decision.reason };
}

interface UploadAttempt {
  operation: FileMutationOperation;
  /** Digested replaced attachment; `undefined` for a create. */
  payloadFileId: string | undefined;
  filename: string;
  declaredByteSize: number;
}

/**
 * Answers a request whose key already has a receipt. Checks that need no
 * bytes run first, so a body that cannot replay is never read; otherwise the
 * body is hashed without being stored.
 */
async function replayUpload(
  receipt: StoredFileReceipt,
  attempt: UploadAttempt,
  body: ReadableStream<Uint8Array>,
): Promise<FileUploadResult> {
  if (!receipt.withinReplayWindow) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "REPLAY_WINDOW_EXPIRED" };
  }
  const stored =
    receipt.operation === attempt.operation ? parseStoredUpload(receipt.resultJson) : null;
  if (
    stored === null ||
    stored.revision.filename !== attempt.filename ||
    (attempt.payloadFileId !== undefined && stored.fileId !== attempt.payloadFileId) ||
    stored.revision.byteSize !== attempt.declaredByteSize
  ) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "PAYLOAD_MISMATCH" };
  }
  const digested = await digestUploadBody(body, attempt.declaredByteSize);
  if (!digested.ok) {
    return { ok: false, code: "VALIDATION_FAILED", reason: digested.reason };
  }
  const payloadDigest = await uploadPayloadDigest({
    operation: attempt.operation,
    fileId: attempt.payloadFileId,
    filename: attempt.filename,
    byteSize: digested.byteSize,
    sha256: digested.sha256,
  });
  return resolveUploadReceipt(receipt, attempt.operation, payloadDigest);
}

/**
 * Creates an attachment (`fileId` omitted) or adds a replacing revision to
 * `fileId`. The caller has already passed the session and active-member gate;
 * every D1 write re-checks membership. Throws only when D1 fails before any
 * byte is stored; the caller answers `503`.
 */
export async function uploadFileRevision(
  env: FileStorageBindings,
  request: FileUploadRequest,
): Promise<FileUploadResult> {
  const { userId, filename } = request;
  if (!filenameIsValid(filename)) {
    return { ok: false, code: "VALIDATION_FAILED", reason: "FILENAME_INVALID" };
  }
  if (!detectFileTypeByExtension(filename)) {
    return { ok: false, code: "VALIDATION_FAILED", reason: "TYPE_NOT_ALLOWED" };
  }
  const length = parseContentLength(request.contentLength);
  if (!length.ok) {
    return { ok: false, code: "VALIDATION_FAILED", reason: length.reason };
  }
  const key = checkIdempotencyKey(request.idempotencyKey);
  if (!key.ok) {
    return { ok: false, code: "VALIDATION_FAILED", reason: key.reason };
  }
  const { idempotencyKey } = key;

  const kind: UploadReservationKind = request.fileId === undefined ? "create" : "replace";
  const fileId = request.fileId ?? crypto.randomUUID();
  const attempt: UploadAttempt = {
    operation: uploadOperation(kind),
    payloadFileId: kind === "replace" ? fileId : undefined,
    filename,
    declaredByteSize: length.byteSize,
  };
  const body = request.body ?? emptyBody();

  const readGate = async (): Promise<FileMutationGate> =>
    gateFileMutation(
      await readFileMutationState(env.DB, userId, idempotencyKey, attempt.payloadFileId),
      userId,
      attempt.payloadFileId,
    );

  const gate = await readGate();
  if (gate.outcome === "denied") {
    return { ok: false, code: gate.code };
  }
  if (gate.outcome === "receipt") {
    return replayUpload(gate.receipt, attempt, body);
  }

  const reservationId = crypto.randomUUID();
  const objectKey = `files/${fileId}/${reservationId}`;
  const reserved = await reserveUpload(env.DB, {
    reservationId,
    kind,
    fileObjectId: fileId,
    objectKey,
    originalFilename: filename,
    declaredByteSize: length.byteSize,
    userId,
  });
  if (!reserved) {
    const refused = await readGate();
    if (refused.outcome === "denied") {
      return { ok: false, code: refused.code };
    }
    if (refused.outcome === "receipt") {
      return replayUpload(refused.receipt, attempt, body);
    }
    return { ok: false, code: "FORBIDDEN" };
  }

  const written = await writeUploadToBucket(env.FILES, {
    objectKey,
    body,
    declaredByteSize: length.byteSize,
    filename,
  });
  if (!written.ok) {
    await recordUploadFailure(env.DB, reservationId, written.reason);
    if (written.reason === "STORAGE_FAILED" || written.reason === "OBJECT_KEY_TAKEN") {
      return { ok: false, code: "TEMPORARILY_UNAVAILABLE" };
    }
    return { ok: false, code: "VALIDATION_FAILED", reason: written.reason };
  }

  const payloadDigest = await uploadPayloadDigest({
    operation: attempt.operation,
    fileId: attempt.payloadFileId,
    filename,
    byteSize: written.upload.byteSize,
    sha256: written.upload.sha256,
  });
  let attached: Awaited<ReturnType<typeof attachUploadedRevision>>;
  try {
    attached = await attachUploadedRevision(env.DB, {
      reservationId,
      kind,
      userId,
      ...written.upload,
      identity: {
        mutationId: crypto.randomUUID(),
        transport: request.transport,
        idempotencyKey,
        payloadDigest,
      },
    });
  } catch (error) {
    // Unknown outcome: the batch may have committed, so keep the object.
    console.error(
      "attach batch failed",
      error instanceof Error ? error.message : "unknown error",
    );
    return { ok: false, code: "TEMPORARILY_UNAVAILABLE" };
  }
  if (!attached.attached) {
    // Nothing was attached, so the object this request's put created is unreferenced.
    await recordUploadFailure(env.DB, reservationId, "ATTACH_REJECTED");
    await deleteRejectedObject(env.FILES, objectKey);
    // Same order as the pre-check; a receipt here is usually the one a
    // concurrent duplicate committed.
    const after = await readGate();
    if (after.outcome === "denied") {
      return { ok: false, code: after.code };
    }
    if (after.outcome === "receipt") {
      return resolveUploadReceipt(after.receipt, attempt.operation, payloadDigest);
    }
    return PURGED_RECEIPT_CONFLICT;
  }

  return {
    ok: true,
    replayed: false,
    fileId,
    revision: {
      id: reservationId,
      revisionNumber: attached.revisionNumber,
      filename,
      ...written.upload,
    },
  };
}

export interface FileTombstoneRequest {
  userId: string;
  fileId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
}

/** `reason` of a refused removal while run proof or a published document uses the file (TASK-201). */
export const FILE_IN_USE_REASON = "file_in_use";

export type FileTombstoneResult =
  | { ok: true; replayed: boolean }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" }
  | { ok: false; code: "VALIDATION_FAILED"; reason: IdempotencyKeyRejection }
  /** A client link can still serve a revision of the file (`B04-L2-13`): withdraw the deliverable first. */
  | { ok: false; code: "TRANSITION_REJECTED"; reason: typeof CLIENT_JOURNEY_REJECTION_REASONS.filePublished }
  /** Withdraw the proof or take the attachment off first. */
  | { ok: false; code: "TRANSITION_REJECTED"; reason: typeof FILE_IN_USE_REASON }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: FileIdempotencyConflictReason };

/** Parses a tombstone receipt's `result_json`; `null` when it is not a stored tombstone. */
function parseStoredTombstone(resultJson: string): { fileId: string } | null {
  const stored = parseJsonObject(resultJson);
  return stored !== null && typeof stored.mutationId === "string" && typeof stored.fileId === "string"
    ? { fileId: stored.fileId }
    : null;
}

function resolveTombstoneReceipt(receipt: StoredFileReceipt, payloadDigest: string): FileTombstoneResult {
  const decision = decideStoredReceipt(receipt, FILE_TOMBSTONED_OPERATION, payloadDigest, parseStoredTombstone);
  return decision.replay
    ? { ok: true, replayed: true }
    : { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: decision.reason };
}

/**
 * Tombstones `fileId` for the uploader or a file manager role that can read
 * it, with its audit event and receipt. A retry with the same key replays
 * even though the attachment no longer resolves, as long as the actor may
 * still modify it. A file in a publication a client link can serve is refused
 * for every role (TASK-100), and so is one that run proof or a published
 * document uses (TASK-201); the tombstone statement itself decides both.
 */
export async function tombstoneFileReference(
  d1: D1Database,
  request: FileTombstoneRequest,
): Promise<FileTombstoneResult> {
  const { userId, fileId } = request;
  const key = checkIdempotencyKey(request.idempotencyKey);
  if (!key.ok) {
    return { ok: false, code: "VALIDATION_FAILED", reason: key.reason };
  }
  const { idempotencyKey } = key;
  const payloadDigest = await tombstonePayloadDigest(FILE_TOMBSTONED_OPERATION, fileId);

  const readGate = async (): Promise<FileMutationGate> =>
    gateFileMutation(await readFileMutationState(d1, userId, idempotencyKey, fileId), userId, fileId);

  const gate = await readGate();
  if (gate.outcome === "denied") {
    return { ok: false, code: gate.code };
  }
  if (gate.outcome === "receipt") {
    return resolveTombstoneReceipt(gate.receipt, payloadDigest);
  }

  const tombstoned = await tombstoneFile(d1, fileId, userId, {
    mutationId: crypto.randomUUID(),
    transport: request.transport,
    idempotencyKey,
    payloadDigest,
  });
  if (tombstoned) {
    return { ok: true, replayed: false };
  }
  const after = await readGate();
  if (after.outcome === "denied") {
    return { ok: false, code: after.code };
  }
  if (after.outcome === "receipt") {
    return resolveTombstoneReceipt(after.receipt, payloadDigest);
  }
  if (await isFilePublished(d1, fileId)) {
    return { ok: false, code: "TRANSITION_REJECTED", reason: CLIENT_JOURNEY_REJECTION_REASONS.filePublished };
  }
  if (await isFileInUse(d1, fileId)) {
    return { ok: false, code: "TRANSITION_REJECTED", reason: FILE_IN_USE_REASON };
  }
  return PURGED_RECEIPT_CONFLICT;
}
