import {
  EVIDENCE_PROVIDERS,
  EVIDENCE_SOURCE_STATES,
  GITHUB_EVENTS,
  GITHUB_EVIDENCE_TASKS_MAX,
  GITHUB_PULL_REQUEST_STATES,
  GITHUB_REPO_FULL_NAME_MAX_LENGTH,
  INTEGRATION_RECEIPT_OUTCOMES,
} from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REVOKE_REASON_MAX_LENGTH,
  INTEGRATION_STATUSES,
  PAT_DISPLAY_PREFIX_LENGTH,
  PAT_EXPIRY_DAYS_MAX,
  PAT_EXPIRY_DAYS_MIN,
  PAT_LABEL_MAX_LENGTH,
  PAT_TOKEN_PREFIX,
  PAT_TRANSPORT_SCOPES,
} from "@dotteam/shared/contracts/integrations";
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";
import { project } from "./domain-schema";
import { task, taskEvidence } from "./execution-schema";
import { UTC_ISO_FORMAT_SQL_TEXT, utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-122 integrations schema (migration 0008; docs/spec/07, AC-11, AC-18,
// DEC-022, DEC-027, DEC-029, Batch 05 rules `B05-L1-03`–`05`, `B05-L1-07`).
// Guarded roots: `personal_access_token` and `github_repo_mapping`, with
// `version` >= 1 and an indexed `last_mutation_id`. `integration_receipt`
// records one verified webhook delivery and is purged after 30 days.
// `task_evidence_provenance` is the GitHub source of one `task_evidence` row;
// it is kept, so its unique replay key still refuses an old delivery after the
// purge. No plaintext token and no webhook secret is ever stored. Lists and
// limits come from the shared contracts the request schemas use. Text lengths
// are SQLite `length()` characters.

/** Characters of a stored JSON list (`scopes_json`, `allowed_events_json`). */
export const INTEGRATION_JSON_LIST_MAX_LENGTH = 1_024;
/** Characters of a provider's delivery id. */
export const INTEGRATION_DELIVERY_ID_MAX_LENGTH = 128;
/** Characters of a provider's event name. */
export const INTEGRATION_EVENT_TYPE_MAX_LENGTH = 64;
export const EVIDENCE_SOURCE_ACTOR_MAX_LENGTH = 100;
/** `check:` plus the 19 digits of a 64-bit id. */
export const EVIDENCE_EXTERNAL_ID_MAX_LENGTH = 25;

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

/** Both columns are NULL or both are set. */
function setTogether(first: SQLiteColumn, second: SQLiteColumn): SQL {
  return sql`(${column(first)} IS NULL) = (${column(second)} IS NULL)`;
}

/** Text of a JSON array with at least one element; CASE keeps malformed text away from the JSON functions. */
function jsonList(value: SQLiteColumn): SQL {
  return sql`CASE WHEN length(${column(value)}) <= ${sql.raw(String(INTEGRATION_JSON_LIST_MAX_LENGTH))} AND json_valid(${column(value)}) THEN json_type(${column(value)}) = 'array' AND json_array_length(${column(value)}) >= 1 ELSE 0 END`;
}

function versionCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`${column(value)} >= 1`);
}

/**
 * Stored `owner/repository`: lowercase, one slash, no other characters than
 * GitHub names use, an owner that starts with a letter or digit and a
 * repository that is not `.` or `..`.
 */
function repoFullNameChecks(table: string, value: SQLiteColumn) {
  return [
    check(`${table}_repo_full_name_lower_check`, sql`${column(value)} = lower(${column(value)})`),
    check(
      `${table}_repo_full_name_check`,
      sql`${lengthBetween(value, 3, GITHUB_REPO_FULL_NAME_MAX_LENGTH)} AND ${column(value)} NOT GLOB '*[^A-Za-z0-9._/-]*' AND ${column(value)} GLOB '[A-Za-z0-9]*/?*' AND ${column(value)} NOT GLOB '*/*/*' AND ${column(value)} NOT GLOB '*/.' AND ${column(value)} NOT GLOB '*/..'`,
    ),
  ];
}

