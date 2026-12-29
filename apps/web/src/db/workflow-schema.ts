import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { RESOURCE_SCOPE_TYPES } from "@dotteam/shared/contracts/resource-scope";
import { TASK_EVIDENCE_URL_MAX_LENGTH } from "@dotteam/shared/contracts/tasks";
import {
  WORKFLOW_RUN_CURRENT_STEP_STATUSES,
  WORKFLOW_RUN_EVENT_KINDS,
  WORKFLOW_RUN_EVIDENCE_KINDS,
  WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH,
  WORKFLOW_RUN_NAME_MAX_LENGTH,
  WORKFLOW_RUN_REASON_EVENT_KINDS,
  WORKFLOW_RUN_REASON_MAX_LENGTH,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STEP_STATUSES,
} from "@dotteam/shared/contracts/workflow-runs";
import {
  WORKFLOW_APPROVER_ROLES,
  WORKFLOW_CHANGE_NOTE_MAX_LENGTH,
  WORKFLOW_CHECKLIST_ITEMS_MAX,
  WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH,
  WORKFLOW_DESCRIPTION_MAX_LENGTH,
  WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH,
  WORKFLOW_DUE_IN_DAYS_MAX,
  WORKFLOW_EVIDENCE_RULES,
  WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH,
  WORKFLOW_INSTRUCTIONS_MAX_LENGTH,
  WORKFLOW_KEY_MAX_LENGTH,
  WORKFLOW_NAME_MAX_LENGTH,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STEP_TITLE_MAX_LENGTH,
  WORKFLOW_STEPS_MAX,
} from "@dotteam/shared/contracts/workflows";
import { user } from "./auth-schema";
import { fileRevision } from "./files-schema";
import { document } from "./knowledge-schema";
import {
  calendarDateCheck,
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
  scopeChecks,
  scopeColumns,
  setExactlyWhen,
  setTogether,
  stateVersionCheck,
  stateVersionColumn,
} from "./process-columns";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-135 workflow templates and runs (migration 0010; FR-08, AC-10, DEC-023,
// DEC-028, DEC-040 to DEC-042, Register A of the Batch 06 queue). Guarded
// roots: `workflow`, `workflow_run`, `workflow_run_step` and
// `workflow_step_evidence`, with `version` >= 1 and an indexed
// `last_mutation_id`. A version and its steps never change, so a run that
// pinned them keeps its text. The run row is the lock of its steps, proof and
// ticks (`B06-L1-10`). Every reference that must stay inside one template or
// one run is a composite key.

export const WORKFLOW_STEP_EVIDENCE_STATUSES = ["active", "withdrawn"] as const;

/** Guarded root: a template of a team or the organization, with its editable draft. */
export const workflow = sqliteTable(
  "workflow",
  {
    id: text("id").primaryKey(),
    /** `project_id` is always NULL; it keeps the scope columns the same for every record with a scope. */
    ...scopeColumns([...WORKFLOW_SCOPE_TYPES]),
    /** Name of the draft, which only scope leaders see. */
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    description: text("description").notNull().default(""),
    draftStepsJson: text("draft_steps_json").notNull().default("[]"),
    draftRevision: integer("draft_revision").notNull().default(1),
    /** The draft that became `latest_version`; NULL before the first publish. */
    publishedDraftRevision: integer("published_draft_revision"),
    latestVersion: integer("latest_version").notNull().default(0),
    archivedAt: text("archived_at"),
    archivedByUserId: text("archived_by_user_id").references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    index("workflow_team_id_archived_at_name_normalized_idx").on(table.teamId, table.archivedAt, table.nameNormalized),
    index("workflow_scope_type_archived_at_name_normalized_idx").on(
      table.scopeType,
      table.archivedAt,
      table.nameNormalized,
    ),
    ...scopeChecks("workflow", table, WORKFLOW_SCOPE_TYPES),
    ...nameChecks("workflow", table.name, table.nameNormalized, WORKFLOW_NAME_MAX_LENGTH),
    check("workflow_description_check", lengthBetween(table.description, 0, WORKFLOW_DESCRIPTION_MAX_LENGTH)),
    check(
      "workflow_draft_steps_json_check",
      sql`${lengthBetween(table.draftStepsJson, 0, WORKFLOW_DRAFT_STEPS_JSON_MAX_LENGTH)} AND ${jsonText(table.draftStepsJson, jsonArray(table.draftStepsJson))}`,
    ),
    check("workflow_draft_revision_check", integerAtLeast(table.draftRevision, 1)),
    check("workflow_latest_version_check", integerAtLeast(table.latestVersion, 0)),
    check(
      "workflow_published_draft_revision_check",
      sql`${setExactlyWhen(table.publishedDraftRevision, sql`${column(table.latestVersion)} > 0`)} AND (${column(table.publishedDraftRevision)} IS NULL OR (${integerAtLeast(table.publishedDraftRevision, 1)} AND ${column(table.publishedDraftRevision)} <= ${column(table.draftRevision)}))`,
    ),
    check("workflow_archive_check", setTogether(table.archivedAt, table.archivedByUserId)),
    utcIsoTimestampCheck("workflow_archived_at_check", table.archivedAt),
    ...rootConstraints("workflow", table),
  ],
);

/** Append-only: one published version with its own name and description. */
export const workflowVersion = sqliteTable(
  "workflow_version",
  {
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflow.id),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    /** People who do not lead the scope search and sort by this name, never by the draft's. */
    nameNormalized: text("name_normalized").notNull(),
    description: text("description").notNull().default(""),
    /** What changed; only version 1 may leave it out. */
    changeNote: text("change_note"),
    stepCount: integer("step_count").notNull(),
    publishedByUserId: text("published_by_user_id")
      .notNull()
      .references(() => user.id),
    publishedAt: text("published_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    /** One row per number, and the parent key of steps and runs. */
    primaryKey({ columns: [table.workflowId, table.version] }),
    check("workflow_version_version_check", integerAtLeast(table.version, 1)),
    ...nameChecks("workflow_version", table.name, table.nameNormalized, WORKFLOW_NAME_MAX_LENGTH),
    check("workflow_version_description_check", lengthBetween(table.description, 0, WORKFLOW_DESCRIPTION_MAX_LENGTH)),
    check(
      "workflow_version_change_note_check",
      sql`(${column(table.version)} = 1 OR ${column(table.changeNote)} IS NOT NULL) AND (${optionalText(table.changeNote, WORKFLOW_CHANGE_NOTE_MAX_LENGTH)})`,
    ),
    check("workflow_version_step_count_check", integerBetween(table.stepCount, 1, WORKFLOW_STEPS_MAX)),
    utcIsoTimestampCheck("workflow_version_published_at_check", table.publishedAt),
  ],
);

/** Every stored form of a list of distinct approver roles, in the order they were chosen. */
const APPROVER_ROLES_JSON = [
  [],
  ...WORKFLOW_APPROVER_ROLES.map((role) => [role]),
  ...WORKFLOW_APPROVER_ROLES.flatMap((first) =>
    WORKFLOW_APPROVER_ROLES.filter((second) => second !== first).map((second) => [first, second]),
  ),
].map((roles) => JSON.stringify(roles));

/** Append-only: one step of a published version, with its own instructions; a document is optional. */
export const workflowVersionStep = sqliteTable(
  "workflow_version_step",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull(),
    version: integer("version").notNull(),
    position: integer("position").notNull(),
    /** Made once in the browser; a run is moved to a new version by it. */
    stepKey: text("step_key").notNull(),
    title: text("title").notNull(),
    instructions: text("instructions").notNull(),
    expectedOutput: text("expected_output").notNull().default(""),
    evidenceRule: text("evidence_rule", { enum: WORKFLOW_EVIDENCE_RULES }).notNull(),
    /** Array of `{key, label}`. */
    checklistJson: text("checklist_json").notNull().default("[]"),
    /** Array of roles; empty without approval. */
    approverRolesJson: text("approver_roles_json").notNull().default("[]"),
    dueInDays: integer("due_in_days"),
    docId: text("doc_id").references(() => document.id),
  },
  (table) => [
    foreignKey({
      name: "workflow_version_step_workflow_id_version_fk",
      columns: [table.workflowId, table.version],
      foreignColumns: [workflowVersion.workflowId, workflowVersion.version],
    }),
    uniqueIndex("workflow_version_step_workflow_id_version_position_uq").on(
      table.workflowId,
      table.version,
      table.position,
    ),
    uniqueIndex("workflow_version_step_workflow_id_version_step_key_uq").on(
      table.workflowId,
      table.version,
      table.stepKey,
    ),
    /** Parent key of a run step, which repeats the key of its version step. */
    uniqueIndex("workflow_version_step_id_step_key_uq").on(table.id, table.stepKey),
    index("workflow_version_step_doc_id_idx").on(table.docId),
    check("workflow_version_step_position_check", integerBetween(table.position, 1, WORKFLOW_STEPS_MAX)),
    check("workflow_version_step_step_key_check", lengthBetween(table.stepKey, 1, WORKFLOW_KEY_MAX_LENGTH)),
    check("workflow_version_step_title_check", lengthBetween(table.title, 1, WORKFLOW_STEP_TITLE_MAX_LENGTH)),
    check(
      "workflow_version_step_instructions_check",
      lengthBetween(table.instructions, 1, WORKFLOW_INSTRUCTIONS_MAX_LENGTH),
    ),
    check(
      "workflow_version_step_expected_output_check",
      lengthBetween(table.expectedOutput, 0, WORKFLOW_EXPECTED_OUTPUT_MAX_LENGTH),
    ),
    check("workflow_version_step_evidence_rule_check", inList(table.evidenceRule, WORKFLOW_EVIDENCE_RULES)),
    // A CHECK cannot use json_each(), so the longest label is taken from every possible place.
    check(
      "workflow_version_step_checklist_json_check",
      jsonText(
        table.checklistJson,
        sql`${jsonArray(table.checklistJson, WORKFLOW_CHECKLIST_ITEMS_MAX)} AND max(${sql.join(
          Array.from(
            { length: WORKFLOW_CHECKLIST_ITEMS_MAX },
            (_, item) => sql`ifnull(length(json_extract(${column(table.checklistJson)}, ${sql.raw(`'$[${item}].label'`)})), 0)`,
          ),
          sql`, `,
        )}) <= ${sql.raw(String(WORKFLOW_CHECKLIST_LABEL_MAX_LENGTH))}`,
      ),
    ),
    check("workflow_version_step_approver_roles_json_check", inList(table.approverRolesJson, APPROVER_ROLES_JSON)),
    check(
      "workflow_version_step_due_in_days_check",
      sql`${column(table.dueInDays)} IS NULL OR (${integerBetween(table.dueInDays, 0, WORKFLOW_DUE_IN_DAYS_MAX)})`,
    ),
  ],
);

