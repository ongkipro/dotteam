import { CLIENT_CONTACTS_MAX, CLIENT_RECORD_STATUSES } from "@dotteam/shared/contracts/clients";
import {
  DOCUMENTS_PER_SCOPE_MAX,
  DOCUMENT_ATTACHMENTS_MAX,
  DOCUMENT_DEPTH_MAX,
  DOCUMENT_TASKS_MAX,
} from "@dotteam/shared/contracts/documents";
import { INTAKE_ITEM_STATUSES, SCOPE_CHANGE_STATUSES } from "@dotteam/shared/contracts/requests";
import { SAVED_VIEWS_MAX } from "@dotteam/shared/contracts/saved-views";
import {
  WORKFLOW_RUN_CURRENT_STEP_STATUSES,
  WORKFLOW_RUN_EVIDENCE_MAX,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_RUN_STEP_STATUSES,
} from "@dotteam/shared/contracts/workflow-runs";
import { WORKFLOW_STEPS_MAX } from "@dotteam/shared/contracts/workflows";
import { openProjectSql, sqlWords } from "../lib/permissions/conversation-access-sql";
import { intakeLedSql, intakeReadableSql } from "../lib/permissions/intake-visibility-sql";
import { activeMemberSeesProjectSql, type RenderedVisibilitySql } from "../lib/permissions/project-visibility-sql";
import {
  activePersonSql,
  documentDraftReadableSql,
  documentReadableSql,
  leaderRoleSql,
  namedScopeSql,
  scopeLedSql,
  scopeReadableSql,
  workflowReadableSql,
  workflowUsableInScopeSql,
} from "../lib/permissions/scope-visibility-sql";
import { MAX_IDENTIFIER_LENGTH, guardedTableSpec, type GuardedFieldError, type GuardedResourceTable } from "./guarded-columns";
import type { GuardedConditionSubject, GuardedRootConditionShape, RenderedRootCondition } from "./guarded-root-conditions";
import { WORKFLOW_STEP_EVIDENCE_STATUSES } from "./workflow-schema";

// TASK-136 root conditions of documents, workflows, clients, requests and saved
// views (Register B of Batch 06; DEC-040 to DEC-042). Who may read, lead or use
// a record is rendered from the TASK-197 predicates, never written here again.
// A condition is about the row the guard writes and about the values the same
// write sets (`changes` of an update, the values of a create), so a caller
// names only what stands in a child row or in a request. An absent row never
// holds. Counts, places and names are judged inside the write itself, and D1
// runs one batch after the other, so two writers can never pass one limit.

/** Step 4 of `KP-R2`: the record is absent or hidden, before the stored receipt. */
export const PROCESS_ACCESS_CONDITION_KINDS = [
  "actor_reads_scope",
  "actor_reads_document",
  "actor_reads_draft",
  "actor_reads_workflow",
  "actor_reads_intake",
  "saved_view_owned",
  "workflow_usable_in_scope",
] as const;

/** Step 5: the right to do it. A stored receipt comes first, because the command itself may have ended the right. */
export const PROCESS_RIGHT_CONDITION_KINDS = [
  "actor_leads_scope",
  "actor_leads_intake",
  "actor_is_leader",
  "actor_edits_document",
  "actor_edits_intake",
  "actor_works_on_run",
  "actor_manages_run",
  "actor_decides_step",
  "actor_skips_step",
  "actor_moves_run",
] as const;

/** After step 6: a removed contact, a deleted view or a link that is gone. The guard answers `NOT_FOUND`. */
export const PROCESS_ABSENT_CONDITION_KINDS = [
  "row_present",
  "document_task_present",
  "document_attachment_present",
] as const;

/** Step 7, first `409`. */
export const PROCESS_CONFLICT_CONDITION_KINDS = ["document_base_revision_matches", "workflow_version_is_latest"] as const;

/** Step 7, then the state. */
export const PROCESS_STATE_CONDITION_KINDS = [
  "scope_open",
  "intake_has_project",
  "intake_project_open",
  "row_in_statuses",
  "intake_editable",
  "intake_project_free",
  "run_accepts_work",
  "not_archived",
  "is_archived",
  "document_publishable",
  "workflow_publishable",
  "below_document_limit",
  "no_open_child_documents",
  "step_evidence_present",
  "step_checklist_closed",
  "scope_change_base_valid",
] as const;

/** Step 7, last: references and limits. `client_name_free` is a state while a client is unarchived. */
export const PROCESS_REFERENCE_CONDITION_KINDS = [
  "scope_members_eligible",
  "document_place_valid",
  "target_project_led",
  "target_project_open",
  "publish_note_present",
  "client_name_free",
  "documents_linkable",
  "task_linkable",
  "file_revision_linkable",
  "client_linkable",
  "below_limit",
] as const;

export const PROCESS_CONDITION_KINDS = [
  ...PROCESS_ACCESS_CONDITION_KINDS,
  ...PROCESS_RIGHT_CONDITION_KINDS,
  ...PROCESS_ABSENT_CONDITION_KINDS,
  ...PROCESS_CONFLICT_CONDITION_KINDS,
  ...PROCESS_STATE_CONDITION_KINDS,
  ...PROCESS_REFERENCE_CONDITION_KINDS,
] as const;
export type ProcessConditionKind = (typeof PROCESS_CONDITION_KINDS)[number];

/** The limited lists: the root whose write adds a row, and the most rows there may be. */
export const LIMITED_LISTS = {
  document_tasks: { table: "document", max: DOCUMENT_TASKS_MAX },
  document_attachments: { table: "document", max: DOCUMENT_ATTACHMENTS_MAX },
  step_evidence: { table: "workflow_run_step", max: WORKFLOW_RUN_EVIDENCE_MAX },
  client_contacts: { table: "client_contact", max: CLIENT_CONTACTS_MAX },
  saved_views: { table: "saved_view", max: SAVED_VIEWS_MAX },
} as const satisfies Record<string, { table: GuardedResourceTable; max: number }>;
export type LimitedList = keyof typeof LIMITED_LISTS;

