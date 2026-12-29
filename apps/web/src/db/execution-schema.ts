import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import type { TaskStatus } from "@dotteam/shared";
import { MESSAGE_NOTIFICATION_KINDS } from "@dotteam/shared/contracts/conversations";
import { user } from "./auth-schema";
import { project } from "./domain-schema";
import { fileRevision } from "./files-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-054 domain schema v2 for daily execution (migration 0005; docs/spec/06
// §Logical data model, DEC-013, DEC-022, Batch 02 rules in docs/spec/09).
// One private workspace, so there is no `org_id`. Every guarded root (`task`,
// `task_checklist_item`, `task_evidence`, `blocker`, `comment`,
// `project_update`, `daily_checkin`) carries `version` >= 1 and an indexed
// `last_mutation_id`, because the guarded create writes both; the append-only
// `comment` carries them too. Every other table here is an insert-only or
// recipient-updated child written in the same guarded batch as its root.
// TASK-076 (0006) adds the dependency activity kinds, the handover and
// assigned-comment notification kinds and `project_update.summary_normalized`;
// the `notification` table itself moved to ./coordination-schema with its
// `handover_id` reference. TASK-111 (0009) adds the message kinds,
// TASK-135 (0010) the workflow run and request kinds.
// Text lengths are SQLite `length()` characters; the guard's column specs
// bound the same fields in UTF-16 code units, which is never looser.

export const TASK_STATUSES = [
  "backlog",
  "ready",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const satisfies readonly TaskStatus[];

/** P0 Urgent, P1 High, P2 Normal (default), P3 Low (docs/spec/09 Batch 02 rules, fixed until Batch 06). */
export const TASK_PRIORITIES = [0, 1, 2, 3] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_DEFAULT_PRIORITY = 2 satisfies TaskPriority;

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 10_000;
export const TASK_CHECKLIST_LABEL_MAX_LENGTH = 200;
export const TASK_EVIDENCE_URL_MAX_LENGTH = 2048;
export const TASK_EVIDENCE_LABEL_MAX_LENGTH = 200;
/** Reason on a task activity entry and on a blocker resolution. */
export const EXECUTION_REASON_MAX_LENGTH = 1000;
export const BLOCKER_IMPACT_MAX_LENGTH = 1000;
export const BLOCKER_NEXT_ACTION_MAX_LENGTH = 500;
export const COMMENT_BODY_MAX_LENGTH = 5000;
export const PROJECT_UPDATE_TEXT_MAX_LENGTH = 4000;
export const DAILY_CHECKIN_NOTE_MAX_LENGTH = 1000;

export const TASK_EVIDENCE_KINDS = ["file_revision", "external_url"] as const;
export type TaskEvidenceKind = (typeof TASK_EVIDENCE_KINDS)[number];

export const TASK_ACTIVITY_KINDS = [
  "created",
  "updated",
  "assigned",
  "status_changed",
  "checklist_changed",
  "evidence_added",
  "evidence_withdrawn",
  "blocker_raised",
  "blocker_updated",
  "blocker_resolved",
  // TASK-076 (0006): finish-to-start dependencies and reopen invalidation (`B03-L2-06`).
  "dependency_added",
  "dependency_removed",
  "dependency_override",
  "dependency_invalidated",
] as const;
export type TaskActivityKind = (typeof TASK_ACTIVITY_KINDS)[number];

export const BLOCKER_STATUSES = ["open", "mitigating", "resolved"] as const;
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number];

export const PROJECT_UPDATE_STATUSES = ["draft", "posted"] as const;
export type ProjectUpdateStatus = (typeof PROJECT_UPDATE_STATUSES)[number];

/** Kinds about one step of a workflow run: exactly these carry a run and its step (`KP-R6`, TASK-135). */
export const WORKFLOW_STEP_NOTIFICATION_KINDS = [
  "workflow_step_assigned",
  "workflow_step_review_requested",
  "workflow_step_returned",
] as const;
/** Every workflow run kind: exactly these carry a `workflow_run_id`. */
export const WORKFLOW_NOTIFICATION_KINDS = [...WORKFLOW_STEP_NOTIFICATION_KINDS, "workflow_run_failed"] as const;
/** Kinds about a scope change: exactly these carry a request and its scope change. */
export const SCOPE_CHANGE_NOTIFICATION_KINDS = ["scope_change_decision_requested", "scope_change_decided"] as const;
/** Every request kind: exactly these carry an `intake_item_id`. */
export const REQUEST_NOTIFICATION_KINDS = [
  "request_triage_requested",
  "request_decided",
  ...SCOPE_CHANGE_NOTIFICATION_KINDS,
] as const;

