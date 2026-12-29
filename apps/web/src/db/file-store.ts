import { WORKFLOW_RUN_CURRENT_STEP_STATUSES } from "@dotteam/shared/contracts/workflow-runs";
import type { MemberRole } from "./auth-schema";
import type {
  FileContentType,
  UploadFailureReason,
  UploadReservationKind,
} from "./files-schema";
import {
  IDEMPOTENCY_REPLAY_WINDOW_MODIFIER,
  classifyGuardedBatchError,
  type MutationTransport,
} from "./guarded-mutation-batch";
import { fileReadableByActorSql } from "../lib/files/file-read-scope";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// D1 statements of the private upload lifecycle (TASK-009, docs/spec/06 §File
// lifecycle). Every write re-checks the actor's active membership inside SQL,
// so a suspension that commits mid-upload stops the attach batch.
//
// Audit and idempotency (TASK-042, `files.audit`, `files.idempotency`): each
// attach and tombstone batch also writes one `audit_event` and one
// `mutation_receipt` (DEC-027 receipt semantics of TASK-036). Both are
// `INSERT … SELECT` gated on the new `file_revision` row (attach) or the
// `file_object.last_mutation_id` stamp (tombstone), and the state-changing
// statement only matches while no receipt exists for (actor, idempotency
// key), so a rejected batch writes neither. The unique (actor, key) index
// stays as a backstop: its violation rolls the batch back and reads as "not
// applied". Payloads carry size, type and SHA-256, never bytes or object keys.
//
// Read scope (TASK-058, `B02-L2-09`): a download and the right to modify
// both go through `fileReadableByActorSql`, inside the same statement that
// finds the attachment, so a hidden attachment reads exactly like an absent one.

/** Audit action and receipt operation of a new attachment. */
export const FILE_ATTACHED_OPERATION = "file.attached";
/** Audit action and receipt operation of a replacing revision. */
export const FILE_REVISION_ADDED_OPERATION = "file.revision_added";
/** Audit action and receipt operation of a tombstone. */
export const FILE_TOMBSTONED_OPERATION = "file.tombstoned";
export type FileMutationOperation =
  | typeof FILE_ATTACHED_OPERATION
  | typeof FILE_REVISION_ADDED_OPERATION
  | typeof FILE_TOMBSTONED_OPERATION;

/**
 * `resource_type` of every file audit event and receipt. Their
 * `resource_version` is the attachment's latest revision number at commit.
 */
export const FILE_RESOURCE_TYPE = "file_object";

/** Audit action and receipt operation of an attach batch of `kind`. */
export function uploadOperation(kind: UploadReservationKind): FileMutationOperation {
  return kind === "create" ? FILE_ATTACHED_OPERATION : FILE_REVISION_ADDED_OPERATION;
}

/** Who writes, under which key, and the canonical payload digest of the request. */
export interface FileMutationIdentity {
  /** Fresh UUID per attempt; stored on the audit event, receipt and `last_mutation_id`. */
  mutationId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  payloadDigest: string;
}

/**
 * Roles that may replace or tombstone an attachment someone else uploaded,
 * provided they can read it (TASK-058). The uploader may always replace or
 * tombstone their own attachment.
 */
export const FILE_MANAGER_ROLES = ["owner", "director", "cto"] as const satisfies readonly MemberRole[];

const ACTIVE_MEMBER_SQL =
  "EXISTS (SELECT 1 FROM member WHERE user_id = ? AND status = 'active')";
/** Binds (actor id, idempotency key). */
const NO_RECEIPT_SQL =
  "NOT EXISTS (SELECT 1 FROM mutation_receipt WHERE actor_id = ? AND idempotency_key = ?)";
const FILE_MANAGER_SQL = `EXISTS (SELECT 1 FROM member WHERE user_id = ? AND status = 'active' AND role IN (${FILE_MANAGER_ROLES.map((role) => `'${role}'`).join(", ")}))`;

/**
 * Live (not tombstoned) attachment `fileIdSql` that the user may replace or
 * tombstone: its uploader, or a file manager role that can also read it.
 * Binds the actor's user id three times (after `fileIdSql`'s own parameter).
 */
