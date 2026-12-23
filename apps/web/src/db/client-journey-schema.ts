import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";
import { project } from "./domain-schema";
import { fileRevision } from "./files-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-096 domain schema v4 for the Client Project Journey (migration 0007;
// docs/spec/05, docs/spec/06, DEC-024, Batch 04 rules `B04-L1-01`, `B04-L1-02`,
// `B04-L1-15`, `B04-L2-02`, `B04-L2-06`, `B04-L2-08`, `B04-L2-10`). Guarded
// roots: `client_journey` (one shared draft per project) and `share_link`.
// Every other table is an insert-only child of `client_journey`, written in
// the same guarded batch: immutable publications (never updated), their
// pinned deliverables, one withdrawal per publication or deliverable, and
// manually recorded external approvals. Withdrawal is a child insert, so a
// publication row never changes after insert. Children carry `project_id`
// (the journey's unique key) for scope reads. Text lengths are SQLite
// `length()` characters; the request schemas in
// `@dotteam/shared/contracts/client-journey` use the same limits.

/** `client_journey.draft_json` characters (`B04-L1-02`). */
export const CLIENT_DRAFT_JSON_MAX_LENGTH = 32_768;
/** `client_publication.payload_json` characters (`B04-L1-01`). */
export const CLIENT_PAYLOAD_JSON_MAX_LENGTH = 65_536;
/** `client_publication.source_versions_json` characters (internal source signature). */
export const CLIENT_SOURCE_VERSIONS_JSON_MAX_LENGTH = 4_096;
export const CLIENT_CHANGE_NOTE_MAX_LENGTH = 400;
export const CLIENT_WITHDRAWAL_REASON_MAX_LENGTH = 400;
/** Public deliverable id inside one publication: base64url text. */
export const CLIENT_ASSET_PUBLIC_ID_MIN_LENGTH = 16;
export const CLIENT_ASSET_PUBLIC_ID_MAX_LENGTH = 64;
export const EXTERNAL_APPROVER_NAME_MAX_LENGTH = 120;
export const EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH = 500;
export const EXTERNAL_APPROVAL_NOTE_MAX_LENGTH = 1_000;
export const SHARE_LINK_LABEL_MAX_LENGTH = 80;
export const SHARE_LINK_REVOKE_REASON_MAX_LENGTH = 400;

/** Pinned deliverable kinds: `image`/`pdf` pin a `file_revision`, `link` pins nothing. */
export const CLIENT_ASSET_KINDS = ["image", "pdf", "link"] as const;
export type ClientAssetKind = (typeof CLIENT_ASSET_KINDS)[number];

/** Channel a claimed external approval arrived through (`B04-L2-10`). */
export const EXTERNAL_APPROVAL_CHANNELS = ["whatsapp", "email", "meeting", "other"] as const;
export type ExternalApprovalChannel = (typeof EXTERNAL_APPROVAL_CHANNELS)[number];

/** `expired` is derived from `expires_at`, never stored (`isShareLinkActive`). */
export const SHARE_LINK_STATUSES = ["active", "revoked"] as const;
export type ShareLinkStatusValue = (typeof SHARE_LINK_STATUSES)[number];

function column(value: SQLiteColumn): SQL {
  return sql`${sql.identifier(value.name)}`;
}

function inList(value: SQLiteColumn, values: readonly string[]): SQL {
  return sql`${column(value)} IN (${sql.raw(values.map((item) => `'${item}'`).join(", "))})`;
}

/** NOT NULL text of min..max characters. */
function lengthBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`length(${column(value)}) BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`;
}

/** Text of 1..max characters, or NULL. */
function optionalText(value: SQLiteColumn, max: number): SQL {
  return sql`${column(value)} IS NULL OR ${lengthBetween(value, 1, max)}`;
}

/** Valid JSON text of at most max characters. */
function jsonText(value: SQLiteColumn, max: number): SQL {
  return sql`length(${column(value)}) <= ${sql.raw(String(max))} AND json_valid(${column(value)})`;
}