/** Guarded root: work on one pinned version, in one scope; the lock of its steps, proof and ticks. */
export const workflowRun = sqliteTable(
  "workflow_run",
  {
    id: text("id").primaryKey(),
    stateVersion: stateVersionColumn(),
    workflowId: text("workflow_id").notNull(),
    pinnedVersion: integer("pinned_version").notNull(),
    ...scopeColumns([...RESOURCE_SCOPE_TYPES]),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: WORKFLOW_RUN_STATUSES }).notNull().default("active"),
    pausedAt: text("paused_at"),
    /** End of a completed or canceled run; a failed run can go on. */
    finishedAt: text("finished_at"),
    startedByUserId: text("started_by_user_id")
      .notNull()
      .references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    foreignKey({
      name: "workflow_run_workflow_id_pinned_version_fk",
      columns: [table.workflowId, table.pinnedVersion],
      foreignColumns: [workflowVersion.workflowId, workflowVersion.version],
    }),
    index("workflow_run_project_id_status_updated_at_id_idx").on(
      table.projectId,
      table.status,
      table.updatedAt,
      table.id,
    ),
    index("workflow_run_team_id_status_updated_at_id_idx").on(table.teamId, table.status, table.updatedAt, table.id),
    index("workflow_run_status_updated_at_id_idx").on(table.status, table.updatedAt, table.id),
    index("workflow_run_scope_type_status_updated_at_id_idx").on(
      table.scopeType,
      table.status,
      table.updatedAt,
      table.id,
    ),
    index("workflow_run_workflow_id_pinned_version_idx").on(table.workflowId, table.pinnedVersion),
    stateVersionCheck("workflow_run", table),
    ...scopeChecks("workflow_run", table, RESOURCE_SCOPE_TYPES),
    ...nameChecks("workflow_run", table.name, table.nameNormalized, WORKFLOW_RUN_NAME_MAX_LENGTH),
    check("workflow_run_status_check", inList(table.status, WORKFLOW_RUN_STATUSES)),
    check("workflow_run_paused_check", setExactlyWhen(table.pausedAt, sql`${column(table.status)} = 'paused'`)),
    check("workflow_run_finished_check", setExactlyWhen(table.finishedAt, inList(table.status, ["completed", "canceled"]))),
    utcIsoTimestampCheck("workflow_run_paused_at_check", table.pausedAt),
    utcIsoTimestampCheck("workflow_run_finished_at_check", table.finishedAt),
    ...rootConstraints("workflow_run", table),
  ],
);