function canModifyFileSql(fileIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM file_object f
    WHERE f.id = ${fileIdSql} AND f.deleted_at IS NULL
      AND (f.created_by_user_id = ? OR (${FILE_MANAGER_SQL} AND ${fileReadableByActorSql("f")}))
  )`;
}

/** Actor parameters of `canModifyFileSql`. */
function canModifyFileParams(userId: string): string[] {
  return [userId, userId, userId];
}

/**
 * TASK-100 (`B04-L2-13`): a revision of the `file_object` row named by
 * `fileIdSql` is a non-withdrawn deliverable of a non-withdrawn publication a
 * link can serve: the journey's current one, or the pin of a non-revoked
 * `Final Handover` link (expired or not). Binds nothing itself.
 */
function filePublishedSql(fileIdSql: string): string {
  return `EXISTS (
    SELECT 1 FROM file_revision published_revision
    JOIN client_publication_asset published_asset ON published_asset.file_revision_id = published_revision.id
    WHERE published_revision.file_object_id = ${fileIdSql}
      AND NOT EXISTS (SELECT 1 FROM client_asset_withdrawal w WHERE w.asset_id = published_asset.id)
      AND NOT EXISTS (SELECT 1 FROM client_publication_withdrawal w WHERE w.publication_id = published_asset.publication_id)
      AND (EXISTS (SELECT 1 FROM client_journey j
             WHERE j.project_id = published_asset.project_id AND j.current_publication_id = published_asset.publication_id)
        OR EXISTS (SELECT 1 FROM share_link l
             WHERE l.project_id = published_asset.project_id AND l.status <> 'revoked' AND l.final_handover = 1
               AND l.pinned_publication_id = published_asset.publication_id))
  )`;
}

/** Whether a published deliverable keeps `fileObjectId` from being tombstoned now; explains a refused tombstone. */
export async function isFilePublished(d1: D1Database, fileObjectId: string): Promise<boolean> {
  const row = await d1
    .prepare(`SELECT ${filePublishedSql("?")} AS published`)
    .bind(fileObjectId)
    .first<{ published: number }>();
  return row?.published === 1;
}

/**
 * TASK-201: a revision of the `file_object` row named by `fileIdSql` is proof
 * that is not withdrawn on a `completed` step, or on the current step of a run
 * that is not `canceled`, or is attached to a published document, archived or
 * not. Withdrawing the proof or taking the attachment off frees the file; a
 * module that is off does not. Binds nothing itself.
 */
function fileInUseSql(fileIdSql: string): string {
  const currentStatuses = WORKFLOW_RUN_CURRENT_STEP_STATUSES.map((status) => `'${status}'`).join(", ");
  return `EXISTS (
    SELECT 1 FROM file_revision used_revision
    WHERE used_revision.file_object_id = ${fileIdSql}
      AND (EXISTS (SELECT 1 FROM workflow_step_evidence used_proof
             JOIN workflow_run_step used_step ON used_step.id = used_proof.run_step_id
             JOIN workflow_run used_run ON used_run.id = used_step.run_id
             WHERE used_proof.file_revision_id = used_revision.id AND used_proof.status = 'active'
               AND (used_step.status = 'completed'
                 OR (used_step.status IN (${currentStatuses}) AND used_run.status <> 'canceled')))
        OR EXISTS (SELECT 1 FROM document_attachment used_attachment
             JOIN document used_document ON used_document.id = used_attachment.document_id
             WHERE used_attachment.file_revision_id = used_revision.id
               AND used_document.published_version IS NOT NULL))
  )`;
}

/** Whether run proof or a published document keeps `fileObjectId` from being tombstoned now; explains a refused tombstone. */
export async function isFileInUse(d1: D1Database, fileObjectId: string): Promise<boolean> {
  const row = await d1
    .prepare(`SELECT ${fileInUseSql("?")} AS inUse`)
    .bind(fileObjectId)
    .first<{ inUse: number }>();
  return row?.inUse === 1;
}

export type FileModifyAccess = "allowed" | "forbidden" | "not_found";

/**
 * Whether `userId` may replace or tombstone the live attachment `fileObjectId`.
 * A caller without an active membership is `forbidden` before the file is
 * looked up, so it never learns whether the attachment exists; an attachment
 * the caller cannot read is `not_found`, like an absent one.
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
               WHERE f.id = ? AND f.deleted_at IS NULL AND ${fileReadableByActorSql("f")}) AS createdBy`,
    )
    .bind(userId, fileObjectId, userId)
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

