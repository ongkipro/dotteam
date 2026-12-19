import {
  attachUploadedRevision,
  markUploadFailed,
  readFileModifyAccess,
  reserveUpload,
  tombstoneFile,
} from "../../db/file-store";
import type { FileContentType, UploadReservationKind } from "../../db/files-schema";
import { detectFileTypeByExtension } from "./file-signature";
import {
  MAX_UPLOAD_BYTES,
  writeUploadToBucket,
  type UploadStreamFailureReason,
} from "./upload-stream";

// Upload orchestration (TASK-009, docs/spec/06 §File lifecycle): validate the
// request metadata, reserve in D1, stream into a new immutable private R2 key,
// then attach in one guarded D1 batch. Error codes follow docs/spec/07.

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
  | Exclude<UploadStreamFailureReason, "STORAGE_FAILED" | "OBJECT_KEY_TAKEN">;

export interface UploadedRevision {
  id: string;
  revisionNumber: number;
  filename: string;
  contentType: FileContentType;
  byteSize: number;
  sha256: string;
}

export type FileUploadResult =
  | { ok: true; fileId: string; revision: UploadedRevision }
  | { ok: false; code: "VALIDATION_FAILED"; reason: UploadValidationReason }
  | { ok: false; code: "FORBIDDEN" }
  | { ok: false; code: "NOT_FOUND" }
  | { ok: false; code: "TEMPORARILY_UNAVAILABLE" };

export interface FileUploadRequest {
  userId: string;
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

async function modifyDenial(
  d1: D1Database,
  fileId: string,
  userId: string,
): Promise<FileUploadResult> {
  const access = await readFileModifyAccess(d1, fileId, userId);
  return { ok: false, code: access === "not_found" ? "NOT_FOUND" : "FORBIDDEN" };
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

  const kind: UploadReservationKind = request.fileId === undefined ? "create" : "replace";
  const fileId = request.fileId ?? crypto.randomUUID();
  if (kind === "replace") {
    const access = await readFileModifyAccess(env.DB, fileId, userId);
    if (access !== "allowed") {
      return { ok: false, code: access === "not_found" ? "NOT_FOUND" : "FORBIDDEN" };
    }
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
    return kind === "replace"
      ? modifyDenial(env.DB, fileId, userId)
      : { ok: false, code: "FORBIDDEN" };
  }

  const written = await writeUploadToBucket(env.FILES, {
    objectKey,
    body: request.body ?? emptyBody(),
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

  let attached: Awaited<ReturnType<typeof attachUploadedRevision>>;
  try {
    attached = await attachUploadedRevision(env.DB, {
      reservationId,
      kind,
      userId,
      ...written.upload,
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
    await recordUploadFailure(env.DB, reservationId, "ATTACH_REJECTED");
    await deleteRejectedObject(env.FILES, objectKey);
    return kind === "replace"
      ? modifyDenial(env.DB, fileId, userId)
      : { ok: false, code: "FORBIDDEN" };
  }

  return {
    ok: true,
    fileId,
    revision: {
      id: reservationId,
      revisionNumber: attached.revisionNumber,
      filename,
      ...written.upload,
    },
  };
}

export type FileTombstoneResult =
  | { ok: true }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" };

/** Tombstones `fileId` for the uploader or a file manager role. */
export async function tombstoneFileReference(
  d1: D1Database,
  fileId: string,
  userId: string,
): Promise<FileTombstoneResult> {
  if (await tombstoneFile(d1, fileId, userId)) {
    return { ok: true };
  }
  const access = await readFileModifyAccess(d1, fileId, userId);
  return { ok: false, code: access === "not_found" ? "NOT_FOUND" : "FORBIDDEN" };
}
