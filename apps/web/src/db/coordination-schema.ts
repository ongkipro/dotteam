import { sql, type SQL } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type { ProjectHealth } from "@dotteam/shared";
import { MESSAGE_NOTIFICATION_KINDS } from "@dotteam/shared/contracts/conversations";
import { user } from "./auth-schema";
import { intakeItem, scopeChange } from "./business-records-schema";
import { message } from "./conversation-schema";
import { PROJECT_LIFECYCLES, project, team } from "./domain-schema";
import {
  ACTION_REQUIRED_NOTIFICATION_KINDS,
  ACTORLESS_NOTIFICATION_KIND,
  HANDOVER_NOTIFICATION_KINDS,
  NOTIFICATION_KINDS,
  REQUEST_NOTIFICATION_KINDS,
  SCOPE_CHANGE_NOTIFICATION_KINDS,
  WORKFLOW_NOTIFICATION_KINDS,
  WORKFLOW_STEP_NOTIFICATION_KINDS,
  blocker,
  comment,
  projectUpdate,
  task,
} from "./execution-schema";
import { outboxEvent } from "./schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";
import { workflowRun, workflowRunStep } from "./workflow-schema";

// TASK-076 domain schema v3 for team coordination (migration 0006; docs/spec/06
// §Logical data model, DEC-020, DEC-022, DEC-024, Batch 03 rules `B03-L1-03`,
// `B03-L2-02`–`10` in docs/spec/09). One private workspace, so no `org_id`.
// Guarded roots (`milestone`, `project_period_kpi`, `handover`,
// `comment_assignment`) carry `version` >= 1 and an indexed `last_mutation_id`.
// Every other table is an insert-only or deletable child written in the same
// guarded batch as its root, or (`job_run`, `outbox_dispatch_receipt`) a
// scheduled-job record. The Batch 02 `notification` table lives here since
// 0006 rebuilt it with a `handover_id` reference; 0009 (TASK-111) rebuilt it
// again for message alerts and 0010 (TASK-135) for workflow runs and requests.
// Text lengths are SQLite `length()` characters.

export const COORDINATION_REASON_MAX_LENGTH = 1000;
export const MILESTONE_NAME_MAX_LENGTH = 120;
export const MILESTONE_CRITERIA_MAX_LENGTH = 4000;
export const HANDOVER_TITLE_MAX_LENGTH = 200;
export const HANDOVER_TEXT_MAX_LENGTH = 4000;
export const PERIOD_KPI_NAME_MAX_LENGTH = 120;
export const PERIOD_KPI_UNIT_MAX_LENGTH = 40;
export const PERIOD_KPI_SOURCE_MAX_LENGTH = 200;
export const JOB_RUN_ERROR_MAX_LENGTH = 1000;

/** Milestone states (`HealthMilestone.state`): only `active` counts for health and verification. */
export const MILESTONE_STATUSES = ["active", "verified", "excluded"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const PROJECT_HEALTH_VALUES = [
  "on_track",
  "at_risk",
  "off_track",
] as const satisfies readonly ProjectHealth[];

/** Roles that may record a health override (`Staff` is refused, DEC-022). */
export const HEALTH_OVERRIDE_ROLES = ["owner", "director", "cto"] as const;

/** Handover lifecycle (docs/spec/02 Handover row, `B03-L2-08`). */
export const HANDOVER_STATUSES = [
  "draft",
  "offered",
  "changes_requested",
  "acknowledged",
  "closed",
  "canceled",
] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];
/**
 * Custody has moved to the receiving team: only `Acknowledge` reaches these;
 * in every other state (`draft`, `offered`, `changes_requested`, `canceled`)
 * the sending team keeps custody (DEC-022).
 */
export const HANDOVER_RECEIVER_CUSTODY_STATUSES = ["acknowledged", "closed"] as const;

export const HANDOVER_EVENT_KINDS = [
  "created",
  "updated",
  "offered",
  "changes_requested",
  "acknowledged",
  "closed",
  "canceled",
  "escalated",
] as const;
export type HandoverEventKind = (typeof HANDOVER_EVENT_KINDS)[number];

/** Assigned comment lifecycle: `open → acknowledged → resolved ↔ open` (`B03-L2-10`). */
export const COMMENT_ASSIGNMENT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type CommentAssignmentStatus = (typeof COMMENT_ASSIGNMENT_STATUSES)[number];

