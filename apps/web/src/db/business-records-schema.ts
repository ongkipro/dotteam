import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  CLIENT_CONTACT_EMAIL_MAX_LENGTH,
  CLIENT_CONTACT_NAME_MAX_LENGTH,
  CLIENT_CONTACT_PHONE_MAX_LENGTH,
  CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH,
} from "@dotteam/shared/contracts/clients";
import {
  INTAKE_ITEM_DESCRIPTION_MAX_LENGTH,
  INTAKE_ITEM_KINDS,
  INTAKE_ITEM_REASON_MAX_LENGTH,
  INTAKE_ITEM_SOURCE_REF_MAX_LENGTH,
  INTAKE_ITEM_STATUSES,
  INTAKE_ITEM_TITLE_MAX_LENGTH,
  SCOPE_CHANGE_ADDED_MILESTONES_MAX,
  SCOPE_CHANGE_REASON_MAX_LENGTH,
  SCOPE_CHANGE_SCHEDULE_DAYS_MAX,
  SCOPE_CHANGE_STATUSES,
} from "@dotteam/shared/contracts/requests";
import {
  LIST_SURFACES,
  SAVED_VIEW_FILTERS_JSON_MAX_LENGTH,
  SAVED_VIEW_NAME_MAX_LENGTH,
} from "@dotteam/shared/contracts/saved-views";
import { user } from "./auth-schema";
import { projectBaseline } from "./coordination-schema";
import { client, project } from "./domain-schema";
import { task } from "./execution-schema";
import {
  column,
  inList,
  integerAtLeast,
  integerBetween,
  jsonArray,
  jsonText,
  lengthBetween,
  nameChecks,
  optionalText,
  rootColumns,
  rootConstraints,
  setExactlyWhen,
  setTogether,
  stateVersionCheck,
  stateVersionColumn,
} from "./process-columns";
import { utcIsoTimestampCheck } from "./utc-timestamp";

// TASK-135 client contacts, requests, scope changes and saved views (migration 0010;
// AC-06, DEC-020, DEC-025, DEC-040 to DEC-042, Register A of the Batch 06
// queue). Every table is a guarded root with `version` >= 1 and an indexed
// `last_mutation_id`. The `client` table itself is in ./domain-schema, because
// `project.client_id` points at it. No contract value and no invoice is stored.

export const CLIENT_CONTACT_STATUSES = ["active", "removed"] as const;
export const SAVED_VIEW_STATUSES = ["active", "deleted"] as const;
/** What stays of the name of a removed contact. */
export const REMOVED_CONTACT_NAME = "Removed contact";

/** Guarded root and child of its client: a person there. Removing one empties the personal fields and keeps the row. */
export const clientContact = sqliteTable(
  "client_contact",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => client.id),
    name: text("name").notNull(),
    roleTitle: text("role_title").notNull().default(""),
    email: text("email").notNull().default(""),
    phone: text("phone").notNull().default(""),
    status: text("status", { enum: CLIENT_CONTACT_STATUSES }).notNull().default("active"),
    ...rootColumns(),
  },
  (table) => [
    index("client_contact_client_id_status_name_idx").on(table.clientId, table.status, table.name),
    check("client_contact_name_check", lengthBetween(table.name, 1, CLIENT_CONTACT_NAME_MAX_LENGTH)),
    check("client_contact_role_title_check", lengthBetween(table.roleTitle, 0, CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH)),
    check("client_contact_email_check", lengthBetween(table.email, 0, CLIENT_CONTACT_EMAIL_MAX_LENGTH)),
    check("client_contact_phone_check", lengthBetween(table.phone, 0, CLIENT_CONTACT_PHONE_MAX_LENGTH)),
    check("client_contact_status_check", inList(table.status, CLIENT_CONTACT_STATUSES)),
    check(
      "client_contact_removed_check",
      sql`${column(table.status)} <> 'removed' OR (${column(table.name)} = '${sql.raw(REMOVED_CONTACT_NAME)}' AND ${column(table.roleTitle)} = '' AND ${column(table.email)} = '' AND ${column(table.phone)} = '')`,
    ),
    ...rootConstraints("client_contact", table),
  ],
);

/**
 * Guarded root: a captured request or idea. The decided pair belongs to a
 * request that ended as `in_scope` or `rejected`; out of scope it is the scope
 * change that is decided, so the pair stays empty and a person who cannot see
 * the project is told nothing about it.
 */