type KindWithFields =
  | "document_task_present"
  | "document_attachment_present"
  | "document_base_revision_matches"
  | "row_in_statuses"
  | "scope_members_eligible"
  | "publish_note_present"
  | "documents_linkable"
  | "task_linkable"
  | "file_revision_linkable"
  | "below_limit";

export type ProcessRootCondition =
  | { kind: Exclude<ProcessConditionKind, KindWithFields> }
  /** The document links the task, and the actor sees that task. */
  | { kind: "document_task_present"; taskId: string }
  | { kind: "document_attachment_present"; attachmentId: string }
  /** `baseRevision` of a save, or the `revision` a publish names, is the newest one. */
  | { kind: "document_base_revision_matches"; baseRevision: number }
  | { kind: "row_in_statuses"; statuses: readonly string[] }
  /** Every listed person is an active reader of the scope. */
  | { kind: "scope_members_eligible"; userIds: readonly string[] }
  /** Only version 1 goes without a note. */
  | { kind: "publish_note_present"; hasNote: boolean }
  /** The actor reads every listed document. */
  | { kind: "documents_linkable"; documentIds: readonly string[] }
  /** The actor sees the task; for a request it is also of its project, assigned and not canceled. */
  | { kind: "task_linkable"; taskId: string }
  /** The actor's own upload, whose file is not deleted. */
  | { kind: "file_revision_linkable"; fileRevisionId: string }
  /** One more row fits. */
  | { kind: "below_limit"; list: LimitedList };

const onRows = (...tables: GuardedResourceTable[]) => ({ update: tables, composite: tables });
const RUN_TABLES = ["workflow_run", "workflow_run_step", "workflow_step_evidence"] as const;

/** Per write shape, the tables that may carry each condition; a companion counts as a composite step. */
export const PROCESS_CONDITION_TARGETS: Readonly<
  Record<ProcessConditionKind, Partial<Record<GuardedRootConditionShape, readonly GuardedResourceTable[]>>>
> = {
  actor_reads_scope: {
    create: ["document", "workflow", "workflow_run", "intake_item"],
    ...onRows(...RUN_TABLES, "scope_change", "project"),
  },
  actor_reads_document: onRows("document"),
  actor_reads_draft: onRows("document"),
  actor_reads_workflow: onRows("workflow"),
  actor_reads_intake: onRows("intake_item"),
  saved_view_owned: onRows("saved_view"),
  workflow_usable_in_scope: { create: ["workflow_run"] },
  actor_leads_scope: {
    create: ["document", "workflow", "workflow_run", "scope_change"],
    ...onRows("document", "workflow", "workflow_run", "workflow_run_step", "scope_change", "project"),
  },
  actor_leads_intake: onRows("intake_item"),
  actor_is_leader: { create: ["client", "client_contact", "intake_item"], ...onRows("client", "client_contact") },
  actor_edits_document: onRows("document"),
  actor_edits_intake: onRows("intake_item"),
  actor_works_on_run: onRows(...RUN_TABLES),
  actor_manages_run: onRows(...RUN_TABLES),
  actor_decides_step: onRows("workflow_run_step"),
  actor_skips_step: onRows("workflow_run_step"),
  actor_moves_run: onRows("workflow_run"),
  row_present: { create: ["client_contact"], ...onRows("client_contact", "saved_view") },
  document_task_present: onRows("document"),
  document_attachment_present: onRows("document"),
  document_base_revision_matches: onRows("document"),
  workflow_version_is_latest: { create: ["workflow_run"], ...onRows("workflow_run") },
  scope_open: {
    create: ["document", "workflow_run", "scope_change"],
    ...onRows("document", ...RUN_TABLES, "scope_change", "project"),
  },
  intake_has_project: onRows("intake_item"),
  intake_project_open: { create: ["intake_item"], ...onRows("intake_item") },
  row_in_statuses: onRows(...RUN_TABLES, "intake_item", "scope_change", "client"),
  intake_editable: onRows("intake_item"),
  intake_project_free: onRows("intake_item"),
  run_accepts_work: onRows(...RUN_TABLES),
  not_archived: { create: ["client_contact"], ...onRows("document", "workflow", "client", "client_contact") },
  is_archived: onRows("document", "workflow", "client"),
  document_publishable: onRows("document"),
  workflow_publishable: onRows("workflow"),
  below_document_limit: { create: ["document"], ...onRows("document") },
  no_open_child_documents: onRows("document"),
  step_evidence_present: onRows("workflow_run_step"),
  step_checklist_closed: onRows("workflow_run_step"),
  scope_change_base_valid: { create: ["scope_change"], ...onRows("scope_change") },
  scope_members_eligible: { create: ["workflow_run"], ...onRows("document", "workflow_run", "workflow_run_step") },
  document_place_valid: { create: ["document"], ...onRows("document") },
  target_project_led: onRows("intake_item"),
  target_project_open: onRows("intake_item"),
  publish_note_present: onRows("document", "workflow"),
  client_name_free: { create: ["client"], ...onRows("client") },
  documents_linkable: { create: ["workflow"], ...onRows("workflow") },
  task_linkable: onRows("document", "intake_item"),
  file_revision_linkable: onRows("document", "workflow_run_step"),
  client_linkable: { create: ["intake_item"], ...onRows("intake_item", "project") },
  below_limit: { create: ["client_contact", "saved_view"], ...onRows("document", "workflow_run_step") },
};