/** Bounded scheduled jobs of `worker/scheduled.ts` (`B03-L1-04`). */
export const JOB_NAMES = [
  "outbox_dispatch",
  "handover_escalation",
  "orphan_upload_cleanup",
  "ephemeral_retention_cleanup",
] as const;
export type JobName = (typeof JOB_NAMES)[number];
export const JOB_RUN_TRIGGERS = ["scheduled", "manual"] as const;
export const JOB_RUN_STATUSES = ["running", "succeeded", "failed"] as const;

/** Outbox consumers; Batch 03 has only the in-app consumer. */
export const OUTBOX_CONSUMER_NAMES = ["in_app"] as const;
export const OUTBOX_DISPATCH_OUTCOMES = ["dispatched", "skipped_unauthorized"] as const;

function column(value: SQLiteColumn): SQL {
  return sql`${sql.identifier(value.name)}`;
}

function inList(value: SQLiteColumn, values: readonly string[]): SQL {
  return sql`${column(value)} IN (${sql.raw(values.map((item) => `'${item}'`).join(", "))})`;
}

function isZeroOrOne(value: SQLiteColumn): SQL {
  return sql`${column(value)} IN (0, 1)`;
}

/** NOT NULL text of min..max characters. */
function lengthBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`length(${column(value)}) BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`;
}

/** Text of at most max characters, or NULL. */
function lengthAtMost(value: SQLiteColumn, max: number): SQL {
  return sql`${column(value)} IS NULL OR length(${column(value)}) <= ${sql.raw(String(max))}`;
}

/** A reason of 1..max characters, or NULL. */
function optionalReason(value: SQLiteColumn): SQL {
  return sql`${column(value)} IS NULL OR ${lengthBetween(value, 1, COORDINATION_REASON_MAX_LENGTH)}`;
}

/** Both columns are NULL or both are set (an actor and the time it acted). */
function setTogether(first: SQLiteColumn, second: SQLiteColumn): SQL {
  return sql`(${column(first)} IS NULL) = (${column(second)} IS NULL)`;
}

/** Stored as an SQLite number, never text or blob (a KPI value). */
function isNumber(value: SQLiteColumn): SQL {
  return sql`typeof(${column(value)}) IN ('integer', 'real')`;
}

/** Date-only calendar value (`YYYY-MM-DD`, Asia/Jakarta per DEC-013) or NULL. */
function calendarDateCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`date(${column(value)}) IS ${column(value)}`);
}

function dateOrderCheck(name: string, start: SQLiteColumn, end: SQLiteColumn) {
  return check(
    name,
    sql`${column(start)} IS NULL OR ${column(end)} IS NULL OR ${column(start)} <= ${column(end)}`,
  );
}

function versionCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`${column(value)} >= 1`);
}

/** Insert-only lifecycle history of a project (`B03-L2-03`): one row per transition. */
export const projectLifecycleEvent = sqliteTable(
  "project_lifecycle_event",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    fromLifecycle: text("from_lifecycle", { enum: PROJECT_LIFECYCLES }).notNull(),
    toLifecycle: text("to_lifecycle", { enum: PROJECT_LIFECYCLES }).notNull(),
    /** Required for `On hold` and `Canceled`; a retainer completion's reason too. */
    reason: text("reason"),
    /** The WIB review date of an `On hold` transition, only then. */
    nextReviewDate: text("next_review_date"),
    /** A completion's deliverable acceptance (derived for finite, explicit for retainer); 1 exactly on `completed`. */
    deliverablesAccepted: integer("deliverables_accepted", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("project_lifecycle_event_project_id_created_at_idx").on(table.projectId, table.createdAt),
    check("project_lifecycle_event_from_lifecycle_check", inList(table.fromLifecycle, PROJECT_LIFECYCLES)),
    check("project_lifecycle_event_to_lifecycle_check", inList(table.toLifecycle, PROJECT_LIFECYCLES)),
    check(
      "project_lifecycle_event_change_check",
      sql`${column(table.fromLifecycle)} <> ${column(table.toLifecycle)}`,
    ),
    check("project_lifecycle_event_reason_check", optionalReason(table.reason)),
    check(
      "project_lifecycle_event_reason_required_check",
      sql`${column(table.toLifecycle)} NOT IN ('on_hold', 'canceled') OR ${column(table.reason)} IS NOT NULL`,
    ),
    calendarDateCheck("project_lifecycle_event_next_review_date_check", table.nextReviewDate),
    check(
      "project_lifecycle_event_next_review_check",
      sql`(${column(table.toLifecycle)} = 'on_hold') = (${column(table.nextReviewDate)} IS NOT NULL)`,
    ),
    // 0007 (TASK-096) rebuilt this leaf so a completion always records accepted deliverables.
    check(
      "project_lifecycle_event_deliverables_accepted_check",
      sql`${isZeroOrOne(table.deliverablesAccepted)} AND (${column(table.toLifecycle)} = 'completed') = (${column(table.deliverablesAccepted)} = 1)`,
    ),
    utcIsoTimestampCheck("project_lifecycle_event_created_at_check", table.createdAt),
  ],
);