/** `active` without any revoke stamp, or `revoked` with time and person; only a revoked row has a reason. */
function revocationChecks(
  table: string,
  columns: Record<"status" | "revokedAt" | "revokedByUserId" | "revokeReason", SQLiteColumn>,
) {
  return [
    check(`${table}_status_check`, inList(columns.status, INTEGRATION_STATUSES)),
    check(
      `${table}_revocation_check`,
      sql`(${column(columns.status)} = 'revoked') = (${column(columns.revokedAt)} IS NOT NULL) AND ${setTogether(columns.revokedAt, columns.revokedByUserId)}`,
    ),
    check(
      `${table}_revoke_reason_check`,
      sql`${column(columns.revokeReason)} IS NULL OR (${column(columns.status)} = 'revoked' AND ${lengthBetween(columns.revokeReason, 1, INTEGRATION_REVOKE_REASON_MAX_LENGTH)})`,
    ),
  ];
}

/**
 * Guarded root: a personal access token (`B05-L1-04`). Only the SHA-256 hex
 * and the first characters of the token are stored. Every token expires
 * `PAT_EXPIRY_DAYS_MIN` to `PAT_EXPIRY_DAYS_MAX` days after `created_at`, with
 * five minutes of tolerance at both ends because `expires_at` is computed from
 * the Worker's clock and `created_at` defaults to D1's. Nothing ever turns a revoked token back to `active`.
 */
export const personalAccessToken = sqliteTable(
  "personal_access_token",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull(),
    /** First `PAT_DISPLAY_PREFIX_LENGTH` characters, to recognize the token in a list. */
    tokenPrefix: text("token_prefix").notNull(),
    label: text("label").notNull(),
    /** The member the token acts as. */
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    transportScope: text("transport_scope", { enum: PAT_TRANSPORT_SCOPES }).notNull(),
    /** JSON array of `PAT_SCOPES`; not enumerated here, because a scope that is in no route map opens nothing. */
    scopesJson: text("scopes_json").notNull(),
    status: text("status", { enum: INTEGRATION_STATUSES }).notNull().default("active"),
    /** No default on purpose: a write without an expiry fails. */
    expiresAt: text("expires_at").notNull(),
    lastUsedAt: text("last_used_at"),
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
    uniqueIndex("personal_access_token_token_hash_uq").on(table.tokenHash),
    index("personal_access_token_user_id_status_idx").on(table.userId, table.status),
    index("personal_access_token_last_mutation_id_idx").on(table.lastMutationId),
    check(
      "personal_access_token_token_hash_check",
      sql`length(${column(table.tokenHash)}) = 64 AND ${column(table.tokenHash)} NOT GLOB '*[^0-9a-f]*'`,
    ),
    check(
      "personal_access_token_token_prefix_check",
      sql`length(${column(table.tokenPrefix)}) = ${sql.raw(String(PAT_DISPLAY_PREFIX_LENGTH))} AND ${column(table.tokenPrefix)} GLOB ${sql.raw(`'${PAT_TOKEN_PREFIX}*'`)} AND ${column(table.tokenPrefix)} NOT GLOB '*[^A-Za-z0-9_-]*'`,
    ),
    check("personal_access_token_label_check", lengthBetween(table.label, 1, PAT_LABEL_MAX_LENGTH)),
    check("personal_access_token_transport_scope_check", inList(table.transportScope, PAT_TRANSPORT_SCOPES)),
    check("personal_access_token_scopes_json_check", jsonList(table.scopesJson)),
    ...revocationChecks("personal_access_token", table),
    check(
      "personal_access_token_expiry_check",
      sql`${column(table.expiresAt)} >= strftime(${sql.raw(UTC_ISO_FORMAT_SQL_TEXT)}, ${column(table.createdAt)}, ${sql.raw(`'+${PAT_EXPIRY_DAYS_MIN} days'`)}, '-5 minutes') AND ${column(table.expiresAt)} <= strftime(${sql.raw(UTC_ISO_FORMAT_SQL_TEXT)}, ${column(table.createdAt)}, ${sql.raw(`'+${PAT_EXPIRY_DAYS_MAX} days'`)}, '+5 minutes')`,
    ),
    versionCheck("personal_access_token_version_check", table.version),
    utcIsoTimestampCheck("personal_access_token_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("personal_access_token_last_used_at_check", table.lastUsedAt),
    utcIsoTimestampCheck("personal_access_token_revoked_at_check", table.revokedAt),
    utcIsoTimestampCheck("personal_access_token_created_at_check", table.createdAt),
    utcIsoTimestampCheck("personal_access_token_updated_at_check", table.updatedAt),
  ],
);