/** Guarded root and child of its run: one step with its person; `superseded` once the run moved to another version. */
export const workflowRunStep = sqliteTable(
  "workflow_run_step",
  {
    id: text("id").primaryKey(),
    stateVersion: stateVersionColumn(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRun.id),
    /** The step of the version it was started from, whose text it keeps. */
    versionStepId: text("version_step_id").notNull(),
    stepKey: text("step_key").notNull(),
    /** Place in the pinned version; a move to another version can change it. */
    position: integer("position").notNull(),
    status: text("status", { enum: WORKFLOW_RUN_STEP_STATUSES }).notNull().default("pending"),
    attempt: integer("attempt").notNull().default(1),
    assigneeUserId: text("assignee_user_id")
      .notNull()
      .references(() => user.id),
    activatedAt: text("activated_at"),
    dueOn: text("due_on"),
    submittedAt: text("submitted_at"),
    submittedByUserId: text("submitted_by_user_id").references(() => user.id),
    finishedAt: text("finished_at"),
    finishedByUserId: text("finished_by_user_id").references(() => user.id),
    approvedByUserId: text("approved_by_user_id").references(() => user.id),
    skipReason: text("skip_reason"),
    ...rootColumns(),
  },
  (table) => [
    foreignKey({
      name: "workflow_run_step_version_step_id_step_key_fk",
      columns: [table.versionStepId, table.stepKey],
      foreignColumns: [workflowVersionStep.id, workflowVersionStep.stepKey],
    }),
    /** Parent key of an event and a notification that name a run and its step. */
    uniqueIndex("workflow_run_step_run_id_id_uq").on(table.runId, table.id),
    uniqueIndex("workflow_run_step_run_id_step_key_uq")
      .on(table.runId, table.stepKey)
      .where(sql`${column(table.status)} <> 'superseded'`),
    /** One current step per run; SQLite checks it after every statement (`B06-L1-10`). */
    uniqueIndex("workflow_run_step_run_id_current_uq")
      .on(table.runId)
      .where(inList(table.status, WORKFLOW_RUN_CURRENT_STEP_STATUSES)),
    index("workflow_run_step_assignee_user_id_status_idx").on(table.assigneeUserId, table.status),
    stateVersionCheck("workflow_run_step", table),
    check("workflow_run_step_position_check", integerBetween(table.position, 1, WORKFLOW_STEPS_MAX)),
    check("workflow_run_step_status_check", inList(table.status, WORKFLOW_RUN_STEP_STATUSES)),
    check("workflow_run_step_attempt_check", integerAtLeast(table.attempt, 1)),
    check("workflow_run_step_submitted_check", setTogether(table.submittedAt, table.submittedByUserId)),
    check("workflow_run_step_finished_check", setTogether(table.finishedAt, table.finishedByUserId)),
    check(
      "workflow_run_step_skip_reason_check",
      sql`${setExactlyWhen(table.skipReason, sql`${column(table.status)} = 'skipped'`)} AND (${optionalText(table.skipReason, WORKFLOW_RUN_REASON_MAX_LENGTH)})`,
    ),
    calendarDateCheck("workflow_run_step_due_on_check", table.dueOn),
    utcIsoTimestampCheck("workflow_run_step_activated_at_check", table.activatedAt),
    utcIsoTimestampCheck("workflow_run_step_submitted_at_check", table.submittedAt),
    utcIsoTimestampCheck("workflow_run_step_finished_at_check", table.finishedAt),
    ...rootConstraints("workflow_run_step", table),
  ],
);