/**
 * Immutable baseline version of a project (`B03-L2-04`, AC-05): `v1` has no
 * reason, every revision `v2+` has one; rows are never updated.
 */
export const projectBaseline = sqliteTable(
  "project_baseline",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    baselineVersion: integer("baseline_version").notNull(),
    reason: text("reason"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("project_baseline_project_id_baseline_version_uq").on(
      table.projectId,
      table.baselineVersion,
    ),
    check("project_baseline_baseline_version_check", sql`${column(table.baselineVersion)} >= 1`),
    check("project_baseline_reason_check", optionalReason(table.reason)),
    check(
      "project_baseline_revision_reason_check",
      sql`(${column(table.baselineVersion)} > 1) = (${column(table.reason)} IS NOT NULL)`,
    ),
    utcIsoTimestampCheck("project_baseline_created_at_check", table.createdAt),
  ],
);

/** Weighted milestone of a finite project (docs/spec/02 §Milestone, `B03-L2-05`). */
export const milestone = sqliteTable(
  "milestone",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    name: text("name").notNull(),
    /** Search key written by the service (NFKC, trimmed, single spaces, lowercase). */
    nameNormalized: text("name_normalized").notNull(),
    /** Completion criteria. */
    criteria: text("criteria").notNull().default(""),
    /** Positive integer weight of the weighted progress (DEC-024). */
    weight: integer("weight").notNull(),
    startDate: text("start_date"),
    targetDate: text("target_date").notNull(),
    status: text("status", { enum: MILESTONE_STATUSES }).notNull().default("active"),
    verifiedAt: text("verified_at"),
    verifiedByUserId: text("verified_by_user_id").references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("milestone_project_id_status_target_date_idx").on(
      table.projectId,
      table.status,
      table.targetDate,
    ),
    index("milestone_last_mutation_id_idx").on(table.lastMutationId),
    check("milestone_name_check", lengthBetween(table.name, 1, MILESTONE_NAME_MAX_LENGTH)),
    check("milestone_criteria_check", lengthAtMost(table.criteria, MILESTONE_CRITERIA_MAX_LENGTH)),
    check(
      "milestone_weight_check",
      sql`typeof(${column(table.weight)}) = 'integer' AND ${column(table.weight)} >= 1`,
    ),
    calendarDateCheck("milestone_start_date_check", table.startDate),
    calendarDateCheck("milestone_target_date_check", table.targetDate),
    dateOrderCheck("milestone_date_order_check", table.startDate, table.targetDate),
    check("milestone_status_check", inList(table.status, MILESTONE_STATUSES)),
    check(
      "milestone_verification_check",
      sql`(${column(table.status)} = 'verified') = (${column(table.verifiedAt)} IS NOT NULL) AND ${setTogether(table.verifiedAt, table.verifiedByUserId)}`,
    ),
    versionCheck("milestone_version_check", table.version),
    utcIsoTimestampCheck("milestone_verified_at_check", table.verifiedAt),
    utcIsoTimestampCheck("milestone_created_at_check", table.createdAt),
    utcIsoTimestampCheck("milestone_updated_at_check", table.updatedAt),
  ],
);

/** The milestones of one baseline version with their weight at that version (immutable). */
export const projectBaselineMilestone = sqliteTable(
  "project_baseline_milestone",
  {
    projectBaselineId: text("project_baseline_id")
      .notNull()
      .references(() => projectBaseline.id),
    milestoneId: text("milestone_id")
      .notNull()
      .references(() => milestone.id),
    weight: integer("weight").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectBaselineId, table.milestoneId] }),
    index("project_baseline_milestone_milestone_id_idx").on(table.milestoneId),
    check(
      "project_baseline_milestone_weight_check",
      sql`typeof(${column(table.weight)}) = 'integer' AND ${column(table.weight)} >= 1`,
    ),
  ],
);