export const intakeItem = sqliteTable(
  "intake_item",
  {
    id: text("id").primaryKey(),
    stateVersion: stateVersionColumn(),
    kind: text("kind", { enum: INTAKE_ITEM_KINDS }).notNull(),
    title: text("title").notNull(),
    titleNormalized: text("title_normalized").notNull(),
    description: text("description").notNull().default(""),
    sourceRef: text("source_ref"),
    projectId: text("project_id").references(() => project.id),
    clientId: text("client_id").references(() => client.id),
    status: text("status", { enum: INTAKE_ITEM_STATUSES }).notNull().default("captured"),
    /** The one task it became; of the same project by a guard condition (`task_linkable`). */
    taskId: text("task_id").references(() => task.id),
    decisionReason: text("decision_reason"),
    decidedAt: text("decided_at"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id),
    capturedByUserId: text("captured_by_user_id")
      .notNull()
      .references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    /** Parent key of a scope change, so a request with one keeps its project (`REQUEST_PROJECT_FIXED`). */
    uniqueIndex("intake_item_id_project_id_uq").on(table.id, table.projectId),
    index("intake_item_project_id_status_updated_at_id_idx").on(
      table.projectId,
      table.status,
      table.updatedAt,
      table.id,
    ),
    index("intake_item_captured_by_user_id_updated_at_id_idx").on(table.capturedByUserId, table.updatedAt, table.id),
    index("intake_item_status_updated_at_id_idx").on(table.status, table.updatedAt, table.id),
    index("intake_item_client_id_idx").on(table.clientId),
    index("intake_item_task_id_idx").on(table.taskId),
    stateVersionCheck("intake_item", table),
    check("intake_item_kind_check", inList(table.kind, INTAKE_ITEM_KINDS)),
    ...nameChecks("intake_item", table.title, table.titleNormalized, INTAKE_ITEM_TITLE_MAX_LENGTH),
    check("intake_item_description_check", lengthBetween(table.description, 0, INTAKE_ITEM_DESCRIPTION_MAX_LENGTH)),
    check("intake_item_source_ref_check", optionalText(table.sourceRef, INTAKE_ITEM_SOURCE_REF_MAX_LENGTH)),
    check("intake_item_status_check", inList(table.status, INTAKE_ITEM_STATUSES)),
    check(
      "intake_item_project_check",
      sql`${column(table.projectId)} IS NOT NULL OR ${column(table.status)} NOT IN ('in_scope', 'out_of_scope')`,
    ),
    check("intake_item_task_check", setExactlyWhen(table.taskId, sql`${column(table.status)} = 'in_scope'`)),
    check(
      "intake_item_decision_reason_check",
      sql`${setExactlyWhen(table.decisionReason, sql`${column(table.status)} = 'rejected'`)} AND (${optionalText(table.decisionReason, INTAKE_ITEM_REASON_MAX_LENGTH)})`,
    ),
    check(
      "intake_item_decided_check",
      sql`${setExactlyWhen(table.decidedAt, inList(table.status, ["in_scope", "rejected"]))} AND ${setTogether(table.decidedAt, table.decidedByUserId)}`,
    ),
    utcIsoTimestampCheck("intake_item_decided_at_check", table.decidedAt),
    ...rootConstraints("intake_item", table),
  ],
);

/**
 * Guarded root: a proposal that alters the plan only after approval. The
 * amount stands here only. That a base is missing only for a retainer is a
 * guard condition (`scope_change_base_valid`), because a CHECK cannot read
 * `project`.
 */