export interface StoredFileReceipt {
  operation: string;
  payloadDigest: string;
  /** The attachment the stored mutation wrote. */
  resourceId: string;
  /** DEC-027: only a receipt younger than 24 hours replays. */
  withinReplayWindow: boolean;
  resultJson: string;
}

/** A target attachment as stored, tombstoned or not. */
export interface FileMutationTarget {
  createdBy: string;
  tombstoned: boolean;
  /** The actor passes the read scope (TASK-058), ignoring the tombstone. */
  readable: boolean;
}

export interface FileMutationState {
  actorActive: boolean;
  /** Active member with one of `FILE_MANAGER_ROLES`. */
  actorIsFileManager: boolean;
  /** The receipt stored for (actor, idempotency key), whatever its operation. */
  receipt: StoredFileReceipt | null;
  /** The requested attachment; `null` when absent (or hard-purged) or no `fileId` was given. */
  target: FileMutationTarget | null;
}

/**
 * Reads, in one consistent batch, the actor's membership, any receipt for
 * its key and, when `fileId` is given, that attachment's creator, tombstone
 * state and whether the actor can read it, so a replay re-checks the current
 * right to modify it.
 */
export async function readFileMutationState(
  d1: D1Database,
  userId: string,
  idempotencyKey: string,
  fileId?: string,
): Promise<FileMutationState> {
  const [memberRows, receiptRows, targetRows] = await d1.batch([
    d1.prepare("SELECT status, role FROM member WHERE user_id = ?").bind(userId),
    d1
      .prepare(
        `SELECT operation, payload_digest AS payloadDigest, resource_id AS resourceId,
                result_json AS resultJson,
                created_at >= strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?) AS withinReplayWindow
         FROM mutation_receipt WHERE actor_id = ? AND idempotency_key = ?`,
      )
      .bind(IDEMPOTENCY_REPLAY_WINDOW_MODIFIER, userId, idempotencyKey),
    ...(fileId === undefined
      ? []
      : [
          d1
            .prepare(
              `SELECT f.created_by_user_id AS createdBy, f.deleted_at IS NOT NULL AS tombstoned,
                      ${fileReadableByActorSql("f")} AS readable
               FROM file_object f WHERE f.id = ?`,
            )
            .bind(userId, fileId),
        ]),
  ]);
  const [member] = (memberRows?.results ?? []) as { status: string; role: string }[];
  const [receipt] = (receiptRows?.results ?? []) as {
    operation: string;
    payloadDigest: string;
    resourceId: string;
    resultJson: string;
    withinReplayWindow: number;
  }[];
  const [target] = (targetRows?.results ?? []) as {
    createdBy: string;
    tombstoned: number;
    readable: number;
  }[];
  const actorActive = member?.status === "active";
  return {
    actorActive,
    actorIsFileManager:
      actorActive && (FILE_MANAGER_ROLES as readonly string[]).includes(member?.role ?? ""),
    receipt:
      receipt === undefined
        ? null
        : {
            operation: receipt.operation,
            payloadDigest: receipt.payloadDigest,
            resourceId: receipt.resourceId,
            withinReplayWindow: receipt.withinReplayWindow === 1,
            resultJson: receipt.resultJson,
          },
    target:
      target === undefined
        ? null
        : {
            createdBy: target.createdBy,
            tombstoned: target.tombstoned === 1,
            readable: target.readable === 1,
          },
  };
}