/**
 * Unversioned child of a milestone: a task belongs to at most one milestone
 * (primary key `task_id`). `required` tasks gate verification and health.
 */
export const milestoneTask = sqliteTable(
  "milestone_task",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => task.id),
    milestoneId: text("milestone_id")
      .notNull()
      .references(() => milestone.id),
    required: integer("required", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    index("milestone_task_milestone_id_idx").on(table.milestoneId),
    check("milestone_task_required_check", isZeroOrOne(table.required)),
  ],
);

/** Retainer period KPI target and approved actual; a NULL actual reads `Unknown`, never `0` (DEC-024). */
export const projectPeriodKpi = sqliteTable(
  "project_period_kpi",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    name: text("name").notNull(),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    targetValue: real("target_value").notNull(),
    actualValue: real("actual_value"),
    unit: text("unit").notNull().default(""),
    measurementSource: text("measurement_source").notNull().default(""),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("project_period_kpi_project_id_period_start_idx").on(table.projectId, table.periodStart),
    index("project_period_kpi_last_mutation_id_idx").on(table.lastMutationId),
    check("project_period_kpi_name_check", lengthBetween(table.name, 1, PERIOD_KPI_NAME_MAX_LENGTH)),
    calendarDateCheck("project_period_kpi_period_start_check", table.periodStart),
    calendarDateCheck("project_period_kpi_period_end_check", table.periodEnd),
    dateOrderCheck("project_period_kpi_period_order_check", table.periodStart, table.periodEnd),
    check("project_period_kpi_target_value_check", isNumber(table.targetValue)),
    check(
      "project_period_kpi_actual_value_check",
      sql`${column(table.actualValue)} IS NULL OR ${isNumber(table.actualValue)}`,
    ),
    check("project_period_kpi_unit_check", lengthAtMost(table.unit, PERIOD_KPI_UNIT_MAX_LENGTH)),
    check(
      "project_period_kpi_measurement_source_check",
      lengthAtMost(table.measurementSource, PERIOD_KPI_SOURCE_MAX_LENGTH),
    ),
    versionCheck("project_period_kpi_version_check", table.version),
    utcIsoTimestampCheck("project_period_kpi_created_at_check", table.createdAt),
    utcIsoTimestampCheck("project_period_kpi_updated_at_check", table.updatedAt),
  ],
);

/**
 * Insert-only 7-day health override (`B03-L2-07`); the latest unexpired row
 * applies and the computed base health is always shown beside it.
 */
export const projectHealthOverride = sqliteTable(
  "project_health_override",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    health: text("health", { enum: PROJECT_HEALTH_VALUES }).notNull(),
    reason: text("reason").notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    /** The actor's role when recording, for `Manual override by <Role>`. */
    actorRole: text("actor_role", { enum: HEALTH_OVERRIDE_ROLES }).notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("project_health_override_project_id_created_at_idx").on(table.projectId, table.createdAt),
    check("project_health_override_health_check", inList(table.health, PROJECT_HEALTH_VALUES)),
    check(
      "project_health_override_reason_check",
      lengthBetween(table.reason, 1, COORDINATION_REASON_MAX_LENGTH),
    ),
    check("project_health_override_actor_role_check", inList(table.actorRole, HEALTH_OVERRIDE_ROLES)),
    check(
      "project_health_override_expiry_check",
      sql`${column(table.expiresAt)} > ${column(table.createdAt)}`,
    ),
    utcIsoTimestampCheck("project_health_override_expires_at_check", table.expiresAt),
    utcIsoTimestampCheck("project_health_override_created_at_check", table.createdAt),
  ],
);

/**
 * Finish-to-start dependency between two tasks of one project (`B03-L2-06`).
 * Removal deletes the row (history stays in `dependency_removed` activity),
 * so every stored pair is active and unique.
 */
export const taskDependency = sqliteTable(
  "task_dependency",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    predecessorTaskId: text("predecessor_task_id")
      .notNull()
      .references(() => task.id),
    successorTaskId: text("successor_task_id")
      .notNull()
      .references(() => task.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("task_dependency_predecessor_successor_uq").on(
      table.predecessorTaskId,
      table.successorTaskId,
    ),
    index("task_dependency_successor_task_id_idx").on(table.successorTaskId),
    index("task_dependency_project_id_idx").on(table.projectId),
    check(
      "task_dependency_not_self_check",
      sql`${column(table.predecessorTaskId)} <> ${column(table.successorTaskId)}`,
    ),
    utcIsoTimestampCheck("task_dependency_created_at_check", table.createdAt),
  ],
);