/** Lowercase hex SHA-256 (64 characters). */
function sha256Hex(value: SQLiteColumn): SQL {
  return sql`length(${column(value)}) = 64 AND ${column(value)} NOT GLOB '*[^0-9a-f]*'`;
}

function calendarDateCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`date(${column(value)}) IS ${column(value)}`);
}

function versionCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`${column(value)} >= 1`);
}

/**
 * Guarded root: the one shared client draft of a project (`B04-L2-02`),
 * created on first save, and the pointer to its current publication.
 * 0007 writes `current_publication_id` by hand as `REFERENCES
 * client_publication(id) DEFERRABLE INITIALLY DEFERRED` (`B04-L1-15`): the
 * guard updates this root before it inserts the publication child, and the
 * deferred key is checked at the batch COMMIT. Drizzle 0.45.4 `references()`
 * has no deferrable option, so the TypeScript reference below is the plain
 * key the snapshot records.
 */
export const clientJourney = sqliteTable(
  "client_journey",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    /** `clientJourneyDraftSchema` JSON text. */
    draftJson: text("draft_json").notNull(),
    /** `NULL` before the first publish and after the current one is withdrawn (no fallback, `B04-L2-06`). */
    currentPublicationId: text("current_publication_id").references((): AnySQLiteColumn => clientPublication.id),
    /** Time of the latest publish; kept when the current publication is withdrawn. */
    lastPublishedAt: text("last_published_at"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("client_journey_project_id_uq").on(table.projectId),
    index("client_journey_last_mutation_id_idx").on(table.lastMutationId),
    check("client_journey_draft_json_check", jsonText(table.draftJson, CLIENT_DRAFT_JSON_MAX_LENGTH)),
    check(
      "client_journey_published_check",
      sql`${column(table.currentPublicationId)} IS NULL OR ${column(table.lastPublishedAt)} IS NOT NULL`,
    ),
    versionCheck("client_journey_version_check", table.version),
    utcIsoTimestampCheck("client_journey_last_published_at_check", table.lastPublishedAt),
    utcIsoTimestampCheck("client_journey_created_at_check", table.createdAt),
    utcIsoTimestampCheck("client_journey_updated_at_check", table.updatedAt),
  ],
);

/**
 * Immutable publication (`B04-L1-01`): the allowlisted `clientSnapshotSchema`
 * DTO as `payload_json`, its `contentHash()`, a monotonic `pub_version` per
 * project and the internal source signature. Insert-only, never updated.
 */
export const clientPublication = sqliteTable(
  "client_publication",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    pubVersion: integer("pub_version").notNull(),
    payloadJson: text("payload_json").notNull(),
    /** Lowercase hex SHA-256 of the canonical payload without `publishedAt`, `pubVersion` and `computedAt`. */
    contentHash: text("content_hash").notNull(),
    /** Internal source signature the publish was checked against; never public. */
    sourceVersionsJson: text("source_versions_json").notNull(),
    /** The publication that was current when this one was published (`NULL` when none was). */
    previousPublicationId: text("previous_publication_id").references((): AnySQLiteColumn => clientPublication.id),
    changeNote: text("change_note"),
    publishedByUserId: text("published_by_user_id")
      .notNull()
      .references(() => user.id),
    /** The service clock at publish (`B04-L1-16`). */
    publishedAt: text("published_at").notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("client_publication_project_id_pub_version_uq").on(table.projectId, table.pubVersion),
    check(
      "client_publication_pub_version_check",
      sql`typeof(${column(table.pubVersion)}) = 'integer' AND ${column(table.pubVersion)} >= 1`,
    ),
    check("client_publication_payload_json_check", jsonText(table.payloadJson, CLIENT_PAYLOAD_JSON_MAX_LENGTH)),
    check("client_publication_content_hash_check", sha256Hex(table.contentHash)),
    check(
      "client_publication_source_versions_json_check",
      jsonText(table.sourceVersionsJson, CLIENT_SOURCE_VERSIONS_JSON_MAX_LENGTH),
    ),
    check(
      "client_publication_previous_check",
      sql`${column(table.previousPublicationId)} IS NULL OR ${column(table.previousPublicationId)} <> ${column(table.id)}`,
    ),
    check("client_publication_change_note_check", optionalText(table.changeNote, CLIENT_CHANGE_NOTE_MAX_LENGTH)),
    utcIsoTimestampCheck("client_publication_published_at_check", table.publishedAt),
    utcIsoTimestampCheck("client_publication_created_at_check", table.createdAt),
  ],
);