/** Runs `statements` as one batch; a lost (actor, key) receipt race reads as `null` (rolled back). */
async function batchUnlessKeyTaken(
  d1: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result[] | null> {
  try {
    return await d1.batch(statements);
  } catch (error) {
    if (classifyGuardedBatchError(error, { sentinelReceipt: false })?.reason === "idempotency_key_taken") {
      return null;
    }
    throw error;
  }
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
    input.kind === "replace" ? [input.fileObjectId, ...canModifyFileParams(input.userId)] : [];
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
  identity: FileMutationIdentity;
}

export type AttachRevisionOutcome =
  | { attached: true; revisionNumber: number }
  | { attached: false };

/**
 * Attaches a validated upload in one D1 batch (one SQLite transaction):
 *
 * 1. `uploading → attached` on this request's reservation, guarded by the
 *    actor's active membership, no receipt for (actor, idempotency key) and,
 *    for `replace`, the right to modify a live attachment.
 * 2. `create` only: insert the `file_object` reference.
 * 3. Insert the immutable `file_revision` with the next revision number.
 * 4. Stamp `file_object.last_mutation_id` with this mutation id.
 * 5. Insert the `file.attached` / `file.revision_added` audit event and the
 *    receipt, both selected from the revision row step 3 inserted.
 *
 * Steps 2–5 select from this reservation once it is `attached` (or from the
 * revision row keyed by it), which only this request can do, so a zero-row
 * step 1 writes nothing anywhere. A receipt committed concurrently for the
 * same key either stops step 1 or aborts the batch on the unique index;
 * both return `{ attached: false }` with nothing written.
 */
export async function attachUploadedRevision(
  d1: D1Database,
  input: AttachRevisionInput,
): Promise<AttachRevisionOutcome> {
  const { identity } = input;
  const operation = uploadOperation(input.kind);
  const replaceGuard =
    input.kind === "replace" ? `AND ${canModifyFileSql("upload_reservation.file_object_id")}` : "";
  const replaceParams = input.kind === "replace" ? canModifyFileParams(input.userId) : [];

  const transition = d1
    .prepare(
      `UPDATE upload_reservation
       SET status = 'attached', updated_at = ${UTC_ISO_NOW_SQL_TEXT}
       WHERE id = ? AND kind = ? AND status = 'uploading' AND reserved_by_user_id = ?
         AND ${ACTIVE_MEMBER_SQL} AND ${NO_RECEIPT_SQL} ${replaceGuard}`,
    )
    .bind(
      input.reservationId,
      input.kind,
      input.userId,
      input.userId,
      input.userId,
      identity.idempotencyKey,
      ...replaceParams,
    );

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

  const stampFileObject = d1
    .prepare(
      `UPDATE file_object SET last_mutation_id = ?
       WHERE id = (SELECT file_object_id FROM file_revision WHERE id = ?)`,
    )
    .bind(identity.mutationId, input.reservationId);

  // Keys in canonical (sorted) order, as `canonicalJson` would write them.
  const insertAudit = d1
    .prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
       SELECT ?, ?, ?, ?, '${FILE_RESOURCE_TYPE}', r.file_object_id, r.revision_number, ?,
              json_object('byteSize', r.byte_size, 'contentType', r.content_type,
                          'revisionId', r.id, 'revisionNumber', r.revision_number, 'sha256', r.sha256)
       FROM file_revision r WHERE r.id = ?`,
    )
    .bind(
      crypto.randomUUID(),
      input.userId,
      identity.transport,
      operation,
      identity.mutationId,
      input.reservationId,
    );

  const insertReceipt = d1
    .prepare(
      `INSERT INTO mutation_receipt
         (id, actor_id, idempotency_key, operation, payload_digest, mutation_id,
          resource_type, resource_id, resource_version, result_json)
       SELECT ?, ?, ?, ?, ?, ?, '${FILE_RESOURCE_TYPE}', r.file_object_id, r.revision_number,
              json_object('mutationId', ?, 'fileId', r.file_object_id,
                          'revision', json_object('id', r.id, 'revisionNumber', r.revision_number,
                                                  'filename', r.original_filename, 'contentType', r.content_type,
                                                  'byteSize', r.byte_size, 'sha256', r.sha256))
       FROM file_revision r WHERE r.id = ?`,
    )
    .bind(
      crypto.randomUUID(),
      input.userId,
      identity.idempotencyKey,
      operation,
      identity.payloadDigest,
      identity.mutationId,
      identity.mutationId,
      input.reservationId,
    );

  const readBack = d1
    .prepare("SELECT revision_number AS revisionNumber FROM file_revision WHERE id = ?")
    .bind(input.reservationId);

  const statements = [
    transition,
    ...(input.kind === "create" ? [createFileObject] : []),
    insertRevision,
    stampFileObject,
    insertAudit,
    insertReceipt,
    readBack,
  ];
  const results = await batchUnlessKeyTaken(d1, statements);
  if (results === null) {
    return { attached: false };
  }

  const writes = results.slice(1, -1).map((result) => result.meta.changes);
  if (results[0]?.meta.changes !== 1) {
    if (writes.some((changes) => changes !== 0)) {
      throw new Error("attach batch wrote rows without moving the reservation");
    }
    return { attached: false };
  }
  const readBackRows = (results.at(-1)?.results ?? []) as { revisionNumber: number }[];
  const revisionNumber = readBackRows[0]?.revisionNumber;
  if (revisionNumber === undefined || writes.some((changes) => changes !== 1)) {
    throw new Error("attach batch moved the reservation without its revision, audit event and receipt");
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
 * The revision `userId` may download: `revisionId` when it belongs to the live
 * attachment (a pinned revision), otherwise the latest revision. One D1 read
 * decides liveness and the read scope (TASK-058), so tombstoned, unknown and
 * hidden attachments, and revisions of another attachment, all return `null`.
 */
export async function findDownloadableRevision(
  d1: D1Database,
  fileObjectId: string,
  revisionId: string | null,
  userId: string,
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
         AND ${fileReadableByActorSql("f")}
       ORDER BY r.revision_number DESC
       LIMIT 1`,
    )
    .bind(...params, userId)
    .first<DownloadableRevision>();
}