/** Guarded root and child of its step: one proof of one attempt; withdrawing it keeps the row. */
export const workflowStepEvidence = sqliteTable(
  "workflow_step_evidence",
  {
    id: text("id").primaryKey(),
    runStepId: text("run_step_id")
      .notNull()
      .references(() => workflowRunStep.id),
    attempt: integer("attempt").notNull(),
    kind: text("kind", { enum: WORKFLOW_RUN_EVIDENCE_KINDS }).notNull(),
    fileRevisionId: text("file_revision_id").references(() => fileRevision.id),
    /** Checked by the service with `evidenceUrlSchema`. */
    url: text("url"),
    label: text("label").notNull().default(""),
    status: text("status", { enum: WORKFLOW_STEP_EVIDENCE_STATUSES }).notNull().default("active"),
    withdrawnAt: text("withdrawn_at"),
    withdrawnByUserId: text("withdrawn_by_user_id").references(() => user.id),
    addedByUserId: text("added_by_user_id")
      .notNull()
      .references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    index("workflow_step_evidence_run_step_id_attempt_idx").on(table.runStepId, table.attempt),
    index("workflow_step_evidence_file_revision_id_idx").on(table.fileRevisionId),
    check("workflow_step_evidence_attempt_check", integerAtLeast(table.attempt, 1)),
    check("workflow_step_evidence_kind_check", inList(table.kind, WORKFLOW_RUN_EVIDENCE_KINDS)),
    check(
      "workflow_step_evidence_value_check",
      sql`${setExactlyWhen(table.fileRevisionId, sql`${column(table.kind)} = 'file_revision'`)} AND ${setExactlyWhen(table.url, sql`${column(table.kind)} = 'external_url'`)}`,
    ),
    // LIKE ignores the case of ASCII letters, as the shared rule does.
    check(
      "workflow_step_evidence_url_check",
      sql`${column(table.url)} IS NULL OR (${lengthBetween(table.url, 1, TASK_EVIDENCE_URL_MAX_LENGTH)} AND (${column(table.url)} LIKE 'http://_%' OR ${column(table.url)} LIKE 'https://_%'))`,
    ),
    check(
      "workflow_step_evidence_label_check",
      lengthBetween(table.label, 0, WORKFLOW_RUN_EVIDENCE_LABEL_MAX_LENGTH),
    ),
    check("workflow_step_evidence_status_check", inList(table.status, WORKFLOW_STEP_EVIDENCE_STATUSES)),
    check(
      "workflow_step_evidence_withdrawn_check",
      sql`${setExactlyWhen(table.withdrawnAt, sql`${column(table.status)} = 'withdrawn'`)} AND ${setTogether(table.withdrawnAt, table.withdrawnByUserId)}`,
    ),
    utcIsoTimestampCheck("workflow_step_evidence_withdrawn_at_check", table.withdrawnAt),
    ...rootConstraints("workflow_step_evidence", table),
  ],
);