/**
 * Cross-team handover (docs/spec/02 Handover row, `B03-L2-08`, DEC-022).
 * `custody_team_id` is the sending team until `Acknowledge`, then the
 * receiving team; the CHECK makes any other combination unwritable.
 */
export const handover = sqliteTable(
  "handover",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    title: text("title").notNull(),
    /** Search key written by the service (NFKC, trimmed, single spaces, lowercase). */
    titleNormalized: text("title_normalized").notNull(),
    sendingTeamId: text("sending_team_id")
      .notNull()
      .references(() => team.id),
    receivingTeamId: text("receiving_team_id")
      .notNull()
      .references(() => team.id),
    custodyTeamId: text("custody_team_id")
      .notNull()
      .references(() => team.id),
    deliverables: text("deliverables").notNull().default(""),
    acceptanceCriteria: text("acceptance_criteria").notNull().default(""),
    pendingItems: text("pending_items").notNull().default(""),
    status: text("status", { enum: HANDOVER_STATUSES }).notNull().default("draft"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    /** Latest offer; the 24 working-hour escalation clock starts here (`B03-L2-09`). */
    offeredAt: text("offered_at"),
    acknowledgedAt: text("acknowledged_at"),
    /** Stamped once by the escalation job; never before an offer. */
    escalatedAt: text("escalated_at"),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("handover_project_id_status_offered_at_idx").on(
      table.projectId,
      table.status,
      table.offeredAt,
    ),
    index("handover_last_mutation_id_idx").on(table.lastMutationId),
    check("handover_title_check", lengthBetween(table.title, 1, HANDOVER_TITLE_MAX_LENGTH)),
    check("handover_deliverables_check", lengthAtMost(table.deliverables, HANDOVER_TEXT_MAX_LENGTH)),
    check(
      "handover_acceptance_criteria_check",
      lengthAtMost(table.acceptanceCriteria, HANDOVER_TEXT_MAX_LENGTH),
    ),
    check("handover_pending_items_check", lengthAtMost(table.pendingItems, HANDOVER_TEXT_MAX_LENGTH)),
    check("handover_status_check", inList(table.status, HANDOVER_STATUSES)),
    check(
      "handover_teams_check",
      sql`${column(table.sendingTeamId)} <> ${column(table.receivingTeamId)}`,
    ),
    check(
      "handover_custody_check",
      sql`${column(table.custodyTeamId)} = CASE WHEN ${inList(table.status, HANDOVER_RECEIVER_CUSTODY_STATUSES)} THEN ${column(table.receivingTeamId)} ELSE ${column(table.sendingTeamId)} END`,
    ),
    check(
      "handover_offered_check",
      sql`CASE ${column(table.status)} WHEN 'draft' THEN ${column(table.offeredAt)} IS NULL WHEN 'canceled' THEN 1 ELSE ${column(table.offeredAt)} IS NOT NULL END`,
    ),
    check(
      "handover_acknowledged_check",
      sql`(${inList(table.status, HANDOVER_RECEIVER_CUSTODY_STATUSES)}) = (${column(table.acknowledgedAt)} IS NOT NULL)`,
    ),
    check(
      "handover_escalated_check",
      sql`${column(table.escalatedAt)} IS NULL OR ${column(table.offeredAt)} IS NOT NULL`,
    ),
    versionCheck("handover_version_check", table.version),
    utcIsoTimestampCheck("handover_offered_at_check", table.offeredAt),
    utcIsoTimestampCheck("handover_acknowledged_at_check", table.acknowledgedAt),
    utcIsoTimestampCheck("handover_escalated_at_check", table.escalatedAt),
    utcIsoTimestampCheck("handover_created_at_check", table.createdAt),
    utcIsoTimestampCheck("handover_updated_at_check", table.updatedAt),
  ],
);

/** Tasks a handover links (same project, checked by the service and guard). */
export const handoverTask = sqliteTable(
  "handover_task",
  {
    handoverId: text("handover_id")
      .notNull()
      .references(() => handover.id),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
  },
  (table) => [
    primaryKey({ columns: [table.handoverId, table.taskId] }),
    index("handover_task_task_id_idx").on(table.taskId),
  ],
);