/**
 * Tombstones a live attachment: the reference stops resolving while every
 * revision row and R2 object stays for the owner-only purge (DEC-027). The
 * same batch writes the `file.tombstoned` audit event and the receipt, both
 * selected from the row stamped with this mutation id. Returns `false` when
 * nothing changed (absent, already tombstoned, the actor may not modify it, a
 * link can still serve a revision of it, run proof or a published document
 * uses one, or a receipt for its key exists).
 */
export async function tombstoneFile(
  d1: D1Database,
  fileObjectId: string,
  userId: string,
  identity: FileMutationIdentity,
): Promise<boolean> {
  const tombstone = d1
    .prepare(
      `UPDATE file_object
       SET deleted_at = ${UTC_ISO_NOW_SQL_TEXT}, deleted_by_user_id = ?, last_mutation_id = ?
       WHERE id = ? AND ${ACTIVE_MEMBER_SQL} AND ${NO_RECEIPT_SQL}
         AND ${canModifyFileSql("file_object.id")} AND NOT ${filePublishedSql("file_object.id")}
         AND NOT ${fileInUseSql("file_object.id")}`,
    )
    .bind(
      userId,
      identity.mutationId,
      fileObjectId,
      userId,
      userId,
      identity.idempotencyKey,
      ...canModifyFileParams(userId),
    );

  // Every attachment has a revision; a NULL here aborts the whole batch.
  const latestRevisionSql =
    "(SELECT MAX(revision_number) FROM file_revision WHERE file_object_id = f.id)";
  const stampedFileSql = "FROM file_object f WHERE f.id = ? AND f.last_mutation_id = ?";

  const insertAudit = d1
    .prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
       SELECT ?, ?, ?, ?, '${FILE_RESOURCE_TYPE}', f.id, ${latestRevisionSql}, f.last_mutation_id, '{}'
       ${stampedFileSql}`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      identity.transport,
      FILE_TOMBSTONED_OPERATION,
      fileObjectId,
      identity.mutationId,
    );

  const insertReceipt = d1
    .prepare(
      `INSERT INTO mutation_receipt
         (id, actor_id, idempotency_key, operation, payload_digest, mutation_id,
          resource_type, resource_id, resource_version, result_json)
       SELECT ?, ?, ?, ?, ?, f.last_mutation_id, '${FILE_RESOURCE_TYPE}', f.id, ${latestRevisionSql},
              json_object('mutationId', f.last_mutation_id, 'fileId', f.id)
       ${stampedFileSql}`,
    )
    .bind(
      crypto.randomUUID(),
      userId,
      identity.idempotencyKey,
      FILE_TOMBSTONED_OPERATION,
      identity.payloadDigest,
      fileObjectId,
      identity.mutationId,
    );

  const results = await batchUnlessKeyTaken(d1, [tombstone, insertAudit, insertReceipt]);
  if (results === null) {
    return false;
  }
  const [tombstoned, ...writes] = results.map((result) => result.meta.changes);
  if (tombstoned !== 1) {
    if (writes.some((changes) => changes !== 0)) {
      throw new Error("tombstone batch wrote rows without tombstoning the attachment");
    }
    return false;
  }
  if (writes.some((changes) => changes !== 1)) {
    throw new Error("tombstone batch committed without its audit event and receipt");
  }
  return true;
}