export const scopeChange = sqliteTable(
  "scope_change",
  {
    id: text("id").primaryKey(),
    intakeItemId: text("intake_item_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    status: text("status", { enum: SCOPE_CHANGE_STATUSES }).notNull().default("proposed"),
    baseBaselineVersion: integer("base_baseline_version"),
    scheduleImpactDays: integer("schedule_impact_days").notNull(),
    /** Whole rupiah; negative for a lower cost. */
    costImpactIdr: integer("cost_impact_idr").notNull(),
    reason: text("reason").notNull(),
    addMilestonesJson: text("add_milestones_json").notNull().default("[]"),
    excludeMilestoneIdsJson: text("exclude_milestone_ids_json").notNull().default("[]"),
    proposedByUserId: text("proposed_by_user_id")
      .notNull()
      .references(() => user.id),
    decidedAt: text("decided_at"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id),
    decidedReason: text("decided_reason"),
    /** The plan version the approval made. */
    approvedBaselineVersion: integer("approved_baseline_version"),
    ...rootColumns(),
  },
  (table) => [
    /** One key, so a scope change is in the project of its request. */
    foreignKey({
      name: "scope_change_intake_item_id_project_id_fk",
      columns: [table.intakeItemId, table.projectId],
      foreignColumns: [intakeItem.id, intakeItem.projectId],
    }),
    /** The base is a plan version of the same project; unchecked while it is NULL. */
    foreignKey({
      name: "scope_change_project_id_base_baseline_version_fk",
      columns: [table.projectId, table.baseBaselineVersion],
      foreignColumns: [projectBaseline.projectId, projectBaseline.baselineVersion],
    }),
    /** Parent key of a notification that names a request and its scope change. */
    uniqueIndex("scope_change_intake_item_id_id_uq").on(table.intakeItemId, table.id),
    uniqueIndex("scope_change_intake_item_id_open_uq")
      .on(table.intakeItemId)
      .where(inList(table.status, ["proposed", "approved"])),
    index("scope_change_project_id_status_created_at_id_idx").on(
      table.projectId,
      table.status,
      table.createdAt,
      table.id,
    ),
    check("scope_change_status_check", inList(table.status, SCOPE_CHANGE_STATUSES)),
    check(
      "scope_change_base_baseline_version_check",
      sql`${column(table.baseBaselineVersion)} IS NULL OR (${integerAtLeast(table.baseBaselineVersion, 1)})`,
    ),
    check(
      "scope_change_schedule_impact_days_check",
      integerBetween(table.scheduleImpactDays, -SCOPE_CHANGE_SCHEDULE_DAYS_MAX, SCOPE_CHANGE_SCHEDULE_DAYS_MAX),
    ),
    check(
      "scope_change_cost_impact_idr_check",
      integerBetween(table.costImpactIdr, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    ),
    check("scope_change_reason_check", lengthBetween(table.reason, 1, SCOPE_CHANGE_REASON_MAX_LENGTH)),
    check(
      "scope_change_add_milestones_json_check",
      jsonText(table.addMilestonesJson, jsonArray(table.addMilestonesJson, SCOPE_CHANGE_ADDED_MILESTONES_MAX)),
    ),
    check(
      "scope_change_exclude_milestone_ids_json_check",
      jsonText(table.excludeMilestoneIdsJson, jsonArray(table.excludeMilestoneIdsJson)),
    ),
    check(
      "scope_change_decided_check",
      sql`${setExactlyWhen(table.decidedAt, sql`${column(table.status)} <> 'proposed'`)} AND ${setTogether(table.decidedAt, table.decidedByUserId)}`,
    ),
    check(
      "scope_change_decided_reason_check",
      sql`${setExactlyWhen(table.decidedReason, sql`${column(table.status)} = 'rejected'`)} AND (${optionalText(table.decidedReason, SCOPE_CHANGE_REASON_MAX_LENGTH)})`,
    ),
    // NULL for a base that is NULL, so an approval on a retainer names no plan version.
    check(
      "scope_change_approved_baseline_version_check",
      sql`${column(table.approvedBaselineVersion)} IS CASE WHEN ${column(table.status)} = 'approved' THEN ${column(table.baseBaselineVersion)} + 1 END`,
    ),
    utcIsoTimestampCheck("scope_change_decided_at_check", table.decidedAt),
    ...rootConstraints("scope_change", table),
  ],
);

/** Guarded root: a person's named filters of one list, never its results. */
export const savedView = sqliteTable(
  "saved_view",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    surface: text("surface", { enum: LIST_SURFACES }).notNull(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    /** Read again through the schema of its surface; one that no longer parses can only be deleted. */
    filtersJson: text("filters_json").notNull(),
    status: text("status", { enum: SAVED_VIEW_STATUSES }).notNull().default("active"),
    ...rootColumns(),
  },
  (table) => [
    uniqueIndex("saved_view_user_id_surface_name_normalized_active_uq")
      .on(table.userId, table.surface, table.nameNormalized)
      .where(sql`${column(table.status)} = 'active'`),
    check("saved_view_surface_check", inList(table.surface, LIST_SURFACES)),
    ...nameChecks("saved_view", table.name, table.nameNormalized, SAVED_VIEW_NAME_MAX_LENGTH),
    check(
      "saved_view_filters_json_check",
      sql`${lengthBetween(table.filtersJson, 0, SAVED_VIEW_FILTERS_JSON_MAX_LENGTH)} AND ${jsonText(table.filtersJson, sql`json_type(${column(table.filtersJson)}) = 'object'`)}`,
    ),
    check("saved_view_status_check", inList(table.status, SAVED_VIEW_STATUSES)),
    ...rootConstraints("saved_view", table),
  ],
);
