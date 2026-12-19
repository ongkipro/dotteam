import type { MemberRole } from "./auth-schema";
import type {
  FileContentType,
  UploadFailureReason,
  UploadReservationKind,
} from "./files-schema";
import { UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// D1 statements of the private upload lifecycle (TASK-009, docs/spec/06 §File
// lifecycle). Every write re-checks the actor's active membership inside SQL,
// so a suspension that commits mid-upload stops the attach batch.

/**
 * Roles that may replace or tombstone an attachment someone else uploaded.
 * The uploader may always replace or tombstone their own attachment.
 */
export const FILE_MANAGER_ROLES = ["owner", "director", "cto"] as const satisfies readonly MemberRole[];

const ACTIVE_MEMBER_SQL =
  "EXISTS (SELECT 1 FROM member WHERE user_id = ? AND status = 'active')";
const FILE_MANAGER_SQL = `EXISTS (SELECT 1 FROM member WHERE user_id = ? AND status = 'active' AND role IN (${FILE_MANAGER_ROLES.map((role) => `'${role}'`).join(", ")}))`;

/** Live (not tombstoned) attachment `fileIdSql` that user `?` may replace or tombstone. */
function canModifyFileSql(fileIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM file_object f
    WHERE f.id = ${fileIdSql} AND f.deleted_at IS NULL
      AND (f.created_by_user_id = ? OR ${FILE_MANAGER_SQL})
  )`;
}

export type FileModifyAccess = "allowed" | "forbidden" | "not_found";

/**
 * Whether `userId` may replace or tombstone the live attachment `fileObjectId`.
 * A caller without an active membership is `forbidden` before the file is
 * looked up, so it never learns whether the attachment exists.
 */
export async function readFileModifyAccess(
  d1: D1Database,
  fileObjectId: string,
  userId: string,
): Promise<FileModifyAccess> {
  const row = await d1
    .prepare(
      `SELECT (SELECT role FROM member WHERE user_id = ? AND status = 'active') AS role,
              (SELECT f.created_by_user_id FROM file_object f
               WHERE f.id = ? AND f.deleted_at IS NULL) AS createdBy`,
    )
    .bind(userId, fileObjectId)
    .first<{ role: MemberRole | null; createdBy: string | null }>();
  if (!row || row.role === null) {
    return "forbidden";
  }
  if (row.createdBy === null) {
    return "not_found";
  }
  const isManager = (FILE_MANAGER_ROLES as readonly string[]).includes(row.role);
  return row.createdBy === userId || isManager ? "allowed" : "forbidden";
}

export interface UploadReservationInput {
  reservationId: string;
  kind: UploadReservationKind;
  fileObjectId: string;
  objectKey: string;
  originalFilename: string;
  declaredByteSize: number;
  userId: string;
}

/**
 * Reserves the upload in D1 before any byte is written to R2. Returns `false`
 * (nothing written) when the actor is not an active member or, for
 * `replace`, may not modify a live attachment `fileObjectId`.
 */
export async function reserveUpload(
  d1: D1Database,
  input: UploadReservationInput,
): Promise<boolean> {
  const replaceGuard = input.kind === "replace" ? `AND ${canModifyFileSql("?")}` : "";
  const replaceParams =
    input.kind === "replace" ? [input.fileObjectId, input.userId, input.userId] : [];
  const result = await d1
    .prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       SELECT ?, ?, ?, ?, ?, ?, 'uploading', ?
       WHERE ${ACTIVE_MEMBER_SQL} ${replaceGuard}`,
    )
    .bind(
      input.reservationId,
      input.kind,
      input.fileObjectId,
      input.objectKey,
      input.originalFilename,
      input.declaredByteSize,
      input.userId,
      input.userId,
      ...replaceParams,
    )
    .run();
  return result.meta.changes === 1;
}

/** Records why a reservation never became an attachment (kept for the 24 h cleanup). */
export async function markUploadFailed(
  d1: D1Database,
  reservationId: string,
  reason: UploadFailureReason,
): Promise<void> {
  await d1
    .prepare(
      `UPDATE upload_reservation
       SET status = 'failed', failure_reason = ?, updated_at = ${UTC_ISO_NOW_SQL_TEXT}
       WHERE id = ? AND status = 'uploading'`,
    )
    .bind(reason, reservationId)
    .run();
}

export interface AttachRevisionInput {
  reservationId: string;
  kind: UploadReservationKind;
  userId: string;
  contentType: FileContentType;
  byteSize: number;
  sha256: string;
}

export type AttachRevisionOutcome =
  | { attached: true; revisionNumber: number }
  | { attached: false };

