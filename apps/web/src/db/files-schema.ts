import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-009 private R2 upload lifecycle (docs/spec/06 §File lifecycle, DEC-027).
//
// `upload_reservation` is written before any byte reaches R2; `file_revision`
// rows exist only for revisions that passed validation and were attached in
// one guarded D1 batch, so a rejected or interrupted upload can never be an
// attachment. `file_object` is the attachment reference; deleting it sets a
// tombstone and keeps every revision row and R2 object for the owner-only purge.

/** Validated content types (magic-byte allowlist in `src/lib/files/file-signature.ts`). */
export const FILE_CONTENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;
export type FileContentType = (typeof FILE_CONTENT_TYPES)[number];

export const UPLOAD_RESERVATION_KINDS = ["create", "replace"] as const;
export type UploadReservationKind = (typeof UPLOAD_RESERVATION_KINDS)[number];

export const UPLOAD_RESERVATION_STATUSES = ["uploading", "failed", "attached"] as const;
export type UploadReservationStatus = (typeof UPLOAD_RESERVATION_STATUSES)[number];

/** Why a reservation never became an attachment; stored for the 24 h cleanup. */
export const UPLOAD_FAILURE_REASONS = [
  "SIZE_LIMIT_EXCEEDED",
  "LENGTH_MISMATCH",
  "SIGNATURE_REJECTED",
  "TYPE_MISMATCH",
  "UPLOAD_INTERRUPTED",
  "STORAGE_FAILED",
  "OBJECT_KEY_TAKEN",
  "ATTACH_REJECTED",
] as const;
export type UploadFailureReason = (typeof UPLOAD_FAILURE_REASONS)[number];

function inList(column: string, values: readonly string[]) {
  return sql`${sql.identifier(column)} IN (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

export const uploadReservation = sqliteTable(
  "upload_reservation",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: UPLOAD_RESERVATION_KINDS }).notNull(),
    /** New attachment id for `create`, the existing attachment for `replace`. */
    fileObjectId: text("file_object_id").notNull(),
    /** Immutable private R2 key of this revision; never reused. */
    objectKey: text("object_key").notNull(),
    originalFilename: text("original_filename").notNull(),
    declaredByteSize: integer("declared_byte_size").notNull(),
    status: text("status", { enum: UPLOAD_RESERVATION_STATUSES })
      .notNull()
      .default("uploading"),
    failureReason: text("failure_reason", { enum: UPLOAD_FAILURE_REASONS }),
    reservedByUserId: text("reserved_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("upload_reservation_object_key_uq").on(table.objectKey),
    // 24 h orphan/failed reservation cleanup scan (DEC-027).
    index("upload_reservation_status_created_at_idx").on(
      table.status,
      table.createdAt,
    ),
    check("upload_reservation_kind_check", inList(table.kind.name, UPLOAD_RESERVATION_KINDS)),
    check(
      "upload_reservation_status_check",
      inList(table.status.name, UPLOAD_RESERVATION_STATUSES),
    ),
    check(
      "upload_reservation_failure_reason_check",
      sql`(${sql.identifier(table.status.name)} = 'failed') = (${sql.identifier(table.failureReason.name)} IS NOT NULL) AND (${sql.identifier(table.failureReason.name)} IS NULL OR ${inList(table.failureReason.name, UPLOAD_FAILURE_REASONS)})`,
    ),
    check(
      "upload_reservation_declared_byte_size_check",
      sql`${sql.identifier(table.declaredByteSize.name)} >= 1`,
    ),
    utcIsoTimestampCheck("upload_reservation_created_at_check", table.createdAt),
    utcIsoTimestampCheck("upload_reservation_updated_at_check", table.updatedAt),
  ],
);

export const fileObject = sqliteTable(
  "file_object",
  {
    id: text("id").primaryKey(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    /** Tombstone: once set, no route serves any revision of this attachment. */
    deletedAt: text("deleted_at"),
    deletedByUserId: text("deleted_by_user_id").references(() => user.id),
    /** Per-batch stamp for gated child statements (TASK-033). */
    lastMutationId: text("last_mutation_id"),
  },
  (table) => [
    index("file_object_last_mutation_id_idx").on(table.lastMutationId),
    check(
      "file_object_tombstone_check",
      sql`(${sql.identifier(table.deletedAt.name)} IS NULL) = (${sql.identifier(table.deletedByUserId.name)} IS NULL)`,
    ),
    utcIsoTimestampCheck("file_object_created_at_check", table.createdAt),
    utcIsoTimestampCheck("file_object_deleted_at_check", table.deletedAt),
  ],
);

export const fileRevision = sqliteTable(
  "file_revision",
  {
    /** Same id as the `upload_reservation` it was attached from. */
    id: text("id")
      .primaryKey()
      .references(() => uploadReservation.id),
    fileObjectId: text("file_object_id")
      .notNull()
      .references(() => fileObject.id),
    /** 1 for the first upload; each replacement adds the next number. */
    revisionNumber: integer("revision_number").notNull(),
    objectKey: text("object_key").notNull(),
    originalFilename: text("original_filename").notNull(),
    contentType: text("content_type", { enum: FILE_CONTENT_TYPES }).notNull(),
    byteSize: integer("byte_size").notNull(),
    /** Lowercase hex SHA-256 computed while streaming. */
    sha256: text("sha256").notNull(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("file_revision_object_key_uq").on(table.objectKey),
    uniqueIndex("file_revision_file_object_number_uq").on(
      table.fileObjectId,
      table.revisionNumber,
    ),
    check(
      "file_revision_revision_number_check",
      sql`${sql.identifier(table.revisionNumber.name)} >= 1`,
    ),
    check(
      "file_revision_content_type_check",
      inList(table.contentType.name, FILE_CONTENT_TYPES),
    ),
    check(
      "file_revision_byte_size_check",
      sql`${sql.identifier(table.byteSize.name)} >= 1`,
    ),
    check(
      "file_revision_sha256_check",
      sql`length(${sql.identifier(table.sha256.name)}) = 64 AND ${sql.identifier(table.sha256.name)} NOT GLOB '*[^0-9a-f]*'`,
    ),
    utcIsoTimestampCheck("file_revision_created_at_check", table.createdAt),
  ],
);