/**
 * Inbox "Action needed" kinds (`B02-L2-17`; handover and assigned-comment
 * kinds from TASK-076, `B03-L2-08`–`10`; workflow run and request kinds from
 * TASK-135, `KP-R6`); `action_required` is 1 exactly for these.
 */
export const ACTION_REQUIRED_NOTIFICATION_KINDS = [
  "task_assigned",
  "review_requested",
  "changes_requested",
  "blocker_assigned",
  "handover_offered",
  "handover_changes_requested",
  "handover_escalated",
  "comment_assigned",
  // No writer uses the workflow run and request kinds before TASK-136.
  ...WORKFLOW_NOTIFICATION_KINDS,
  "request_triage_requested",
  "scope_change_decision_requested",
] as const;
/** Inbox "Updates" kinds (`B02-L2-17`; `handover_acknowledged` from TASK-076, message kinds from TASK-111, request kinds from TASK-135). */
export const INFORMATIONAL_NOTIFICATION_KINDS = [
  "mentioned",
  "task_accepted",
  "task_reopened",
  "handover_acknowledged",
  // Exactly these carry a room and a message and no project (`HM-R4`); no writer uses them before TASK-113.
  ...MESSAGE_NOTIFICATION_KINDS,
  "request_decided",
  "scope_change_decided",
] as const;
/** Handover kinds: exactly these carry a `handover_id`. */
export const HANDOVER_NOTIFICATION_KINDS = [
  "handover_offered",
  "handover_changes_requested",
  "handover_escalated",
  "handover_acknowledged",
] as const;
/** The only kind without an actor: the scheduled 24 working-hour escalation (`B03-L2-09`). */
export const ACTORLESS_NOTIFICATION_KIND = "handover_escalated";
export const NOTIFICATION_KINDS = [
  ...ACTION_REQUIRED_NOTIFICATION_KINDS,
  ...INFORMATIONAL_NOTIFICATION_KINDS,
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

function column(value: SQLiteColumn): SQL {
  return sql`${sql.identifier(value.name)}`;
}

function inList(value: SQLiteColumn, values: readonly (string | number)[]): SQL {
  const items = values.map((item) => (typeof item === "number" ? String(item) : `'${item}'`));
  return sql`${column(value)} IN (${sql.raw(items.join(", "))})`;
}

function isZeroOrOne(value: SQLiteColumn): SQL {
  return sql`${column(value)} IN (0, 1)`;
}

/** NOT NULL text of 1..max characters. */
function lengthBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`length(${column(value)}) BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`;
}

/** Text of at most max characters, or NULL. */
function lengthAtMost(value: SQLiteColumn, max: number): SQL {
  return sql`${column(value)} IS NULL OR length(${column(value)}) <= ${sql.raw(String(max))}`;
}

/** Both columns are NULL or both are set (an actor and the time it acted). */
function setTogether(first: SQLiteColumn, second: SQLiteColumn): SQL {
  return sql`(${column(first)} IS NULL) = (${column(second)} IS NULL)`;
}

/**
 * Date-only calendar value (`YYYY-MM-DD`, Asia/Jakarta per DEC-013). `date()`
 * normalizes overflowing days (`2026-02-30` becomes `2026-03-02`) and returns
 * NULL for non-dates, so only a canonical calendar date or NULL round-trips.
 */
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