/**
 * Attaches a validated upload in one D1 batch (one SQLite transaction):
 *
 * 1. `uploading → attached` on this request's reservation, guarded by the
 *    actor's active membership and, for `replace`, the right to modify a live
 *    attachment.
 * 2. `create` only: insert the `file_object` reference.
 * 3. Insert the immutable `file_revision` with the next revision number.
 *
 * Steps 2 and 3 are `INSERT … SELECT … WHERE status = 'attached'` on this
 * reservation, which only this request can move out of `uploading`, so a
 * zero-row step 1 writes nothing anywhere.
 */
export async function attachUploadedRevision(
  d1: D1Database,
  input: AttachRevisionInput,
): Promise<AttachRevisionOutcome> {
  const replaceGuard =
    input.kind === "replace" ? `AND ${canModifyFileSql("upload_reservation.file_object_id")}` : "";
  const replaceParams = input.kind === "replace" ? [input.userId, input.userId] : [];

  const transition = d1
    .prepare(
      `UPDATE upload_reservation
       SET status = 'attached', updated_at = ${UTC_ISO_NOW_SQL_TEXT}
       WHERE id = ? AND kind = ? AND status = 'uploading' AND reserved_by_user_id = ?
         AND ${ACTIVE_MEMBER_SQL} ${replaceGuard}`,
    )
    .bind(input.reservationId, input.kind, input.userId, input.userId, ...replaceParams);

  const createFileObject = d1
    .prepare(
      `INSERT INTO file_object (id, created_by_user_id)
       SELECT file_object_id, reserved_by_user_id FROM upload_reservation
       WHERE id = ? AND kind = 'create' AND status = 'attached'`,
    )
    .bind(input.reservationId);

  const insertRevision = d1
    .prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename,
          content_type, byte_size, sha256, created_by_user_id)
       SELECT r.id, r.file_object_id,
              COALESCE((SELECT MAX(revision_number) FROM file_revision WHERE file_object_id = r.file_object_id), 0) + 1,
              r.object_key, r.original_filename, ?, ?, ?, r.reserved_by_user_id
       FROM upload_reservation r
       JOIN file_object f ON f.id = r.file_object_id AND f.deleted_at IS NULL
       WHERE r.id = ? AND r.status = 'attached'`,
    )
    .bind(input.contentType, input.byteSize, input.sha256, input.reservationId);

  const readBack = d1
    .prepare("SELECT revision_number AS revisionNumber FROM file_revision WHERE id = ?")
    .bind(input.reservationId);

  const statements =
    input.kind === "create"
      ? [transition, createFileObject, insertRevision, readBack]
      : [transition, insertRevision, readBack];
  const results = await d1.batch(statements);

  if (results[0]?.meta.changes !== 1) {
    return { attached: false };
  }
  const readBackRows = (results.at(-1)?.results ?? []) as { revisionNumber: number }[];
  const revisionNumber = readBackRows[0]?.revisionNumber;
  if (revisionNumber === undefined) {
    throw new Error("attach batch moved the reservation without inserting its revision");
  }
  return { attached: true, revisionNumber };
}

export interface DownloadableRevision {
  revisionId: string;
  objectKey: string;
  originalFilename: string;
  contentType: FileContentType;
  byteSize: number;
  sha256: string;
}

/**
 * The revision a download may serve: `revisionId` when it belongs to the live
 * attachment (a pinned revision), otherwise the latest revision. Tombstoned or
 * unknown attachments, and revisions of another attachment, return `null`.
 */
export async function findDownloadableRevision(
  d1: D1Database,
  fileObjectId: string,
  revisionId: string | null,
): Promise<DownloadableRevision | null> {
  const revisionFilter = revisionId === null ? "" : "AND r.id = ?";
  const params = revisionId === null ? [fileObjectId] : [fileObjectId, revisionId];
  return d1
    .prepare(
      `SELECT r.id AS revisionId, r.object_key AS objectKey, r.original_filename AS originalFilename,
              r.content_type AS contentType, r.byte_size AS byteSize, r.sha256 AS sha256
       FROM file_revision r
       JOIN file_object f ON f.id = r.file_object_id
       WHERE f.id = ? AND f.deleted_at IS NULL ${revisionFilter}
       ORDER BY r.revision_number DESC
       LIMIT 1`,
    )
    .bind(...params)
    .first<DownloadableRevision>();
}

/**
 * Tombstones a live attachment: the reference stops resolving while every
 * revision row and R2 object stays for the owner-only purge (DEC-027).
 * Returns `false` when nothing changed (absent, already tombstoned, or the
 * actor may not modify it).
 */
export async function tombstoneFile(
  d1: D1Database,
  fileObjectId: string,
  userId: string,
): Promise<boolean> {
  const result = await d1
    .prepare(
      `UPDATE file_object
       SET deleted_at = ${UTC_ISO_NOW_SQL_TEXT}, deleted_by_user_id = ?
       WHERE id = ? AND ${ACTIVE_MEMBER_SQL} AND ${canModifyFileSql("file_object.id")}`,
    )
    .bind(userId, fileObjectId, userId, userId, userId)
    .run();
  return result.meta.changes === 1;
}
