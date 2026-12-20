import type { FileMutationOperation, StoredFileReceipt } from "../../db/file-store";
import { sha256PayloadDigest } from "../payload-digest";

// Idempotency of file uploads, replacements and tombstones (TASK-042,
// `files.idempotency`; docs/spec/07 §Concurrency, retries and jobs; DEC-027).
// Every file write needs an `Idempotency-Key`. The receipt stores a canonical
// payload digest: for an upload it covers the operation, the replaced
// attachment, the filename and the size and SHA-256 of the body, so a retry
// only replays when it carries the very same bytes.

/** Same rule as the guarded-mutation key check (`src/lib/guarded-mutation.ts`). */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export type IdempotencyKeyRejection = "IDEMPOTENCY_KEY_REQUIRED" | "IDEMPOTENCY_KEY_INVALID";

export type IdempotencyKeyCheck =
  | { ok: true; idempotencyKey: string }
  | { ok: false; reason: IdempotencyKeyRejection };

/** Validates the raw `Idempotency-Key` header; absent and empty are both missing. */
export function checkIdempotencyKey(header: string | undefined): IdempotencyKeyCheck {
  if (header === undefined || header === "") {
    return { ok: false, reason: "IDEMPOTENCY_KEY_REQUIRED" };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(header)) {
    return { ok: false, reason: "IDEMPOTENCY_KEY_INVALID" };
  }
  return { ok: true, idempotencyKey: header };
}

export type FileIdempotencyConflictReason = "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";

export interface UploadPayload {
  operation: FileMutationOperation;
  /** The replaced attachment; `undefined` for a create, whose new id is generated. */
  fileId: string | undefined;
  filename: string;
  byteSize: number;
  sha256: string;
}

/** Canonical digest of an upload request: never the bytes themselves, only their size and hash. */
export function uploadPayloadDigest(payload: UploadPayload): Promise<string> {
  return sha256PayloadDigest(payload);
}

/** Canonical digest of a tombstone request. */
export function tombstonePayloadDigest(operation: FileMutationOperation, fileId: string): Promise<string> {
  return sha256PayloadDigest({ operation, fileId });
}

export type StoredReceiptDecision<TResult> =
  | { replay: true; result: TResult }
  | { replay: false; reason: FileIdempotencyConflictReason };

/**
 * Decides a stored receipt (DEC-027): older than 24 hours is
 * `REPLAY_WINDOW_EXPIRED`; another operation, an unreadable result or a
 * different payload digest is `PAYLOAD_MISMATCH`; otherwise the stored result
 * replays.
 */
export function decideStoredReceipt<TResult>(
  receipt: StoredFileReceipt,
  operation: FileMutationOperation,
  payloadDigest: string,
  parseResult: (resultJson: string) => TResult | null,
): StoredReceiptDecision<TResult> {
  if (!receipt.withinReplayWindow) {
    return { replay: false, reason: "REPLAY_WINDOW_EXPIRED" };
  }
  const result = receipt.operation === operation ? parseResult(receipt.resultJson) : null;
  if (result === null || receipt.payloadDigest !== payloadDigest) {
    return { replay: false, reason: "PAYLOAD_MISMATCH" };
  }
  return { replay: true, result };
}

/** Parses JSON text into a plain object, or `null`. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