export const task = sqliteTable(
  "task",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    title: text("title").notNull(),
    /** Search key written by the service (NFKC, trimmed, single spaces, lowercase). */
    titleNormalized: text("title_normalized").notNull(),
    description: text("description").notNull().default(""),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("backlog"),
    priority: integer("priority").notNull().default(TASK_DEFAULT_PRIORITY),
    /** Accountable assignee; NULL while the task waits in `backlog` triage. */
    assigneeUserId: text("assignee_user_id").references(() => user.id),
    /** Designated reviewer; never the assignee (`B02-L2-03`). */
    reviewerUserId: text("reviewer_user_id").references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    startDate: text("start_date"),
    dueDate: text("due_date"),
    statusChangedAt: text("status_changed_at").notNull().default(utcNowIsoSql),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("task_project_id_status_idx").on(table.projectId, table.status),
    index("task_assignee_user_id_status_idx").on(table.assigneeUserId, table.status),
    index("task_reviewer_user_id_status_idx").on(table.reviewerUserId, table.status),
    index("task_due_date_idx").on(table.dueDate),
    index("task_updated_at_idx").on(table.updatedAt),
    index("task_last_mutation_id_idx").on(table.lastMutationId),
    check("task_title_check", lengthBetween(table.title, 1, TASK_TITLE_MAX_LENGTH)),
    check("task_description_check", lengthAtMost(table.description, TASK_DESCRIPTION_MAX_LENGTH)),
    check("task_status_check", inList(table.status, TASK_STATUSES)),
    check("task_priority_check", inList(table.priority, TASK_PRIORITIES)),
    check(
      "task_reviewer_not_assignee_check",
      sql`${column(table.reviewerUserId)} IS NULL OR ${column(table.reviewerUserId)} IS NOT ${column(table.assigneeUserId)}`,
    ),
    calendarDateCheck("task_start_date_check", table.startDate),
    calendarDateCheck("task_due_date_check", table.dueDate),
    dateOrderCheck("task_date_order_check", table.startDate, table.dueDate),
    versionCheck("task_version_check", table.version),
    utcIsoTimestampCheck("task_status_changed_at_check", table.statusChangedAt),
    utcIsoTimestampCheck("task_created_at_check", table.createdAt),
    utcIsoTimestampCheck("task_updated_at_check", table.updatedAt),
  ],
);

/** Acceptance criteria are the `required` items (`B02-L2-07`). */
export const taskChecklistItem = sqliteTable(
  "task_checklist_item",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    label: text("label").notNull(),
    required: integer("required", { mode: "boolean" }).notNull().default(false),
    position: integer("position").notNull(),
    completedAt: text("completed_at"),
    completedByUserId: text("completed_by_user_id").references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("task_checklist_item_task_id_position_idx").on(table.taskId, table.position),
    index("task_checklist_item_last_mutation_id_idx").on(table.lastMutationId),
    check(
      "task_checklist_item_label_check",
      lengthBetween(table.label, 1, TASK_CHECKLIST_LABEL_MAX_LENGTH),
    ),
    check("task_checklist_item_required_check", isZeroOrOne(table.required)),
    check("task_checklist_item_position_check", sql`${column(table.position)} >= 0`),
    check(
      "task_checklist_item_completion_check",
      setTogether(table.completedAt, table.completedByUserId),
    ),
    versionCheck("task_checklist_item_version_check", table.version),
    utcIsoTimestampCheck("task_checklist_item_completed_at_check", table.completedAt),
    utcIsoTimestampCheck("task_checklist_item_created_at_check", table.createdAt),
    utcIsoTimestampCheck("task_checklist_item_updated_at_check", table.updatedAt),
  ],
);

/** Append-only evidence; a withdrawal sets the withdrawal pair and keeps the row (`B02-L2-08`). */
export const taskEvidence = sqliteTable(
  "task_evidence",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    kind: text("kind", { enum: TASK_EVIDENCE_KINDS }).notNull(),
    /** Pinned revision for `file_revision`; a file replacement never changes it. */
    fileRevisionId: text("file_revision_id").references(() => fileRevision.id),
    /** http(s) URL for `external_url`, validated by the service. */
    url: text("url"),
    label: text("label").notNull().default(""),
    addedByUserId: text("added_by_user_id")
      .notNull()
      .references(() => user.id),
    withdrawnAt: text("withdrawn_at"),
    withdrawnByUserId: text("withdrawn_by_user_id").references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("task_evidence_task_id_idx").on(table.taskId),
    index("task_evidence_file_revision_id_idx").on(table.fileRevisionId),
    index("task_evidence_last_mutation_id_idx").on(table.lastMutationId),
    check("task_evidence_kind_check", inList(table.kind, TASK_EVIDENCE_KINDS)),
    check(
      "task_evidence_kind_fields_check",
      sql`(${column(table.kind)} = 'file_revision' AND ${column(table.fileRevisionId)} IS NOT NULL AND ${column(table.url)} IS NULL) OR (${column(table.kind)} = 'external_url' AND ${column(table.url)} IS NOT NULL AND ${column(table.fileRevisionId)} IS NULL)`,
    ),
    check(
      "task_evidence_url_check",
      sql`${column(table.url)} IS NULL OR ${lengthBetween(table.url, 1, TASK_EVIDENCE_URL_MAX_LENGTH)}`,
    ),
    check("task_evidence_label_check", lengthAtMost(table.label, TASK_EVIDENCE_LABEL_MAX_LENGTH)),
    check(
      "task_evidence_withdrawal_check",
      setTogether(table.withdrawnAt, table.withdrawnByUserId),
    ),
    versionCheck("task_evidence_version_check", table.version),
    utcIsoTimestampCheck("task_evidence_withdrawn_at_check", table.withdrawnAt),
    utcIsoTimestampCheck("task_evidence_created_at_check", table.createdAt),
    utcIsoTimestampCheck("task_evidence_updated_at_check", table.updatedAt),
  ],
);