const FIELDS: Readonly<Record<KindWithFields, string>> = {
  document_task_present: "taskId",
  document_attachment_present: "attachmentId",
  document_base_revision_matches: "baseRevision",
  row_in_statuses: "statuses",
  scope_members_eligible: "userIds",
  publish_note_present: "hasNote",
  documents_linkable: "documentIds",
  task_linkable: "taskId",
  file_revision_linkable: "fileRevisionId",
  below_limit: "list",
};

const fieldOf = (kind: ProcessConditionKind): string | undefined =>
  Object.hasOwn(FIELDS, kind) ? FIELDS[kind as KindWithFields] : undefined;

const conditionKeys = {} as Record<ProcessConditionKind, readonly string[]>;
for (const kind of PROCESS_CONDITION_KINDS) {
  const field = fieldOf(kind);
  conditionKeys[kind] = field === undefined ? ["kind"] : ["kind", field];
}
export const PROCESS_CONDITION_KEYS: Readonly<typeof conditionKeys> = conditionKeys;

export function isProcessConditionKind(kind: string): kind is ProcessConditionKind {
  return (PROCESS_CONDITION_KINDS as readonly string[]).includes(kind);
}

export function isProcessCondition(condition: { kind: string }): condition is ProcessRootCondition {
  return isProcessConditionKind(condition.kind);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** 30 steps and the run owner. */
const MAX_SCOPE_MEMBERS = WORKFLOW_STEPS_MAX + 1;

const ROW_STATUSES: Partial<Record<GuardedResourceTable, readonly string[]>> = {
  workflow_run: WORKFLOW_RUN_STATUSES,
  workflow_run_step: WORKFLOW_RUN_STEP_STATUSES,
  workflow_step_evidence: WORKFLOW_STEP_EVIDENCE_STATUSES,
  intake_item: INTAKE_ITEM_STATUSES,
  scope_change: SCOPE_CHANGE_STATUSES,
  client: CLIENT_RECORD_STATUSES,
};

const isId = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;

function isDistinctList(value: unknown, max: number, accepts: (item: unknown) => boolean): boolean {
  // `Array.from` turns a hole into `undefined`, which nothing accepts.
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= max &&
    Array.from(value as unknown[]).every(accepts) &&
    new Set(value).size === value.length
  );
}