/** Insert-only handover log; only the scheduled escalation has no actor. */
export const handoverEvent = sqliteTable(
  "handover_event",
  {
    id: text("id").primaryKey(),
    handoverId: text("handover_id")
      .notNull()
      .references(() => handover.id),
    kind: text("kind", { enum: HANDOVER_EVENT_KINDS }).notNull(),
    actorUserId: text("actor_user_id").references(() => user.id),
    reason: text("reason"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("handover_event_handover_id_created_at_idx").on(table.handoverId, table.createdAt),
    check("handover_event_kind_check", inList(table.kind, HANDOVER_EVENT_KINDS)),
    check(
      "handover_event_actor_check",
      sql`${column(table.actorUserId)} IS NOT NULL OR ${column(table.kind)} = 'escalated'`,
    ),
    check("handover_event_reason_check", optionalReason(table.reason)),
    check(
      "handover_event_changes_reason_check",
      sql`${column(table.kind)} <> 'changes_requested' OR ${column(table.reason)} IS NOT NULL`,
    ),
    utcIsoTimestampCheck("handover_event_created_at_check", table.createdAt),
  ],
);

/**
 * Assignment of one top-level comment to a project member (`B03-L2-10`).
 * Resolving never deletes the comment or changes its task.
 */
export const commentAssignment = sqliteTable(
  "comment_assignment",
  {
    id: text("id").primaryKey(),
    commentId: text("comment_id")
      .notNull()
      .references(() => comment.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    assigneeUserId: text("assignee_user_id")
      .notNull()
      .references(() => user.id),
    assignedByUserId: text("assigned_by_user_id")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: COMMENT_ASSIGNMENT_STATUSES }).notNull().default("open"),
    acknowledgedAt: text("acknowledged_at"),
    resolvedAt: text("resolved_at"),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id),
    /** Reason of the latest reopen (required by `Reopen`). */
    reopenReason: text("reopen_reason"),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("comment_assignment_comment_id_uq").on(table.commentId),
    index("comment_assignment_assignee_user_id_status_idx").on(table.assigneeUserId, table.status),
    index("comment_assignment_last_mutation_id_idx").on(table.lastMutationId),
    check("comment_assignment_status_check", inList(table.status, COMMENT_ASSIGNMENT_STATUSES)),
    check(
      "comment_assignment_acknowledged_check",
      sql`${column(table.status)} <> 'acknowledged' OR ${column(table.acknowledgedAt)} IS NOT NULL`,
    ),
    check(
      "comment_assignment_resolution_check",
      sql`(${column(table.status)} = 'resolved') = (${column(table.resolvedAt)} IS NOT NULL) AND ${setTogether(table.resolvedAt, table.resolvedByUserId)}`,
    ),
    check("comment_assignment_reopen_reason_check", optionalReason(table.reopenReason)),
    versionCheck("comment_assignment_version_check", table.version),
    utcIsoTimestampCheck("comment_assignment_acknowledged_at_check", table.acknowledgedAt),
    utcIsoTimestampCheck("comment_assignment_resolved_at_check", table.resolvedAt),
    utcIsoTimestampCheck("comment_assignment_created_at_check", table.createdAt),
    utcIsoTimestampCheck("comment_assignment_updated_at_check", table.updatedAt),
  ],
);

/** Kinds whose project is read from their source, never stored (`HM-R4`, `KP-R6`). */
const PROJECTLESS_NOTIFICATION_KINDS = [
  ...MESSAGE_NOTIFICATION_KINDS,
  ...WORKFLOW_NOTIFICATION_KINDS,
  ...REQUEST_NOTIFICATION_KINDS,
] as const;

/**
 * In-app inbox item, a guarded child of its source write (`B02-L1-01`). Ids
 * only: titles and snippets are joined from live rows at read time. TASK-076
 * (0006) rebuilt this leaf table: handover kinds carry `handover_id`, and only
 * `handover_escalated` (written by the scheduled job) may have no actor.
 * TASK-111 (0009) rebuilt it once more: a message kind has a room and a
 * message and no project (`HM-R4`). TASK-135 (0010) did so again: a workflow
 * run kind has a run, for a step also that step, a request kind a request, for
 * a scope change also that one, and both no project and no other source
 * (`KP-R6`). Every other kind has a project, so an inner join on `project`
 * hides message, run and request rows.
 */