/** Insert-only task history; check-in auto lists and update suggestions read it. */
export const taskActivity = sqliteTable(
  "task_activity",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: TASK_ACTIVITY_KINDS }).notNull(),
    fromStatus: text("from_status", { enum: TASK_STATUSES }),
    toStatus: text("to_status", { enum: TASK_STATUSES }),
    reason: text("reason"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("task_activity_task_id_created_at_idx").on(table.taskId, table.createdAt),
    index("task_activity_project_id_created_at_idx").on(table.projectId, table.createdAt),
    index("task_activity_actor_user_id_created_at_idx").on(table.actorUserId, table.createdAt),
    check("task_activity_kind_check", inList(table.kind, TASK_ACTIVITY_KINDS)),
    check(
      "task_activity_from_status_check",
      sql`${column(table.fromStatus)} IS NULL OR ${inList(table.fromStatus, TASK_STATUSES)}`,
    ),
    check(
      "task_activity_to_status_check",
      sql`${column(table.toStatus)} IS NULL OR ${inList(table.toStatus, TASK_STATUSES)}`,
    ),
    check("task_activity_reason_check", lengthAtMost(table.reason, EXECUTION_REASON_MAX_LENGTH)),
    utcIsoTimestampCheck("task_activity_created_at_check", table.createdAt),
  ],
);

export const blocker = sqliteTable(
  "blocker",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    raisedByUserId: text("raised_by_user_id")
      .notNull()
      .references(() => user.id),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    impact: text("impact").notNull(),
    nextAction: text("next_action").notNull(),
    /** Target follow-up, a WIB calendar date (docs/spec/02 Blocker row, DEC-013). */
    followUpDate: text("follow_up_date").notNull(),
    /** A required blocker prevents `Done` and drives health (DEC-022). */
    required: integer("required", { mode: "boolean" }).notNull().default(false),
    /** A critical blocker is always required. */
    critical: integer("critical", { mode: "boolean" }).notNull().default(false),
    status: text("status", { enum: BLOCKER_STATUSES }).notNull().default("open"),
    resolutionReason: text("resolution_reason"),
    resolvedByUserId: text("resolved_by_user_id").references(() => user.id),
    resolvedAt: text("resolved_at"),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("blocker_task_id_status_idx").on(table.taskId, table.status),
    index("blocker_project_id_status_idx").on(table.projectId, table.status),
    index("blocker_owner_user_id_status_idx").on(table.ownerUserId, table.status),
    index("blocker_last_mutation_id_idx").on(table.lastMutationId),
    check("blocker_impact_check", lengthBetween(table.impact, 1, BLOCKER_IMPACT_MAX_LENGTH)),
    check(
      "blocker_next_action_check",
      lengthBetween(table.nextAction, 1, BLOCKER_NEXT_ACTION_MAX_LENGTH),
    ),
    calendarDateCheck("blocker_follow_up_date_check", table.followUpDate),
    check("blocker_required_check", isZeroOrOne(table.required)),
    check("blocker_critical_check", isZeroOrOne(table.critical)),
    check(
      "blocker_critical_required_check",
      sql`${column(table.critical)} = 0 OR ${column(table.required)} = 1`,
    ),
    check("blocker_status_check", inList(table.status, BLOCKER_STATUSES)),
    check(
      "blocker_resolution_check",
      sql`(${column(table.status)} = 'resolved') = (${column(table.resolutionReason)} IS NOT NULL) AND (${column(table.status)} = 'resolved') = (${column(table.resolvedByUserId)} IS NOT NULL) AND (${column(table.status)} = 'resolved') = (${column(table.resolvedAt)} IS NOT NULL)`,
    ),
    check(
      "blocker_resolution_reason_check",
      sql`${column(table.resolutionReason)} IS NULL OR ${lengthBetween(table.resolutionReason, 1, EXECUTION_REASON_MAX_LENGTH)}`,
    ),
    versionCheck("blocker_version_check", table.version),
    utcIsoTimestampCheck("blocker_resolved_at_check", table.resolvedAt),
    utcIsoTimestampCheck("blocker_created_at_check", table.createdAt),
    utcIsoTimestampCheck("blocker_updated_at_check", table.updatedAt),
  ],
);