/** One ticked checklist item of one attempt; removing the tick deletes the row. */
export const workflowRunStepCheck = sqliteTable(
  "workflow_run_step_check",
  {
    runStepId: text("run_step_id")
      .notNull()
      .references(() => workflowRunStep.id),
    attempt: integer("attempt").notNull(),
    itemKey: text("item_key").notNull(),
    checkedByUserId: text("checked_by_user_id")
      .notNull()
      .references(() => user.id),
    checkedAt: text("checked_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.runStepId, table.attempt, table.itemKey] }),
    check("workflow_run_step_check_attempt_check", integerAtLeast(table.attempt, 1)),
    check("workflow_run_step_check_item_key_check", lengthBetween(table.itemKey, 1, WORKFLOW_KEY_MAX_LENGTH)),
    utcIsoTimestampCheck("workflow_run_step_check_checked_at_check", table.checkedAt),
  ],
);

const STEP_EVENT_KINDS = WORKFLOW_RUN_EVENT_KINDS.filter((kind) => kind.startsWith("step_"));

/**
 * Append-only: the history of a run, with the reasons, which never reach the
 * audit log (`B06-L1-04`). Its CHECKs repeat the shape the history answers
 * with, because a wrong row could never be corrected.
 */
export const workflowRunEvent = sqliteTable(
  "workflow_run_event",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => workflowRun.id),
    runStepId: text("run_step_id"),
    kind: text("kind", { enum: WORKFLOW_RUN_EVENT_KINDS }).notNull(),
    reason: text("reason"),
    /** Both versions of a move, otherwise NULL. */
    fromVersion: integer("from_version"),
    toVersion: integer("to_version"),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    /** One key, so an event cannot name a step of another run. */
    foreignKey({
      name: "workflow_run_event_run_id_run_step_id_fk",
      columns: [table.runId, table.runStepId],
      foreignColumns: [workflowRunStep.runId, workflowRunStep.id],
    }),
    index("workflow_run_event_run_id_created_at_id_idx").on(table.runId, table.createdAt, table.id),
    check("workflow_run_event_kind_check", inList(table.kind, WORKFLOW_RUN_EVENT_KINDS)),
    check("workflow_run_event_step_check", setExactlyWhen(table.runStepId, inList(table.kind, STEP_EVENT_KINDS))),
    check(
      "workflow_run_event_reason_check",
      sql`${setExactlyWhen(table.reason, inList(table.kind, WORKFLOW_RUN_REASON_EVENT_KINDS))} AND (${optionalText(table.reason, WORKFLOW_RUN_REASON_MAX_LENGTH)})`,
    ),
    check(
      "workflow_run_event_versions_check",
      sql`${setExactlyWhen(table.fromVersion, sql`${column(table.kind)} = 'run_migrated'`)} AND ${setTogether(table.fromVersion, table.toVersion)} AND (${column(table.fromVersion)} IS NULL OR (${integerAtLeast(table.fromVersion, 1)} AND ${integerAtLeast(table.toVersion, 1)} AND ${column(table.toVersion)} > ${column(table.fromVersion)}))`,
    ),
    utcIsoTimestampCheck("workflow_run_event_created_at_check", table.createdAt),
  ],
);