/** Checks the one field of a process condition; the message never repeats a value. */
export function validateProcessCondition(
  kind: ProcessConditionKind,
  condition: Readonly<Record<string, unknown>>,
  table: GuardedResourceTable | undefined,
  at: string,
): GuardedFieldError[] {
  const field = fieldOf(kind);
  if (field === undefined) {
    return [];
  }
  const value = condition[field];
  const answer = (valid: boolean, message: string): GuardedFieldError[] =>
    valid ? [] : [{ field: `${at}.${field}`, message }];
  switch (field) {
    case "baseRevision":
      return answer(Number.isSafeInteger(value) && (value as number) >= 1, "must be an integer >= 1");
    case "hasNote":
      return answer(typeof value === "boolean", "must be a boolean");
    case "list":
      return answer(
        typeof value === "string" &&
          Object.hasOwn(LIMITED_LISTS, value) &&
          (table === undefined || LIMITED_LISTS[value as LimitedList].table === table),
        "must be a limited list of this table",
      );
    case "statuses": {
      const allowed = table === undefined ? Object.values(ROW_STATUSES).flat() : (ROW_STATUSES[table] ?? []);
      return answer(
        isDistinctList(value, allowed.length, (item) => (allowed as readonly unknown[]).includes(item)),
        "must list distinct statuses of this table",
      );
    }
    case "userIds":
    case "documentIds": {
      const max = field === "userIds" ? MAX_SCOPE_MEMBERS : WORKFLOW_STEPS_MAX;
      return answer(
        isDistinctList(value, max, isId),
        `must list 1-${max} distinct ids of at most ${MAX_IDENTIFIER_LENGTH} characters`,
      );
    }
    default:
      return answer(isId(value), `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }
}

// ---------------------------------------------------------------------------
// Order of answers (`KP-R2`)
// ---------------------------------------------------------------------------

/** Steps of `KP-R2` in the order they are reported. The receipt stands after `access`, the version after `absent`. */
export const PROCESS_RANKS = ["access", "right", "absent", "conflict", "state", "reference"] as const;
export type ProcessRank = (typeof PROCESS_RANKS)[number];

const RANK_KINDS: readonly (readonly [ProcessRank, readonly string[]])[] = [
  ["access", PROCESS_ACCESS_CONDITION_KINDS],
  ["right", PROCESS_RIGHT_CONDITION_KINDS],
  ["absent", PROCESS_ABSENT_CONDITION_KINDS],
  ["conflict", PROCESS_CONFLICT_CONDITION_KINDS],
  ["state", PROCESS_STATE_CONDITION_KINDS],
  ["reference", PROCESS_REFERENCE_CONDITION_KINDS],
  // Older kinds that a command of Batch 06 reuses; the rest of them is a state.
  ["right", ["project_owner_approval_satisfied", "eligible_project_owner_of_row"]],
  ["reference", ["eligible_task_member"]],
];

/** Records that nobody below a leader, or below the `owner`, may read: the right is step 4 there. */
const DIRECTORY_TABLES: readonly GuardedResourceTable[] = ["client", "client_contact", "workspace_module"];

/** The step of `KP-R2` that a condition on a written row of `table` belongs to. */
export function processConditionRank(
  kind: string,
  table: GuardedResourceTable,
  changes: Readonly<Record<string, unknown>> = {},
): ProcessRank {
  if ((kind === "actor_is_leader" || kind === "actor_is_owner") && DIRECTORY_TABLES.includes(table)) {
    return "access";
  }
  // The project of an updated project is the record itself; the project of a new task is a reference.
  if (kind === "actor_sees_project") {
    return table === "task" ? "reference" : "access";
  }
  if (kind === "client_name_free" && changes.status === "active") {
    return "state";
  }
  return RANK_KINDS.find(([, kinds]) => kinds.includes(kind))?.[0] ?? "state";
}

/** A command of Batch 06: it writes one of the new roots or carries one of these conditions. */
export function followsProcessOrder(tables: readonly GuardedResourceTable[], kinds: readonly string[]): boolean {
  return tables.some((table) => guardedTableSpec(table).outboxNamesOnly === true) || kinds.some(isProcessConditionKind);
}

// ---------------------------------------------------------------------------
// SQL
// ---------------------------------------------------------------------------

/** Characters that JavaScript `trim()` removes, which the service trims with. */
const JS_WHITESPACE_SQL = `char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)`;

type Params = RenderedRootCondition["params"];
interface Source {
  /** `FROM ... WHERE ...`, which a predicate is ANDed to. */
  sql: string;
  params: Params;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const bound = (value: string | null): RenderedVisibilitySql => ({ sql: "?", params: [value] });
const columnUser = (sql: string): RenderedVisibilitySql => ({ sql, params: [] });

/** The value this write sets in `column`; `undefined` when an update leaves the column alone. */
function writtenValue(subject: GuardedConditionSubject, column: string): string | null | undefined {
  if ("createValues" in subject) {
    return text(subject.createValues[column]);
  }
  return subject.changes?.[column] === undefined ? undefined : text(subject.changes[column]);
}

function requiredWrittenValue(subject: GuardedConditionSubject, column: string): string | null {
  const value = writtenValue(subject, column);
  if (value === undefined) {
    throw new TypeError(`this condition needs a write that sets ${column}`);
  }
  return value;
}

function rowIdOf(subject: GuardedConditionSubject): string {
  if (!("rowId" in subject)) {
    throw new TypeError(`this condition needs an updated ${subject.table} row`);
  }
  return subject.rowId;
}

/** The written row as `"gate_row"`. */
function storedRow(subject: GuardedConditionSubject): Source {
  return { sql: `FROM "${subject.table}" AS "gate_row" WHERE "gate_row"."id" = ?`, params: [rowIdOf(subject)] };
}

function holds(source: Source, predicate: string, params: readonly (string | null)[] = []): RenderedRootCondition {
  return { sql: `(EXISTS (SELECT 1 ${source.sql} AND ${predicate}))`, params: [...source.params, ...params] };
}

const holdsFor = (source: Source, { sql, params }: RenderedVisibilitySql) => holds(source, sql, params);

/** The id of the run step that the written row is or belongs to. */
function stepId(subject: GuardedConditionSubject): string {
  return subject.table === "workflow_step_evidence"
    ? `(SELECT "proof"."run_step_id" FROM "workflow_step_evidence" AS "proof" WHERE "proof"."id" = ?)`
    : "?";
}

/** The run of the written row as `"gate_run"`, which also has the scope columns. */
function runOf(subject: GuardedConditionSubject): Source {
  const id =
    subject.table === "workflow_run"
      ? "?"
      : `(SELECT "own_step"."run_id" FROM "workflow_run_step" AS "own_step" WHERE "own_step"."id" = ${stepId(subject)})`;
  return { sql: `FROM "workflow_run" AS "gate_run" WHERE "gate_run"."id" = ${id}`, params: [rowIdOf(subject)] };
}

/** The step of the written row as `"gate_step"`, its run as `"gate_run"` and its published text as `"gate_text"`. */
function stepOf(subject: GuardedConditionSubject): Source {
  return {
    sql: `FROM "workflow_run_step" AS "gate_step"
      INNER JOIN "workflow_run" AS "gate_run" ON "gate_run"."id" = "gate_step"."run_id"
      INNER JOIN "workflow_version_step" AS "gate_text" ON "gate_text"."id" = "gate_step"."version_step_id"
      WHERE "gate_step"."id" = ${stepId(subject)}`,
    params: [rowIdOf(subject)],
  };
}

/** The scope the written record is in, with its columns under `"gate_scope"`. */
function scopeOf(subject: GuardedConditionSubject): Source {
  const { table } = subject;
  const named = (type: "project" | "team" | "organization", id: RenderedVisibilitySql | null): Source => {
    const source = namedScopeSql(type, id, "gate_scope");
    return { sql: `FROM ${source.sql} WHERE 1 = 1`, params: [...source.params] };
  };
  if ("createValues" in subject) {
    const { scope_type: type, project_id: projectId, team_id: teamId } = subject.createValues;
    if (table === "intake_item" || table === "scope_change") {
      // A request without a project belongs to everybody who may capture one.
      return text(projectId) === null && table === "intake_item"
        ? named("organization", null)
        : named("project", bound(text(projectId)));
    }
    if (type === "organization") {
      return named(type, null);
    }
    return type === "team" ? named(type, bound(text(teamId))) : named("project", bound(text(projectId)));
  }
  switch (table) {
    case "project":
      return named("project", bound(subject.rowId));
    case "scope_change":
      return {
        sql: `FROM (SELECT 'project' AS "scope_type", "own_change"."project_id", NULL AS "team_id"
          FROM "scope_change" AS "own_change" WHERE "own_change"."id" = ?) AS "gate_scope" WHERE 1 = 1`,
        params: [subject.rowId],
      };
    case "workflow_run":
    case "workflow_run_step":
    case "workflow_step_evidence": {
      const run = runOf(subject);
      return { sql: run.sql.replaceAll(`"gate_run"`, `"gate_scope"`), params: run.params };
    }
    default:
      return { sql: `FROM "${table}" AS "gate_scope" WHERE "gate_scope"."id" = ?`, params: [subject.rowId] };
  }
}

/** The project `projectId` (a column) exists and is open. */
const projectIsOpen = (projectId: string) =>
  `EXISTS (SELECT 1 FROM "project" AS "open_project" WHERE "open_project"."id" = ${projectId} AND ${openProjectSql("open_project")})`;

/** Two scope rows name the same scope. The scope CHECK of every such table ties the type to the two IDs. */
const sameScope = (left: string, right: string) =>
  `"${left}"."project_id" IS "${right}"."project_id" AND "${left}"."team_id" IS "${right}"."team_id"`;

/** Deeper than any allowed chain, so a recursion ends even over broken rows. */
const DEPTH_CAP = DOCUMENT_DEPTH_MAX + 1;

function documentPlaceValid(subject: GuardedConditionSubject): RenderedRootCondition {
  const scope = scopeOf(subject);
  const parent = writtenValue(subject, "parent_document_id");
  const self = "rowId" in subject ? `"gate_scope"."id"` : "NULL";
  // The moved document counts once, whether it is archived or not; an archived one below it does not count.
  return {
    sql: `(EXISTS (SELECT 1 FROM (SELECT "gate_scope"."project_id", "gate_scope"."team_id",
        ${self} AS "self_id", ${parent === undefined ? `"gate_scope"."parent_document_id"` : "?"} AS "parent_id" ${scope.sql}) AS "place"
      WHERE "place"."parent_id" IS NULL OR (
        EXISTS (SELECT 1 FROM "document" AS "new_parent" WHERE "new_parent"."id" = "place"."parent_id"
          AND "new_parent"."archived_at" IS NULL AND ${sameScope("new_parent", "place")})
        AND (WITH RECURSIVE
          "above"("id", "depth") AS (SELECT "place"."parent_id", 1 UNION ALL
            SELECT "upper"."parent_document_id", "above"."depth" + 1 FROM "above"
              INNER JOIN "document" AS "upper" ON "upper"."id" = "above"."id"
              WHERE "upper"."parent_document_id" IS NOT NULL AND "above"."depth" < ${DEPTH_CAP}),
          "below"("id", "height") AS (SELECT "place"."self_id", 1 UNION ALL
            SELECT "lower"."id", "below"."height" + 1 FROM "below"
              INNER JOIN "document" AS "lower" ON "lower"."parent_document_id" = "below"."id"
              WHERE "lower"."archived_at" IS NULL AND "below"."height" < ${DEPTH_CAP})
          SELECT (SELECT MAX("depth") FROM "above") + (SELECT MAX("height") FROM "below") <= ${DOCUMENT_DEPTH_MAX}
            AND NOT EXISTS (SELECT 1 FROM "above" WHERE "above"."id" IS "place"."self_id")))))`,
    params: [...(parent === undefined ? [] : [parent]), ...scope.params],
  };
}

/** A checklist item of the step that the current attempt has not ticked. */
const OPEN_ITEM_SQL = `EXISTS (SELECT 1 FROM json_each("gate_text"."checklist_json") AS "item"
    WHERE NOT EXISTS (SELECT 1 FROM "workflow_run_step_check" AS "tick" WHERE "tick"."run_step_id" = "gate_step"."id"
      AND "tick"."attempt" = "gate_step"."attempt" AND "tick"."item_key" = json_extract("item"."value", '$.key')))`;
const HAS_ITEMS_SQL = `json_array_length("gate_text"."checklist_json") > 0`;
const activeProofSql = (kind: string) => `EXISTS (SELECT 1 FROM "workflow_step_evidence" AS "proof"
    WHERE "proof"."run_step_id" = "gate_step"."id" AND "proof"."attempt" = "gate_step"."attempt"
      AND "proof"."status" = 'active'${kind})`;
/** `workflowStepProofState()` of the shared domain: what the evidence rule asks, apart from open ticks. */
const PROOF_PRESENT_SQL = `(CASE "gate_text"."evidence_rule"
    WHEN 'none' THEN 1
    WHEN 'checklist' THEN ${HAS_ITEMS_SQL}
    WHEN 'file' THEN ${activeProofSql(` AND "proof"."kind" = 'file_revision'`)}
    WHEN 'external_url' THEN ${activeProofSql(` AND "proof"."kind" = 'external_url'`)}
    WHEN 'any' THEN ${activeProofSql("")} OR (${HAS_ITEMS_SQL} AND NOT ${OPEN_ITEM_SQL})
    ELSE 0 END)`;

/** `owner`, or a leader of the run's scope for whom `rule` over the member row `"judge_person"` holds. */
function stepJudgedBy(subject: GuardedConditionSubject, actor: RenderedVisibilitySql, rule: string): RenderedRootCondition {
  const led = scopeLedSql("gate_run", columnUser(`"judge_person"."user_id"`), "lead");
  return holdsFor(
    stepOf(subject),
    activePersonSql(actor, ["gate_step", "gate_run"], "judge", () => `("judge_person"."role" = 'owner' OR (${led.sql} AND ${rule}))`),
  );
}
const LISTED_APPROVER_SQL = `EXISTS (SELECT 1 FROM json_each("gate_text"."approver_roles_json") AS "listed" WHERE "listed"."value" = "judge_person"."role")`;

/** The client that the written row is or belongs to, as `"gate_client"`. */
function clientOf(subject: GuardedConditionSubject): Source {
  if ("createValues" in subject) {
    return { sql: `FROM "client" AS "gate_client" WHERE "gate_client"."id" = ?`, params: [text(subject.createValues.client_id)] };
  }
  const id =
    subject.table === "client"
      ? "?"
      : `(SELECT "own_contact"."client_id" FROM "client_contact" AS "own_contact" WHERE "own_contact"."id" = ?)`;
  return { sql: `FROM "client" AS "gate_client" WHERE "gate_client"."id" = ${id}`, params: [subject.rowId] };
}

function archivedState(subject: GuardedConditionSubject, archived: boolean): RenderedRootCondition {
  return subject.table === "client" || subject.table === "client_contact"
    ? holds(clientOf(subject), `"gate_client"."status" = '${archived ? "archived" : "active"}'`)
    : holds(storedRow(subject), `"gate_row"."archived_at" IS ${archived ? "NOT NULL" : "NULL"}`);
}

function rowsOfList(list: LimitedList, subject: GuardedConditionSubject, actorId: string): RenderedRootCondition {
  switch (list) {
    case "document_tasks":
    case "document_attachments":
      return {
        sql: `"${list === "document_tasks" ? "document_task" : "document_attachment"}" AS "counted" WHERE "counted"."document_id" = ?`,
        params: [rowIdOf(subject)],
      };
    case "step_evidence":
      return {
        sql: `"workflow_step_evidence" AS "counted" INNER JOIN "workflow_run_step" AS "counted_step"
          ON "counted_step"."id" = "counted"."run_step_id" AND "counted_step"."attempt" = "counted"."attempt"
          WHERE "counted_step"."id" = ? AND "counted"."status" = 'active'`,
        params: [rowIdOf(subject)],
      };
    case "client_contacts":
      return {
        sql: `"client_contact" AS "counted" WHERE "counted"."client_id" = ? AND "counted"."status" = 'active'`,
        params: [requiredWrittenValue(subject, "client_id")],
      };
    case "saved_views":
      return {
        sql: `"saved_view" AS "counted" WHERE "counted"."user_id" = ? AND "counted"."surface" = ? AND "counted"."status" = 'active'`,
        params: [actorId, requiredWrittenValue(subject, "surface")],
      };
  }
}

/** Renders one condition for the root `WHERE` and for the read-only re-check. */
export function renderProcessCondition(
  condition: ProcessRootCondition,
  actorId: string,
  subject: GuardedConditionSubject,
): RenderedRootCondition {
  const actor = bound(actorId);
  switch (condition.kind) {
    case "actor_reads_scope":
      return holdsFor(scopeOf(subject), scopeReadableSql("gate_scope", actor, "actor"));
    case "actor_reads_document":
      return holdsFor(storedRow(subject), documentReadableSql("gate_row", actor, "actor"));
    case "actor_reads_draft":
    case "actor_edits_document":
      return holdsFor(storedRow(subject), documentDraftReadableSql("gate_row", actor, "actor"));
    case "actor_reads_workflow":
      return holdsFor(storedRow(subject), workflowReadableSql("gate_row", actor, "actor"));
    case "actor_reads_intake":
      return holdsFor(storedRow(subject), intakeReadableSql("gate_row", actor, "actor"));
    case "saved_view_owned":
      return holds(storedRow(subject), `"gate_row"."user_id" = ?`, [actorId]);
    case "workflow_usable_in_scope": {
      const scope = scopeOf(subject);
      const usable = workflowUsableInScopeSql("gate_template", "gate_scope", actor, "actor");
      return {
        sql: `(EXISTS (SELECT 1 FROM "workflow" AS "gate_template" WHERE "gate_template"."id" = ? AND EXISTS (SELECT 1 ${scope.sql} AND ${usable.sql})))`,
        params: [requiredWrittenValue(subject, "workflow_id"), ...scope.params, ...usable.params],
      };
    }
    case "actor_leads_scope":
      return holdsFor(scopeOf(subject), scopeLedSql("gate_scope", actor, "actor"));
    case "actor_leads_intake":
      return holdsFor(storedRow(subject), intakeLedSql("gate_row", actor, "actor"));
    case "actor_is_leader": {
      const leader = activePersonSql(actor, [], "actor", leaderRoleSql);
      return { sql: leader.sql, params: [...leader.params] };
    }
    case "actor_edits_intake": {
      const led = intakeLedSql("gate_row", actor, "actor");
      // Only a leader may send a project or a client, also an unchanged one.
      if (writtenValue(subject, "project_id") !== undefined || writtenValue(subject, "client_id") !== undefined) {
        return holdsFor(storedRow(subject), led);
      }
      const sees = activeMemberSeesProjectSql(actor, columnUser(`"gate_row"."project_id"`), "capturer");
      return holds(
        storedRow(subject),
        `(${led.sql} OR ("gate_row"."captured_by_user_id" = ? AND ("gate_row"."project_id" IS NULL OR ${sees.sql})))`,
        [...led.params, actorId, ...sees.params],
      );
    }
    case "actor_works_on_run":
    case "actor_manages_run": {
      const led = scopeLedSql("gate_run", actor, "actor");
      const person = `EXISTS (SELECT 1 FROM "workflow_run_step" AS "current_step" WHERE "current_step"."run_id" = "gate_run"."id"
        AND "current_step"."status" IN (${sqlWords(WORKFLOW_RUN_CURRENT_STEP_STATUSES)}) AND "current_step"."assignee_user_id" = ?) OR `;
      const works = condition.kind === "actor_works_on_run";
      return holds(runOf(subject), `(${works ? person : ""}"gate_run"."owner_user_id" = ? OR ${led.sql})`, [
        ...(works ? [actorId] : []),
        actorId,
        ...led.params,
      ]);
    }
    case "actor_decides_step":
      return stepJudgedBy(subject, actor, `${LISTED_APPROVER_SQL} AND "gate_step"."submitted_by_user_id" IS NOT "judge_person"."user_id"`);
    case "actor_skips_step":
      return stepJudgedBy(
        subject,
        actor,
        `(json_array_length("gate_text"."approver_roles_json") = 0
          OR (${LISTED_APPROVER_SQL} AND "gate_step"."assignee_user_id" <> "judge_person"."user_id"))`,
      );
    case "actor_moves_run": {
      const led = scopeLedSql("gate_run", actor, "actor");
      const reads = workflowReadableSql("gate_template", actor, "reader");
      return holds(
        runOf(subject),
        `${led.sql} AND EXISTS (SELECT 1 FROM "workflow" AS "gate_template" WHERE "gate_template"."id" = "gate_run"."workflow_id" AND ${reads.sql})`,
        [...led.params, ...reads.params],
      );
    }
    case "row_present":
      return "rowId" in subject ? holds(storedRow(subject), `"gate_row"."status" = 'active'`) : holds(clientOf(subject), "1 = 1");
    case "document_task_present":
    case "task_linkable": {
      const sees = activeMemberSeesProjectSql(actor, columnUser(`"gate_task"."project_id"`), "actor");
      const task = { sql: `FROM "task" AS "gate_task" WHERE "gate_task"."id" = ? AND ${sees.sql}`, params: [condition.taskId, ...sees.params] };
      if (condition.kind === "document_task_present") {
        return holds(
          task,
          `EXISTS (SELECT 1 FROM "document_task" AS "stored_link" WHERE "stored_link"."document_id" = ? AND "stored_link"."task_id" = "gate_task"."id")`,
          [rowIdOf(subject)],
        );
      }
      if (subject.table === "document") {
        return holds(task, "1 = 1");
      }
      if (writtenValue(subject, "task_id") !== condition.taskId) {
        throw new TypeError("task_linkable names another task than the request gets");
      }
      return holds(
        task,
        `"gate_task"."assignee_user_id" IS NOT NULL AND "gate_task"."status" <> 'canceled' AND EXISTS (SELECT 1
          FROM "intake_item" AS "accepted" WHERE "accepted"."id" = ? AND "accepted"."project_id" = "gate_task"."project_id")`,
        [rowIdOf(subject)],
      );
    }
    case "document_attachment_present":
      return {
        sql: `(EXISTS (SELECT 1 FROM "document_attachment" AS "stored_file" WHERE "stored_file"."id" = ? AND "stored_file"."document_id" = ?))`,
        params: [condition.attachmentId, rowIdOf(subject)],
      };
    case "document_base_revision_matches":
      return holds(storedRow(subject), `"gate_row"."current_revision" = ?`, [String(condition.baseRevision)]);
    case "workflow_version_is_latest": {
      // A run that starts, or the version an update moves it to.
      const written = "createValues" in subject ? subject.createValues : (subject.changes ?? {});
      const template =
        "createValues" in subject
          ? "?"
          : `(SELECT "own_run"."workflow_id" FROM "workflow_run" AS "own_run" WHERE "own_run"."id" = ?)`;
      const version = written.pinned_version;
      if (typeof version !== "number") {
        throw new TypeError("this condition needs a write that sets pinned_version");
      }
      return {
        sql: `(EXISTS (SELECT 1 FROM "workflow" AS "gate_template" WHERE "gate_template"."id" = ${template} AND "gate_template"."latest_version" = ?))`,
        params: ["createValues" in subject ? text(written.workflow_id) : subject.rowId, String(version)],
      };
    }
    case "scope_open":
      return holds(scopeOf(subject), `("gate_scope"."scope_type" <> 'project' OR ${projectIsOpen(`"gate_scope"."project_id"`)})`);
    case "intake_has_project":
      return holds(storedRow(subject), `"gate_row"."project_id" IS NOT NULL`);
    case "intake_project_open":
      if ("createValues" in subject) {
        const projectId = text(subject.createValues.project_id);
        return { sql: `(? IS NULL OR ${projectIsOpen("?")})`, params: [projectId, projectId] };
      }
      return holds(storedRow(subject), `("gate_row"."project_id" IS NULL OR ${projectIsOpen(`"gate_row"."project_id"`)})`);
    case "row_in_statuses":
      return holds(storedRow(subject), `"gate_row"."status" IN (SELECT "wanted"."value" FROM json_each(?) AS "wanted")`, [
        JSON.stringify(condition.statuses),
      ]);
    case "intake_editable": {
      const led = intakeLedSql("gate_row", actor, "actor");
      return holds(storedRow(subject), `("gate_row"."status" = 'captured' OR ("gate_row"."status" = 'triage' AND ${led.sql}))`, led.params);
    }
    case "intake_project_free":
      return holds(
        storedRow(subject),
        `NOT EXISTS (SELECT 1 FROM "scope_change" AS "own_change" WHERE "own_change"."intake_item_id" = "gate_row"."id")`,
      );
    case "run_accepts_work":
      if (subject.table === "workflow_run") {
        return holds(
          runOf(subject),
          `"gate_run"."status" = 'active' AND EXISTS (SELECT 1 FROM "workflow_run_step" AS "current_step"
            WHERE "current_step"."run_id" = "gate_run"."id" AND "current_step"."status" = 'active')`,
        );
      }
      return subject.table === "workflow_step_evidence"
        ? holds(
            stepOf(subject),
            `"gate_run"."status" = 'active' AND "gate_step"."status" = 'active' AND "gate_step"."attempt" = (
              SELECT "own_proof"."attempt" FROM "workflow_step_evidence" AS "own_proof" WHERE "own_proof"."id" = ?)`,
            [rowIdOf(subject)],
          )
        : holds(stepOf(subject), `"gate_run"."status" = 'active' AND "gate_step"."status" = 'active'`);
    case "not_archived":
      return archivedState(subject, false);
    case "is_archived":
      return archivedState(subject, true);
    case "document_publishable":
      return holds(
        storedRow(subject),
        `"gate_row"."current_revision" IS NOT "gate_row"."published_revision" AND EXISTS (SELECT 1 FROM "document_revision" AS "newest"
          WHERE "newest"."document_id" = "gate_row"."id" AND "newest"."revision" = "gate_row"."current_revision"
            AND trim("newest"."body_markdown", ${JS_WHITESPACE_SQL}) <> '')`,
      );
    case "workflow_publishable":
      return holds(storedRow(subject), `"gate_row"."draft_revision" IS NOT "gate_row"."published_draft_revision"`);
    case "below_document_limit":
      return holds(
        scopeOf(subject),
        `(SELECT COUNT(*) FROM "document" AS "counted" WHERE "counted"."archived_at" IS NULL
          AND ${sameScope("counted", "gate_scope")}${"rowId" in subject ? ` AND "counted"."id" <> "gate_scope"."id"` : ""}) < ${DOCUMENTS_PER_SCOPE_MAX}`,
      );
    case "no_open_child_documents":
      return holds(
        storedRow(subject),
        `NOT EXISTS (SELECT 1 FROM "document" AS "child" WHERE "child"."parent_document_id" = "gate_row"."id" AND "child"."archived_at" IS NULL)`,
      );
    case "step_evidence_present":
      return holds(stepOf(subject), PROOF_PRESENT_SQL);
    case "step_checklist_closed":
      return holds(stepOf(subject), `NOT ${OPEN_ITEM_SQL}`);
    case "scope_change_base_valid": {
      // The step must stand before the project step of an approval, which adds the next plan version.
      const valid = `(CASE WHEN "gate_project"."reporting_mode" = 'retainer' THEN "proposal"."base" IS NULL
          ELSE "proposal"."base" = (SELECT MAX("plan"."baseline_version") FROM "project_baseline" AS "plan"
            WHERE "plan"."project_id" = "gate_project"."id") END)`;
      if ("createValues" in subject) {
        const base = subject.createValues.base_baseline_version;
        return {
          sql: `(EXISTS (SELECT 1 FROM "project" AS "gate_project" INNER JOIN (SELECT CAST(? AS INTEGER) AS "base") AS "proposal"
            WHERE "gate_project"."id" = ? AND ${valid}))`,
          params: [typeof base === "number" ? String(base) : null, text(subject.createValues.project_id)],
        };
      }
      return {
        sql: `(EXISTS (SELECT 1 FROM (SELECT "own_change"."project_id", "own_change"."base_baseline_version" AS "base"
            FROM "scope_change" AS "own_change" WHERE "own_change"."id" = ?) AS "proposal"
          INNER JOIN "project" AS "gate_project" ON "gate_project"."id" = "proposal"."project_id" WHERE ${valid}))`,
        params: [subject.rowId],
      };
    }
    case "scope_members_eligible": {
      const reads = scopeReadableSql("gate_scope", columnUser(`"named"."value"`), "member");
      return holds(scopeOf(subject), `NOT EXISTS (SELECT 1 FROM json_each(?) AS "named" WHERE NOT ${reads.sql})`, [
        JSON.stringify(condition.userIds),
      ]);
    }
    case "document_place_valid":
      return documentPlaceValid(subject);
    case "target_project_led":
    case "target_project_open": {
      const projectId = requiredWrittenValue(subject, "project_id");
      if (projectId === null) {
        return { sql: "(1 = 1)", params: [] };
      }
      const scope = namedScopeSql("project", bound(projectId), "gate_scope");
      const source = { sql: `FROM ${scope.sql} WHERE 1 = 1`, params: [...scope.params] };
      return condition.kind === "target_project_led"
        ? holdsFor(source, scopeLedSql("gate_scope", actor, "actor"))
        : holds(source, projectIsOpen(`"gate_scope"."project_id"`));
    }
    case "publish_note_present": {
      const first = subject.table === "document" ? `"gate_row"."published_version" IS NULL` : `"gate_row"."latest_version" = 0`;
      return holds(storedRow(subject), condition.hasNote ? "1 = 1" : first);
    }
    case "client_name_free": {
      const written = writtenValue(subject, "name_normalized");
      const self = "rowId" in subject ? subject.rowId : null;
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM "client" AS "taken" WHERE "taken"."status" = 'active' AND "taken"."id" IS NOT ? AND "taken"."name_normalized" = ${
          written === undefined ? `(SELECT "own_client"."name_normalized" FROM "client" AS "own_client" WHERE "own_client"."id" = ?)` : "?"
        }))`,
        params: [self, written === undefined ? self : written],
      };
    }
    case "documents_linkable": {
      const reads = documentReadableSql("linked", actor, "actor");
      return {
        sql: `(NOT EXISTS (SELECT 1 FROM json_each(?) AS "named" WHERE NOT EXISTS (SELECT 1 FROM "document" AS "linked"
          WHERE "linked"."id" = "named"."value" AND ${reads.sql})))`,
        params: [JSON.stringify(condition.documentIds), ...reads.params],
      };
    }
    case "file_revision_linkable":
      return {
        sql: `(EXISTS (SELECT 1 FROM "file_revision" AS "own_revision" INNER JOIN "file_object" AS "own_file" ON "own_file"."id" = "own_revision"."file_object_id"
          WHERE "own_revision"."id" = ? AND "own_file"."created_by_user_id" = ? AND "own_file"."deleted_at" IS NULL))`,
        params: [condition.fileRevisionId, actorId],
      };
    case "client_linkable": {
      const clientId = requiredWrittenValue(subject, "client_id");
      return {
        sql: `(? IS NULL OR EXISTS (SELECT 1 FROM "client" AS "named_client" WHERE "named_client"."id" = ? AND "named_client"."status" = 'active'))`,
        params: [clientId, clientId],
      };
    }
    case "below_limit": {
      const rows = rowsOfList(condition.list, subject, actorId);
      return { sql: `((SELECT COUNT(*) FROM ${rows.sql}) < ${LIMITED_LISTS[condition.list].max})`, params: rows.params };
    }
  }
}