/** Narrative project update (`B02-L2-15`); drafts are private to their author. */
export const projectUpdate = sqliteTable(
  "project_update",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: PROJECT_UPDATE_STATUSES }).notNull().default("draft"),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    summary: text("summary").notNull(),
    activeWork: text("active_work").notNull().default(""),
    nextSteps: text("next_steps").notNull().default(""),
    postedAt: text("posted_at"),
    amendedAt: text("amended_at"),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
    /**
     * Search key of `summary` (TASK-076, `B03-L1-05`), never indexed: search
     * matches `instr()` inside the `project_id`-led scope index. 0006 adds it
     * with `ALTER TABLE ... ADD COLUMN` and backfills `lower(trim(summary))`.
     */
    // lazy: SQLite lower() folds ASCII only and applies no NFKC, so a backfilled
    // non-ASCII summary matches `normalizeName()` queries after its next edit.
    summaryNormalized: text("summary_normalized").notNull().default(""),
  },
  (table) => [
    index("project_update_project_id_status_posted_at_idx").on(
      table.projectId,
      table.status,
      table.postedAt,
    ),
    index("project_update_author_user_id_status_idx").on(table.authorUserId, table.status),
    index("project_update_last_mutation_id_idx").on(table.lastMutationId),
    check("project_update_status_check", inList(table.status, PROJECT_UPDATE_STATUSES)),
    calendarDateCheck("project_update_period_start_check", table.periodStart),
    calendarDateCheck("project_update_period_end_check", table.periodEnd),
    dateOrderCheck("project_update_period_order_check", table.periodStart, table.periodEnd),
    check(
      "project_update_summary_check",
      lengthBetween(table.summary, 1, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    check(
      "project_update_active_work_check",
      lengthAtMost(table.activeWork, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    check(
      "project_update_next_steps_check",
      lengthAtMost(table.nextSteps, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    check(
      "project_update_posted_check",
      sql`(${column(table.status)} = 'posted') = (${column(table.postedAt)} IS NOT NULL)`,
    ),
    check(
      "project_update_amended_check",
      sql`${column(table.amendedAt)} IS NULL OR ${column(table.postedAt)} IS NOT NULL`,
    ),
    versionCheck("project_update_version_check", table.version),
    utcIsoTimestampCheck("project_update_posted_at_check", table.postedAt),
    utcIsoTimestampCheck("project_update_amended_at_check", table.amendedAt),
    utcIsoTimestampCheck("project_update_created_at_check", table.createdAt),
    utcIsoTimestampCheck("project_update_updated_at_check", table.updatedAt),
  ],
);

/** Readable copy of a posted update, appended on each post and amendment. */
export const projectUpdateRevision = sqliteTable(
  "project_update_revision",
  {
    id: text("id").primaryKey(),
    projectUpdateId: text("project_update_id")
      .notNull()
      .references(() => projectUpdate.id),
    revisionNumber: integer("revision_number").notNull(),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    summary: text("summary").notNull(),
    activeWork: text("active_work").notNull().default(""),
    nextSteps: text("next_steps").notNull().default(""),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("project_update_revision_update_number_uq").on(
      table.projectUpdateId,
      table.revisionNumber,
    ),
    check(
      "project_update_revision_revision_number_check",
      sql`${column(table.revisionNumber)} >= 1`,
    ),
    calendarDateCheck("project_update_revision_period_start_check", table.periodStart),
    calendarDateCheck("project_update_revision_period_end_check", table.periodEnd),
    dateOrderCheck(
      "project_update_revision_period_order_check",
      table.periodStart,
      table.periodEnd,
    ),
    check(
      "project_update_revision_summary_check",
      lengthBetween(table.summary, 1, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    check(
      "project_update_revision_active_work_check",
      lengthAtMost(table.activeWork, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    check(
      "project_update_revision_next_steps_check",
      lengthAtMost(table.nextSteps, PROJECT_UPDATE_TEXT_MAX_LENGTH),
    ),
    utcIsoTimestampCheck("project_update_revision_created_at_check", table.createdAt),
  ],
);

/** Completed tasks an update references from records, never retyped. */
export const projectUpdateTask = sqliteTable(
  "project_update_task",
  {
    projectUpdateId: text("project_update_id")
      .notNull()
      .references(() => projectUpdate.id),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
  },
  (table) => [
    primaryKey({ columns: [table.projectUpdateId, table.taskId] }),
    index("project_update_task_task_id_idx").on(table.taskId),
  ],
);

/** Append-only plain-text comment on a task or a project update (`B02-L2-12`). */
export const comment = sqliteTable(
  "comment",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    taskId: text("task_id").references(() => task.id),
    projectUpdateId: text("project_update_id").references(() => projectUpdate.id),
    /**
     * One reply level; the `comment_reply_target` guard kind checks in SQL that
     * the target is top-level on the same parent (TASK-062).
     */
    replyToCommentId: text("reply_to_comment_id").references((): AnySQLiteColumn => comment.id),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    body: text("body").notNull(),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("comment_task_id_created_at_idx").on(table.taskId, table.createdAt),
    index("comment_project_update_id_created_at_idx").on(table.projectUpdateId, table.createdAt),
    index("comment_reply_to_comment_id_idx").on(table.replyToCommentId),
    index("comment_last_mutation_id_idx").on(table.lastMutationId),
    check(
      "comment_parent_check",
      sql`(${column(table.taskId)} IS NULL) <> (${column(table.projectUpdateId)} IS NULL)`,
    ),
    check(
      "comment_reply_not_self_check",
      sql`${column(table.replyToCommentId)} IS NULL OR ${column(table.replyToCommentId)} <> ${column(table.id)}`,
    ),
    check("comment_body_check", lengthBetween(table.body, 1, COMMENT_BODY_MAX_LENGTH)),
    versionCheck("comment_version_check", table.version),
    utcIsoTimestampCheck("comment_created_at_check", table.createdAt),
    utcIsoTimestampCheck("comment_updated_at_check", table.updatedAt),
  ],
);

export const commentMention = sqliteTable(
  "comment_mention",
  {
    commentId: text("comment_id")
      .notNull()
      .references(() => comment.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
  },
  (table) => [
    primaryKey({ columns: [table.commentId, table.userId] }),
    index("comment_mention_user_id_idx").on(table.userId),
  ],
);

/** One check-in per user per Asia/Jakarta date, from the server clock (`B02-L2-16`, `B02-L1-07`). */
export const dailyCheckin = sqliteTable(
  "daily_checkin",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    wibDate: text("wib_date").notNull(),
    note: text("note").notNull().default(""),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("daily_checkin_user_id_wib_date_uq").on(table.userId, table.wibDate),
    index("daily_checkin_last_mutation_id_idx").on(table.lastMutationId),
    calendarDateCheck("daily_checkin_wib_date_check", table.wibDate),
    check("daily_checkin_note_check", lengthAtMost(table.note, DAILY_CHECKIN_NOTE_MAX_LENGTH)),
    versionCheck("daily_checkin_version_check", table.version),
    utcIsoTimestampCheck("daily_checkin_created_at_check", table.createdAt),
    utcIsoTimestampCheck("daily_checkin_updated_at_check", table.updatedAt),
  ],
);

/** Task references of a check-in with the status the task reached that day. */
export const dailyCheckinTask = sqliteTable(
  "daily_checkin_task",
  {
    dailyCheckinId: text("daily_checkin_id")
      .notNull()
      .references(() => dailyCheckin.id),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    toStatus: text("to_status", { enum: TASK_STATUSES }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.dailyCheckinId, table.taskId] }),
    index("daily_checkin_task_task_id_idx").on(table.taskId),
    check("daily_checkin_task_to_status_check", inList(table.toStatus, TASK_STATUSES)),
  ],
);