/**
 * A deliverable of one publication: `image`/`pdf` pin an immutable
 * `file_revision` (a later replacement never changes it, `B04-L2-07`), a
 * `link` pins nothing (its `https:` URL lives in the payload). `public_id` is
 * the id the snapshot and `/p/:token/assets/:assetId` carry, unique inside
 * its publication; `id` stays internal.
 */
export const clientPublicationAsset = sqliteTable(
  "client_publication_asset",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id")
      .notNull()
      .references(() => clientPublication.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    publicId: text("public_id").notNull(),
    kind: text("kind", { enum: CLIENT_ASSET_KINDS }).notNull(),
    fileRevisionId: text("file_revision_id").references(() => fileRevision.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("client_publication_asset_publication_id_public_id_uq").on(table.publicationId, table.publicId),
    index("client_publication_asset_file_revision_id_idx").on(table.fileRevisionId),
    check(
      "client_publication_asset_public_id_check",
      sql`${lengthBetween(table.publicId, CLIENT_ASSET_PUBLIC_ID_MIN_LENGTH, CLIENT_ASSET_PUBLIC_ID_MAX_LENGTH)} AND ${column(table.publicId)} NOT GLOB '*[^A-Za-z0-9_-]*'`,
    ),
    check("client_publication_asset_kind_check", inList(table.kind, CLIENT_ASSET_KINDS)),
    check(
      "client_publication_asset_file_revision_check",
      sql`(${column(table.kind)} = 'link') = (${column(table.fileRevisionId)} IS NULL)`,
    ),
    utcIsoTimestampCheck("client_publication_asset_created_at_check", table.createdAt),
  ],
);

/** Withdrawal of a whole publication (`B04-L2-06`): at most one per publication, reason required. */
export const clientPublicationWithdrawal = sqliteTable(
  "client_publication_withdrawal",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id")
      .notNull()
      .references(() => clientPublication.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    reason: text("reason").notNull(),
    withdrawnByUserId: text("withdrawn_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("client_publication_withdrawal_publication_id_uq").on(table.publicationId),
    index("client_publication_withdrawal_project_id_idx").on(table.projectId),
    check(
      "client_publication_withdrawal_reason_check",
      lengthBetween(table.reason, 1, CLIENT_WITHDRAWAL_REASON_MAX_LENGTH),
    ),
    utcIsoTimestampCheck("client_publication_withdrawal_created_at_check", table.createdAt),
  ],
);

/** Withdrawal of one deliverable of one publication: at most one per asset, reason required. */
export const clientAssetWithdrawal = sqliteTable(
  "client_asset_withdrawal",
  {
    id: text("id").primaryKey(),
    assetId: text("asset_id")
      .notNull()
      .references(() => clientPublicationAsset.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    reason: text("reason").notNull(),
    withdrawnByUserId: text("withdrawn_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("client_asset_withdrawal_asset_id_uq").on(table.assetId),
    index("client_asset_withdrawal_project_id_idx").on(table.projectId),
    check("client_asset_withdrawal_reason_check", lengthBetween(table.reason, 1, CLIENT_WITHDRAWAL_REASON_MAX_LENGTH)),
    utcIsoTimestampCheck("client_asset_withdrawal_created_at_check", table.createdAt),
  ],
);

/**
 * `Manually recorded external approval` (`B04-L2-10`): a claimed approver,
 * channel and evidence reference typed by an authenticated recorder for one
 * publication version, optionally one of its deliverables. Append-only.
 */
export const clientExternalApproval = sqliteTable(
  "client_external_approval",
  {
    id: text("id").primaryKey(),
    publicationId: text("publication_id")
      .notNull()
      .references(() => clientPublication.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    assetId: text("asset_id").references(() => clientPublicationAsset.id),
    approverName: text("approver_name").notNull(),
    channel: text("channel", { enum: EXTERNAL_APPROVAL_CHANNELS }).notNull(),
    evidenceReference: text("evidence_reference").notNull(),
    /** WIB calendar date the client approved on, as claimed. */
    approvedOnDate: text("approved_on_date").notNull(),
    note: text("note"),
    recordedByUserId: text("recorded_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("client_external_approval_publication_id_created_at_idx").on(table.publicationId, table.createdAt),
    check(
      "client_external_approval_approver_name_check",
      lengthBetween(table.approverName, 1, EXTERNAL_APPROVER_NAME_MAX_LENGTH),
    ),
    check("client_external_approval_channel_check", inList(table.channel, EXTERNAL_APPROVAL_CHANNELS)),
    check(
      "client_external_approval_evidence_reference_check",
      lengthBetween(table.evidenceReference, 1, EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH),
    ),
    calendarDateCheck("client_external_approval_approved_on_date_check", table.approvedOnDate),
    check("client_external_approval_note_check", optionalText(table.note, EXTERNAL_APPROVAL_NOTE_MAX_LENGTH)),
    utcIsoTimestampCheck("client_external_approval_created_at_check", table.createdAt),
  ],
);

/**
 * Guarded root: a `Read-Only Unlisted Link` (`B04-L1-03`, `B04-L2-08`). Only
 * the token's SHA-256 hex is stored. A revoked link carries its revoke stamp;
 * a `Final Handover` link pins the publication it serves and always expires
 * (`B04-L2-09`). Nothing ever turns a revoked link back to `active`.
 */
export const shareLink = sqliteTable(
  "share_link",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    tokenHash: text("token_hash").notNull(),
    /** Internal label; never shown on `/p/*`. */
    label: text("label").notNull(),
    status: text("status", { enum: SHARE_LINK_STATUSES }).notNull().default("active"),
    expiresAt: text("expires_at"),
    finalHandover: integer("final_handover", { mode: "boolean" }).notNull().default(false),
    pinnedPublicationId: text("pinned_publication_id").references(() => clientPublication.id),
    revokedAt: text("revoked_at"),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id),
    revokeReason: text("revoke_reason"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("share_link_token_hash_uq").on(table.tokenHash),
    index("share_link_project_id_status_idx").on(table.projectId, table.status),
    index("share_link_last_mutation_id_idx").on(table.lastMutationId),
    check("share_link_token_hash_check", sha256Hex(table.tokenHash)),
    check("share_link_label_check", lengthBetween(table.label, 1, SHARE_LINK_LABEL_MAX_LENGTH)),
    check("share_link_status_check", inList(table.status, SHARE_LINK_STATUSES)),
    check(
      "share_link_revocation_check",
      sql`(${column(table.status)} = 'revoked') = (${column(table.revokedAt)} IS NOT NULL) AND (${column(table.revokedAt)} IS NULL) = (${column(table.revokedByUserId)} IS NULL)`,
    ),
    check(
      "share_link_revoke_reason_check",
      sql`${column(table.revokeReason)} IS NULL OR (${column(table.status)} = 'revoked' AND ${lengthBetween(table.revokeReason, 1, SHARE_LINK_REVOKE_REASON_MAX_LENGTH)})`,
    ),
    check(
      "share_link_final_handover_check",
      sql`${column(table.finalHandover)} IN (0, 1) AND (${column(table.finalHandover)} = 1) = (${column(table.pinnedPublicationId)} IS NOT NULL) AND (${column(table.finalHandover)} = 0 OR ${column(table.expiresAt)} IS NOT NULL)`,
    ),
    versionCheck("share_link_version_check", table.version),
    utcIsoTimestampCheck("share_link_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("share_link_revoked_at_check", table.revokedAt),
    utcIsoTimestampCheck("share_link_created_at_check", table.createdAt),
    utcIsoTimestampCheck("share_link_updated_at_check", table.updatedAt),
  ],
);