export const notification = sqliteTable(
  "notification",
  {
    id: text("id").primaryKey(),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    actionRequired: integer("action_required", { mode: "boolean" }).notNull(),
    projectId: text("project_id").references(() => project.id),
    taskId: text("task_id").references(() => task.id),
    blockerId: text("blocker_id").references(() => blocker.id),
    commentId: text("comment_id").references(() => comment.id),
    projectUpdateId: text("project_update_id").references(() => projectUpdate.id),
    handoverId: text("handover_id").references(() => handover.id),
    conversationId: text("conversation_id"),
    messageId: text("message_id"),
    workflowRunId: text("workflow_run_id").references(() => workflowRun.id),
    workflowRunStepId: text("workflow_run_step_id"),
    intakeItemId: text("intake_item_id").references(() => intakeItem.id),
    scopeChangeId: text("scope_change_id"),
    actorUserId: text("actor_user_id").references(() => user.id),
    /** Version of the source row the event produced; derives `resolved` at read time. */
    sourceVersion: integer("source_version"),
    /** `<kind>:<source id>:<source version or comment id>`; one row per recipient. */
    dedupKey: text("dedup_key").notNull(),
    readAt: text("read_at"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    /** One key, so an alert cannot name a message of another room than its own. */
    foreignKey({
      name: "notification_conversation_id_message_id_fk",
      columns: [table.conversationId, table.messageId],
      foreignColumns: [message.conversationId, message.id],
    }),
    /** A step of the named run only, and a scope change of the named request only. */
    foreignKey({
      name: "notification_workflow_run_id_workflow_run_step_id_fk",
      columns: [table.workflowRunId, table.workflowRunStepId],
      foreignColumns: [workflowRunStep.runId, workflowRunStep.id],
    }),
    foreignKey({
      name: "notification_intake_item_id_scope_change_id_fk",
      columns: [table.intakeItemId, table.scopeChangeId],
      foreignColumns: [scopeChange.intakeItemId, scopeChange.id],
    }),
    uniqueIndex("notification_recipient_user_id_dedup_key_uq").on(
      table.recipientUserId,
      table.dedupKey,
    ),
    index("notification_recipient_user_id_read_at_created_at_idx").on(
      table.recipientUserId,
      table.readAt,
      table.createdAt,
    ),
    /** Inbox list order (`created_at` desc, `id` desc) per recipient. */
    index("notification_recipient_user_id_created_at_id_idx").on(
      table.recipientUserId,
      table.createdAt,
      table.id,
    ),
    check("notification_kind_check", inList(table.kind, NOTIFICATION_KINDS)),
    check(
      "notification_action_required_check",
      sql`${column(table.actionRequired)} = (${inList(table.kind, ACTION_REQUIRED_NOTIFICATION_KINDS)})`,
    ),
    check(
      "notification_actor_check",
      sql`${column(table.actorUserId)} IS NOT NULL OR ${column(table.kind)} = '${sql.raw(ACTORLESS_NOTIFICATION_KIND)}'`,
    ),
    check(
      "notification_not_actor_check",
      sql`${column(table.actorUserId)} IS NULL OR ${column(table.recipientUserId)} <> ${column(table.actorUserId)}`,
    ),
    check(
      "notification_handover_check",
      sql`(${inList(table.kind, HANDOVER_NOTIFICATION_KINDS)}) = (${column(table.handoverId)} IS NOT NULL)`,
    ),
    check(
      "notification_message_check",
      sql`(${inList(table.kind, MESSAGE_NOTIFICATION_KINDS)}) = (${column(table.messageId)} IS NOT NULL) AND (${column(table.conversationId)} IS NULL) = (${column(table.messageId)} IS NULL) AND (${column(table.projectId)} IS NULL) = (${inList(table.kind, PROJECTLESS_NOTIFICATION_KINDS)})`,
    ),
    check(
      "notification_workflow_check",
      sql`(${inList(table.kind, WORKFLOW_NOTIFICATION_KINDS)}) = (${column(table.workflowRunId)} IS NOT NULL) AND (${inList(table.kind, WORKFLOW_STEP_NOTIFICATION_KINDS)}) = (${column(table.workflowRunStepId)} IS NOT NULL)`,
    ),
    check(
      "notification_request_check",
      sql`(${inList(table.kind, REQUEST_NOTIFICATION_KINDS)}) = (${column(table.intakeItemId)} IS NOT NULL) AND (${inList(table.kind, SCOPE_CHANGE_NOTIFICATION_KINDS)}) = (${column(table.scopeChangeId)} IS NOT NULL)`,
    ),
    // Handover and message sources are bound to their own kinds above.
    check(
      "notification_process_source_check",
      sql`(${column(table.workflowRunId)} IS NULL AND ${column(table.intakeItemId)} IS NULL) OR (${column(table.taskId)} IS NULL AND ${column(table.blockerId)} IS NULL AND ${column(table.commentId)} IS NULL AND ${column(table.projectUpdateId)} IS NULL)`,
    ),
    check(
      "notification_source_version_check",
      sql`${column(table.sourceVersion)} IS NULL OR ${column(table.sourceVersion)} >= 1`,
    ),
    check("notification_dedup_key_check", sql`length(${column(table.dedupKey)}) >= 1`),
    utcIsoTimestampCheck("notification_read_at_check", table.readAt),
    utcIsoTimestampCheck("notification_created_at_check", table.createdAt),
  ],
);

/** One run of a bounded scheduled job (`B03-L1-04`), scheduled or `owner`-triggered. */
export const jobRun = sqliteTable(
  "job_run",
  {
    id: text("id").primaryKey(),
    jobName: text("job_name", { enum: JOB_NAMES }).notNull(),
    trigger: text("trigger", { enum: JOB_RUN_TRIGGERS }).notNull(),
    /** The `owner` of a manual run; NULL for a scheduled run. */
    triggeredByUserId: text("triggered_by_user_id").references(() => user.id),
    status: text("status", { enum: JOB_RUN_STATUSES }).notNull().default("running"),
    processedCount: integer("processed_count").notNull().default(0),
    errorMessage: text("error_message"),
    startedAt: text("started_at").notNull().default(utcNowIsoSql),
    finishedAt: text("finished_at"),
  },
  (table) => [
    index("job_run_job_name_started_at_idx").on(table.jobName, table.startedAt),
    check("job_run_job_name_check", inList(table.jobName, JOB_NAMES)),
    check("job_run_trigger_check", inList(table.trigger, JOB_RUN_TRIGGERS)),
    check(
      "job_run_triggered_by_check",
      sql`(${column(table.trigger)} = 'manual') = (${column(table.triggeredByUserId)} IS NOT NULL)`,
    ),
    check("job_run_status_check", inList(table.status, JOB_RUN_STATUSES)),
    check("job_run_processed_count_check", sql`${column(table.processedCount)} >= 0`),
    check(
      "job_run_error_message_check",
      sql`${column(table.errorMessage)} IS NULL OR (${column(table.status)} = 'failed' AND ${lengthBetween(table.errorMessage, 1, JOB_RUN_ERROR_MAX_LENGTH)})`,
    ),
    check(
      "job_run_finished_check",
      sql`(${column(table.status)} = 'running') = (${column(table.finishedAt)} IS NULL) AND (${column(table.finishedAt)} IS NULL OR ${column(table.finishedAt)} >= ${column(table.startedAt)})`,
    ),
    utcIsoTimestampCheck("job_run_started_at_check", table.startedAt),
    utcIsoTimestampCheck("job_run_finished_at_check", table.finishedAt),
  ],
);

/**
 * Idempotency receipt of one outbox event per consumer (`B03-L1-04`): a
 * repeated dispatch run finds the receipt and adds nothing.
 */
export const outboxDispatchReceipt = sqliteTable(
  "outbox_dispatch_receipt",
  {
    id: text("id").primaryKey(),
    outboxEventId: text("outbox_event_id")
      .notNull()
      .references((): AnySQLiteColumn => outboxEvent.id),
    consumerName: text("consumer_name", { enum: OUTBOX_CONSUMER_NAMES }).notNull(),
    outcome: text("outcome", { enum: OUTBOX_DISPATCH_OUTCOMES }).notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("outbox_dispatch_receipt_outbox_event_id_consumer_name_uq").on(
      table.outboxEventId,
      table.consumerName,
    ),
    check("outbox_dispatch_receipt_consumer_name_check", inList(table.consumerName, OUTBOX_CONSUMER_NAMES)),
    check("outbox_dispatch_receipt_outcome_check", inList(table.outcome, OUTBOX_DISPATCH_OUTCOMES)),
    utcIsoTimestampCheck("outbox_dispatch_receipt_created_at_check", table.createdAt),
  ],
);