/**
 * Guarded root: one GitHub repository attached to one project (`B05-L1-07`).
 * A repository has at most one active mapping; a revoked mapping stays as the
 * history of the evidence it attached. The webhook secret is derived from the
 * mapping id, never stored.
 */
export const githubRepoMapping = sqliteTable(
  "github_repo_mapping",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    repoFullName: text("repo_full_name").notNull(),
    /** JSON array of `GITHUB_EVENTS`; an event that is not listed is `ignored`. */
    allowedEventsJson: text("allowed_events_json").notNull(),
    status: text("status", { enum: INTEGRATION_STATUSES }).notNull().default("active"),
    revokedAt: text("revoked_at"),
    revokedByUserId: text("revoked_by_user_id").references(() => user.id),
    revokeReason: text("revoke_reason"),
    /** Deliveries stop while this member is not active. */
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("github_repo_mapping_active_repo_full_name_uq")
      .on(table.repoFullName)
      .where(sql`${column(table.status)} = 'active'`),
    index("github_repo_mapping_project_id_status_idx").on(table.projectId, table.status),
    index("github_repo_mapping_last_mutation_id_idx").on(table.lastMutationId),
    ...repoFullNameChecks("github_repo_mapping", table.repoFullName),
    check("github_repo_mapping_allowed_events_json_check", jsonList(table.allowedEventsJson)),
    ...revocationChecks("github_repo_mapping", table),
    versionCheck("github_repo_mapping_version_check", table.version),
    utcIsoTimestampCheck("github_repo_mapping_revoked_at_check", table.revokedAt),
    utcIsoTimestampCheck("github_repo_mapping_created_at_check", table.createdAt),
    utcIsoTimestampCheck("github_repo_mapping_updated_at_check", table.updatedAt),
  ],
);

/**
 * One webhook delivery with a valid signature: a redelivery repeats its
 * `delivery_id` and is refused here. Ephemeral: `created_at` is the time the
 * delivery was received and the row is deleted 30 days later, like
 * `mutation_receipt`.
 */
export const integrationReceipt = sqliteTable(
  "integration_receipt",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: EVIDENCE_PROVIDERS }).notNull(),
    deliveryId: text("delivery_id").notNull(),
    mappingId: text("mapping_id")
      .notNull()
      .references(() => githubRepoMapping.id),
    /** The provider's event name, also of an event that is not attached. */
    eventType: text("event_type").notNull(),
    outcome: text("outcome", { enum: INTEGRATION_RECEIPT_OUTCOMES }).notNull(),
    attachedCount: integer("attached_count").notNull().default(0),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("integration_receipt_provider_delivery_id_uq").on(table.provider, table.deliveryId),
    index("integration_receipt_mapping_id_created_at_idx").on(table.mappingId, table.createdAt),
    index("integration_receipt_created_at_idx").on(table.createdAt),
    check("integration_receipt_provider_check", inList(table.provider, EVIDENCE_PROVIDERS)),
    check(
      "integration_receipt_delivery_id_check",
      lengthBetween(table.deliveryId, 1, INTEGRATION_DELIVERY_ID_MAX_LENGTH),
    ),
    check(
      "integration_receipt_event_type_check",
      sql`${lengthBetween(table.eventType, 1, INTEGRATION_EVENT_TYPE_MAX_LENGTH)} AND ${column(table.eventType)} NOT GLOB '*[^a-z0-9_]*'`,
    ),
    check("integration_receipt_outcome_check", inList(table.outcome, INTEGRATION_RECEIPT_OUTCOMES)),
    check(
      "integration_receipt_attached_count_check",
      sql`${column(table.attachedCount)} BETWEEN 0 AND ${sql.raw(String(GITHUB_EVIDENCE_TASKS_MAX))} AND (${column(table.outcome)} = 'attached') = (${column(table.attachedCount)} > 0)`,
    ),
    utcIsoTimestampCheck("integration_receipt_created_at_check", table.createdAt),
  ],
);

/**
 * GitHub source of one `task_evidence` row (`B05-L1-03`, DEC-022). Everything
 * except the acceptance pair is written once with the evidence and never
 * changed: another state of the same pull request or check run is another
 * evidence row. The replay key is durable, so a delivery sent again after its
 * receipt was purged attaches nothing. `task_id` repeats the evidence's task
 * for that key and must be copied from the same row. `accepted_at` NULL means
 * candidate evidence that no person has accepted yet.
 */
export const taskEvidenceProvenance = sqliteTable(
  "task_evidence_provenance",
  {
    id: text("id").primaryKey(),
    taskEvidenceId: text("task_evidence_id")
      .notNull()
      .references(() => taskEvidence.id),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    provider: text("provider", { enum: EVIDENCE_PROVIDERS }).notNull(),
    repoFullName: text("repo_full_name").notNull(),
    /** `pr:<number>` for `pull_request`, `check:<id>` for `check_run`. */
    externalId: text("external_id").notNull(),
    /** Commit the event is about; a check run finds the pull request rows of its commit through it. */
    headSha: text("head_sha"),
    eventType: text("event_type", { enum: GITHUB_EVENTS }).notNull(),
    /** GitHub login; never a DotTeam member id. */
    sourceActor: text("source_actor").notNull(),
    sourceState: text("source_state", { enum: EVIDENCE_SOURCE_STATES }).notNull(),
    sourceUpdatedAt: text("source_updated_at").notNull(),
    /** Delivery that attached the row; not a foreign key, because its receipt is purged. */
    deliveryId: text("delivery_id").notNull(),
    acceptedAt: text("accepted_at"),
    acceptedByUserId: text("accepted_by_user_id").references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("task_evidence_provenance_task_evidence_id_uq").on(table.taskEvidenceId),
    uniqueIndex("task_evidence_provenance_replay_uq").on(
      table.taskId,
      table.provider,
      table.repoFullName,
      table.externalId,
      table.sourceState,
      table.sourceUpdatedAt,
    ),
    index("task_evidence_provenance_repo_full_name_head_sha_idx").on(table.repoFullName, table.headSha),
    index("task_evidence_provenance_delivery_id_idx").on(table.deliveryId),
    check("task_evidence_provenance_provider_check", inList(table.provider, EVIDENCE_PROVIDERS)),
    ...repoFullNameChecks("task_evidence_provenance", table.repoFullName),
    check("task_evidence_provenance_event_type_check", inList(table.eventType, GITHUB_EVENTS)),
    check(
      "task_evidence_provenance_external_id_check",
      sql`length(${column(table.externalId)}) <= ${sql.raw(String(EVIDENCE_EXTERNAL_ID_MAX_LENGTH))} AND ((${column(table.eventType)} = 'pull_request' AND ${column(table.externalId)} GLOB 'pr:[1-9]*' AND substr(${column(table.externalId)}, 4) NOT GLOB '*[^0-9]*') OR (${column(table.eventType)} = 'check_run' AND ${column(table.externalId)} GLOB 'check:[1-9]*' AND substr(${column(table.externalId)}, 7) NOT GLOB '*[^0-9]*'))`,
    ),
    check(
      "task_evidence_provenance_head_sha_check",
      sql`${column(table.headSha)} IS NULL OR (length(${column(table.headSha)}) IN (40, 64) AND ${column(table.headSha)} NOT GLOB '*[^0-9a-f]*')`,
    ),
    check(
      "task_evidence_provenance_source_actor_check",
      lengthBetween(table.sourceActor, 1, EVIDENCE_SOURCE_ACTOR_MAX_LENGTH),
    ),
    check("task_evidence_provenance_source_state_check", inList(table.sourceState, EVIDENCE_SOURCE_STATES)),
    check(
      "task_evidence_provenance_event_state_check",
      sql`(${column(table.eventType)} = 'pull_request') = (${inList(table.sourceState, GITHUB_PULL_REQUEST_STATES)})`,
    ),
    check(
      "task_evidence_provenance_delivery_id_check",
      lengthBetween(table.deliveryId, 1, INTEGRATION_DELIVERY_ID_MAX_LENGTH),
    ),
    check("task_evidence_provenance_acceptance_check", setTogether(table.acceptedAt, table.acceptedByUserId)),
    utcIsoTimestampCheck("task_evidence_provenance_source_updated_at_check", table.sourceUpdatedAt),
    utcIsoTimestampCheck("task_evidence_provenance_accepted_at_check", table.acceptedAt),
    utcIsoTimestampCheck("task_evidence_provenance_created_at_check", table.createdAt),
  ],
);
