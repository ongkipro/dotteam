import {
  ACTIVITY_PROJECT_RESOURCE_TYPES,
  ACTIVITY_RESOURCE_TYPES,
  ACTIVITY_VALUE_MAX_LENGTH,
  type ActivityItem,
  type ActivityListQuery,
} from "@dotteam/shared/contracts/activity";
import { EXPORT_SURFACES } from "@dotteam/shared/contracts/exports";
import { GITHUB_EVIDENCE_ATTACHED_ACTION } from "@dotteam/shared/contracts/github-evidence";
import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { wibEndOfDay, wibStartOfDay } from "@dotteam/shared";
import { sql, type SQL } from "drizzle-orm";
import { MAX_IDENTIFIER_LENGTH, isPlainRecord } from "../../db/guarded-columns";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { eventProjectSql } from "../jobs/outbox-dispatch";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Activity audit log read (TASK-124, `B05-L2-01`, `B05-L2-03`, AC-INT-12).
//
// Scope: the `owner` sees every event. A Director or CTO sees an event only
// when it belongs to a project record whose project they see now, decided in
// the page statement itself with the TASK-050 predicate, so a hidden event can
// neither fill a page nor move a cursor. `member.*` events stay the owner's
// even on a project row: a transfer made while a member is suspended or
// removed is member administration. Events of rooms and messages are the
// owner's too, and `message` events are listed only when the reader filters by
// that type, because one row per message would hide every other event (DEC-037).
// Documents, runs and requests without a project are the owner's as well, and a
// request is judged by the project it has now, never by the one in its payload.
//
// Content: a payload never leaves this module. `ACTIVITY_FIELDS` lists, per
// action, the fields a row may show; every other key, a value of another type
// than the listed one and any longer text is left out, and an action without
// an entry shows no field. Reasons, notes, comment and handover bodies, URLs,
// hashes and emails are in no entry. The payload of an action without fields
// is not even read. A document, workflow, client or request shows states,
// versions, dates and counts only, and no name while its module is off (`KP-R5`).

/** Cursor binding of the activity list (`api.pagination`). */
export const ACTIVITY_LIST_RESOURCE = "activity";
export const ACTIVITY_LIST_SORT = "occurred_at:desc,id:desc";

type Change = ActivityItem["changes"][number];
type Payload = Record<string, unknown>;
/** Display names of the persons and teams the listed payloads mention, by id. */
type Names = ReadonlyMap<string, string>;
/** The value of one field, or `undefined` when the payload has none that may be shown. */
type Read = (payload: Payload, names: Names) => unknown;
type Convert = (value: unknown, names: Names) => unknown;

const plain: Convert = (value) => value;
const flag: Convert = (value) => (value === 0 || value === 1 ? value === 1 : undefined);
/** The current name of a person or team id; an unknown id is not shown. */
const named: Convert = (value, names) => (typeof value === "string" ? names.get(value) : undefined);
const jsonList: Convert = (value) => (typeof value === "string" ? (JSON.parse(value) as unknown) : undefined);

function own(record: unknown, key: string): unknown {
  return isPlainRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A top-level key of an identity, file or GitHub evidence payload. */
function top(key: string): Read {
  return (payload) => own(payload, key);
}

/** A column the guarded write set on its root row. */
function column(name: string, convert: Convert = plain): Read {
  return (payload, names) => {
    const value = own(payload.values ?? payload.changes, name);
    return value === null ? null : convert(value, names);
  };
}

/** `column` of every `kind` statement on child `table`. */
function childValues(payload: Payload, kind: "insert" | "delete", table: string, name: string): unknown[] {
  return (Array.isArray(payload.children) ? (payload.children as unknown[]) : [])
    .filter((child) => own(child, "kind") === kind && own(child, "table") === table)
    .map((child) => own(own(child, kind === "insert" ? "values" : "where"), name));
}

/** A column of the first inserted `table` child. */
function child(table: string, name: string, convert: Convert = plain): Read {
  return (payload, names) => {
    const [value] = childValues(payload, "insert", table, name);
    return value === null ? null : convert(value, names);
  };
}

/** The names of the persons or teams in `table` children, or nothing when there is no such child. */
function childNames(kind: "insert" | "delete", table: string, name: string): Read {
  return (payload, names) => {
    const ids = childValues(payload, kind, table, name);
    return ids.length === 0 ? undefined : ids.map((id) => named(id, names)).filter((value) => value !== undefined);
  };
}

function childCount(kind: "insert" | "delete", table: string, name: string): Read {
  return (payload) => childValues(payload, kind, table, name).length;
}

type Fields = Readonly<Record<string, Read>>;

const NO_FIELDS: Fields = {};
const STATUS: Fields = { status: column("status") };
const TASK_FIELDS: Fields = {
  title: column("title"),
  priority: column("priority"),
  assignee: column("assignee_user_id", named),
  reviewer: column("reviewer_user_id", named),
  startDate: column("start_date"),
  dueDate: column("due_date"),
};
const CHECKLIST_FIELDS: Fields = {
  label: column("label"),
  required: column("required", flag),
  completedAt: column("completed_at"),
};
const BLOCKER_FIELDS: Fields = {
  owner: column("owner_user_id", named),
  followUpDate: column("follow_up_date"),
  required: column("required", flag),
  critical: column("critical", flag),
  status: column("status"),
};
const KPI_FIELDS: Fields = {
  name: column("name"),
  periodStart: column("period_start"),
  periodEnd: column("period_end"),
  targetValue: column("target_value"),
  actualValue: column("actual_value"),
  unit: column("unit"),
};
const HANDOVER_FIELDS: Fields = {
  title: column("title"),
  sendingTeam: column("sending_team_id", named),
  receivingTeam: column("receiving_team_id", named),
};
const HANDOVER_STATUS_FIELDS: Fields = { status: column("status"), custodyTeam: column("custody_team_id", named) };
const MEMBER_FIELDS: Fields = {
  role: column("role"),
  status: column("status"),
  /** The project step of a suspension or removal: the project's new owner. */
  owner: column("owner_user_id", named),
};
/** Run commands write the run and its steps under one action, so each row shows the columns it has. */
const RUN_FIELDS: Fields = {
  status: column("status"),
  attempt: column("attempt"),
  dueDate: column("due_on"),
  pausedAt: column("paused_at"),
  finishedAt: column("finished_at"),
};
const CLIENT_FIELDS: Fields = {
  status: column("status"),
  contractStartDate: column("contract_start_on"),
  contractEndDate: column("contract_end_on"),
};
const DECISION_FIELDS: Fields = { status: column("status"), decidedAt: column("decided_at") };
const ARCHIVED_AT: Fields = { archivedAt: column("archived_at") };
const FILE_FIELDS: Fields = {
  contentType: top("contentType"),
  byteSize: top("byteSize"),
  revisionNumber: top("revisionNumber"),
};

/** Every known action and the fields its rows may show (`B05-L2-03`). */
export const ACTIVITY_FIELDS: Readonly<Record<string, Fields>> = {
  "project.created": {
    name: column("name"),
    reportingMode: column("reporting_mode"),
    requiresOwnerApproval: column("requires_owner_approval", flag),
    owner: column("owner_user_id", named),
    startDate: column("start_date"),
    targetDate: column("target_date"),
    teams: childNames("insert", "project_team", "team_id"),
  },
  "project.lifecycle_changed": {
    fromLifecycle: child("project_lifecycle_event", "from_lifecycle"),
    lifecycle: column("lifecycle"),
    onHoldReviewDate: column("on_hold_review_date"),
  },
  "project.teams_changed": {
    addedTeams: childNames("insert", "project_team", "team_id"),
    removedTeams: childNames("delete", "project_team", "team_id"),
  },
  "project.baseline_created": {
    milestoneCount: childCount("insert", "project_baseline_milestone", "milestone_id"),
  },
  "project.health_overridden": { health: child("project_health_override", "health") },
  "project.publication_cadence_changed": { publicationCadenceDays: column("publication_cadence_days") },
  "project.owner_reassigned": { owner: column("owner_user_id", named) },
  // One archive also settles the project's client links, each with its own row.
  "project.archived": {
    archivedAt: column("archived_at"),
    status: column("status"),
    finalHandover: column("final_handover", flag),
    expiresAt: column("expires_at"),
  },
  "project.unarchived": { archivedAt: column("archived_at") },
  "milestone.verified": STATUS,
  "milestone.tasks_changed": {
    addedTaskCount: childCount("insert", "milestone_task", "task_id"),
    removedTaskCount: childCount("delete", "milestone_task", "task_id"),
  },
  "period_kpi.created": KPI_FIELDS,
  "period_kpi.updated": KPI_FIELDS,
  "task.created": TASK_FIELDS,
  "task.updated": TASK_FIELDS,
  "task.assigned": { assignee: column("assignee_user_id", named) },
  "task.transitioned": { fromStatus: child("task_activity", "from_status"), status: column("status") },
  "task.dependency_added": NO_FIELDS,
  "task.dependency_removed": NO_FIELDS,
  "task.checklist_item_deleted": NO_FIELDS,
  "task_checklist_item.created": CHECKLIST_FIELDS,
  "task_checklist_item.updated": CHECKLIST_FIELDS,
  "task_evidence.added": { kind: column("kind"), label: column("label") },
  // The resource is the evidence row, so the event belongs to its task's project.
  [GITHUB_EVIDENCE_ATTACHED_ACTION]: {
    repository: top("repoFullName"),
    externalId: top("externalId"),
    event: top("event"),
    sourceActor: top("sourceActor"),
    state: top("sourceState"),
  },
  "task_evidence.accepted": NO_FIELDS,
  "task_evidence.withdrawn": { withdrawnAt: column("withdrawn_at") },
  "blocker.raised": BLOCKER_FIELDS,
  "blocker.updated": BLOCKER_FIELDS,
  "blocker.resolved": BLOCKER_FIELDS,
  "comment.created": NO_FIELDS,
  "comment.assigned": { assignee: column("assignee_user_id", named) },
  "comment_assignment.acknowledged": STATUS,
  "comment_assignment.resolved": STATUS,
  "comment_assignment.reopened": STATUS,
  "update.created": NO_FIELDS,
  "update.edited": NO_FIELDS,
  "update.amended": NO_FIELDS,
  "update.posted": STATUS,
  "handover.created": HANDOVER_FIELDS,
  "handover.updated": HANDOVER_FIELDS,
  "handover.offered": HANDOVER_STATUS_FIELDS,
  "handover.changes_requested": HANDOVER_STATUS_FIELDS,
  "handover.acknowledged": HANDOVER_STATUS_FIELDS,
  "handover.closed": HANDOVER_STATUS_FIELDS,
  "handover.canceled": HANDOVER_STATUS_FIELDS,
  "client_journey.draft_created": NO_FIELDS,
  "client_journey.draft_saved": NO_FIELDS,
  "client_journey.published": NO_FIELDS,
  "client_journey.publication_withdrawn": NO_FIELDS,
  "client_journey.asset_withdrawn": NO_FIELDS,
  "client_journey.external_approval_recorded": {
    channel: child("client_external_approval", "channel"),
    approvedOnDate: child("client_external_approval", "approved_on_date"),
  },
  "share_link.created": { label: column("label"), expiresAt: column("expires_at") },
  "share_link.revoked": STATUS,
  "share_link.revoked_all": STATUS,
  "github_repo_mapping.created": {
    repository: column("repo_full_name"),
    events: column("allowed_events_json", jsonList),
  },
  "github_repo_mapping.revoked": STATUS,
  "github_mapping.secret_revealed": NO_FIELDS,
  // Owner-only from here on.
  "team.created": { name: column("name") },
  "team.renamed": { name: column("name") },
  "team.member_added": { addedMembers: childNames("insert", "team_membership", "user_id") },
  "team.member_removed": { removedMembers: childNames("delete", "team_membership", "user_id") },
  "member.role_changed": MEMBER_FIELDS,
  "member.suspended": MEMBER_FIELDS,
  "member.reinstated": MEMBER_FIELDS,
  "member.removed": MEMBER_FIELDS,
  "identity.invitation_created": { role: top("role"), expiresAt: top("expiresAt") },
  "identity.invitation_revoked": NO_FIELDS,
  "identity.invitation_accepted": { role: top("role") },
  "identity.recovery_issued": NO_FIELDS,
  "identity.recovery_used": NO_FIELDS,
  "identity.owner_bootstrapped": { role: top("role") },
  "identity.owner_break_glass": NO_FIELDS,
  "personal_access_token.created": {
    label: column("label"),
    person: column("user_id", named),
    transport: column("transport_scope"),
    scopes: column("scopes_json", jsonList),
    expiresAt: column("expires_at"),
  },
  "personal_access_token.revoked": STATUS,
  "checkin.submitted": { wibDate: column("wib_date") },
  "checkin.amended": NO_FIELDS,
  "file.attached": FILE_FIELDS,
  "file.revision_added": FILE_FIELDS,
  "file.tombstoned": NO_FIELDS,
  "conversation.created": { name: column("name"), kind: column("kind") },
  "conversation.renamed": { name: column("name") },
  "conversation.archived": { archivedAt: column("archived_at") },
  "conversation.oversight_read": NO_FIELDS,
  "message.sent": NO_FIELDS,
  // Batch 06 (`KP-R5`): states, versions, dates and counts, never a name, text or amount.
  "document.created": { revisionNumber: column("current_revision"), reviewDueDate: column("review_due_on") },
  "document.updated": { reviewDueDate: column("review_due_on") },
  "document.saved": { revisionNumber: column("current_revision") },
  "document.published": { publishedVersion: column("published_version"), revisionNumber: column("published_revision") },
  "document.restored": { publishedVersion: column("published_version"), revisionNumber: column("published_revision") },
  "document.archived": ARCHIVED_AT,
  "document.unarchived": ARCHIVED_AT,
  "document.task_linked": NO_FIELDS,
  "document.task_unlinked": NO_FIELDS,
  "document.attachment_added": NO_FIELDS,
  "document.attachment_removed": NO_FIELDS,
  "workflow.created": NO_FIELDS,
  "workflow.updated": { draftRevision: column("draft_revision") },
  "workflow.published": {
    publishedVersion: column("latest_version"),
    stepCount: child("workflow_version", "step_count"),
  },
  "workflow.archived": ARCHIVED_AT,
  "workflow.unarchived": ARCHIVED_AT,
  "workflow_run.started": {
    status: column("status"),
    workflowVersion: column("pinned_version"),
    stepCount: childCount("insert", "workflow_run_step", "step_key"),
  },
  "workflow_run.updated": NO_FIELDS,
  "workflow_run.paused": RUN_FIELDS,
  "workflow_run.resumed": RUN_FIELDS,
  "workflow_run.canceled": RUN_FIELDS,
  "workflow_run.migrated": { status: column("status"), workflowVersion: column("pinned_version") },
  "workflow_run.step_completed": RUN_FIELDS,
  "workflow_run.step_submitted": RUN_FIELDS,
  "workflow_run.step_approved": RUN_FIELDS,
  "workflow_run.step_returned": RUN_FIELDS,
  "workflow_run.step_failed": RUN_FIELDS,
  "workflow_run.step_retried": RUN_FIELDS,
  "workflow_run.step_skipped": RUN_FIELDS,
  "workflow_run.step_person_changed": NO_FIELDS,
  "workflow_run.step_checks_changed": NO_FIELDS,
  "workflow_run.step_evidence_added": { kind: child("workflow_step_evidence", "kind") },
  "workflow_run.step_evidence_withdrawn": { status: column("status"), withdrawnAt: column("withdrawn_at") },
  "intake_item.created": { kind: column("kind"), status: column("status") },
  "intake_item.updated": { kind: column("kind") },
  "intake_item.triage_started": STATUS,
  // The task that an accepted request creates carries this action too.
  "intake_item.accepted": DECISION_FIELDS,
  "intake_item.rejected": DECISION_FIELDS,
  "scope_change.proposed": { status: column("status"), scheduleImpactDays: column("schedule_impact_days") },
  "scope_change.approved": { ...DECISION_FIELDS, baselineVersion: column("approved_baseline_version") },
  "scope_change.rejected": DECISION_FIELDS,
  "project.client_changed": NO_FIELDS,
  "workspace_module.enabled": { enabled: column("enabled", flag) },
  "workspace_module.disabled": { enabled: column("enabled", flag) },
  "client.created": CLIENT_FIELDS,
  "client.updated": CLIENT_FIELDS,
  "client.archived": STATUS,
  "client.unarchived": STATUS,
  "client_contact.created": STATUS,
  "client_contact.updated": NO_FIELDS,
  "client_contact.removed": STATUS,
  "export.created": { rowCount: top("rowCount"), searchUsed: top("searchUsed") },
};

/** Actions whose payload the page statement may load at all. */
const ACTIONS_WITH_FIELDS = JSON.stringify(
  Object.keys(ACTIVITY_FIELDS).filter((action) => ACTIVITY_FIELDS[action] !== NO_FIELDS),
);

function isShortText(value: unknown): value is string {
  return typeof value === "string" && value.length <= ACTIVITY_VALUE_MAX_LENGTH;
}

/** Only the value shapes of the contract; anything else is left out, never shortened. */
function shownValue(value: unknown): Change["value"] | undefined {
  if (value === null || typeof value === "boolean" || isShortText(value)) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  return Array.isArray(value) && value.every(isShortText) ? value : undefined;
}

/** The allowed fields of one stored payload, in the order of `ACTIVITY_FIELDS`. */
export function activityChanges(action: string, payload: unknown, names: Names): Change[] {
  const fields = Object.hasOwn(ACTIVITY_FIELDS, action) ? ACTIVITY_FIELDS[action] : undefined;
  if (fields === undefined || !isPlainRecord(payload)) {
    return [];
  }
  return Object.entries(fields).flatMap(([field, read]) => {
    const value = shownValue(read(payload, names));
    return value === undefined ? [] : [{ field, value }];
  });
}

/** Every text of a payload short enough to be a person or team id. */
function mentionedIds(value: unknown): string[] {
  if (typeof value === "string") {
    return value.length <= MAX_IDENTIFIER_LENGTH ? [value] : [];
  }
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(mentionedIds) : [];
}

/** The types of a list without a type filter (DEC-037). */
const UNFILTERED_TYPES = JSON.stringify(ACTIVITY_RESOURCE_TYPES.filter((type) => type !== "message"));

const EVENT_TYPE = `"dispatch_event"."resource_type"`;
const EVENT_ID = `"dispatch_event"."resource_id"`;

/** `CASE` over the event's resource type; a type without an entry is NULL. */
function byResourceType(entries: readonly (readonly [type: string, expression: string | null])[]): SQL {
  const branches = entries.flatMap(([type, expression]) =>
    expression === null ? [] : [`WHEN '${type}' THEN ${expression}`],
  );
  return sql.raw(`CASE ${EVENT_TYPE} ${branches.join(" ")} END`);
}

function columnOf(table: string, expression: string): string {
  return `(SELECT ${expression} FROM "${table}" AS "labelled" WHERE "labelled"."id" = ${EVENT_ID})`;
}

/** `expression` over the run of the step whose id is `stepId`. */
function runOf(stepId: string, expression: string): string {
  return `(SELECT ${expression} FROM "workflow_run_step" AS "run_step"
    INNER JOIN "workflow_run" AS "run" ON "run"."id" = "run_step"."run_id" WHERE "run_step"."id" = ${stepId})`;
}

/**
 * The live project of a scoped record or request; NULL for a team, the
 * organization and a request without a project. The outbox checks these records
 * by their own right and not by a project, so they are not in its map.
 */
const SCOPED_EVENT_PROJECT: Readonly<Record<string, string>> = {
  document: columnOf("document", `"labelled"."project_id"`),
  workflow_run: columnOf("workflow_run", `"labelled"."project_id"`),
  workflow_run_step: runOf(EVENT_ID, `"run"."project_id"`),
  workflow_step_evidence: columnOf("workflow_step_evidence", runOf(`"labelled"."run_step_id"`, `"run"."project_id"`)),
  intake_item: columnOf("intake_item", `"labelled"."project_id"`),
  scope_change: columnOf("scope_change", `"labelled"."project_id"`),
};

/** The project of an event as one scalar SQL expression; `null` for a type whose events are the owner's. */
export function activityProjectSql(resourceType: string): string | null {
  return Object.hasOwn(SCOPED_EVENT_PROJECT, resourceType)
    ? (SCOPED_EVENT_PROJECT[resourceType] ?? null)
    : eventProjectSql(resourceType);
}

const EVENT_PROJECT_ID = byResourceType(ACTIVITY_PROJECT_RESOURCE_TYPES.map((type) => [type, activityProjectSql(type)]));

const EVENT_TASK_ID = byResourceType([
  ["task", EVENT_ID],
  ["task_checklist_item", columnOf("task_checklist_item", `"labelled"."task_id"`)],
  ["task_evidence", columnOf("task_evidence", `"labelled"."task_id"`)],
  ["blocker", columnOf("blocker", `"labelled"."task_id"`)],
  ["comment", columnOf("comment", `"labelled"."task_id"`)],
  [
    "comment_assignment",
    columnOf(
      "comment_assignment",
      `(SELECT "assigned"."task_id" FROM "comment" AS "assigned" WHERE "assigned"."id" = "labelled"."comment_id")`,
    ),
  ],
]);

/** `label` while `moduleId` is on, otherwise NULL. */
function whileOn(moduleId: ModuleRegistryId, label: string): string {
  return `CASE WHEN EXISTS (SELECT 1 FROM "workspace_module" AS "label_module"
    WHERE "label_module"."id" = '${moduleId}' AND "label_module"."enabled" = 1) THEN ${label} END`;
}

/** An export has no row of its own: its surface stands in the event. */
const EXPORT_SURFACE_NAMES = { projects: "Projects" } as const satisfies Record<(typeof EXPORT_SURFACES)[number], string>;
const EXPORT_LABEL = `CASE json_extract("dispatch_event"."payload_json", '$.surface') ${EXPORT_SURFACES.map(
  (surface) => `WHEN '${surface}' THEN '${EXPORT_SURFACE_NAMES[surface]}'`,
).join(" ")} END`;

/** Current title or name. An invitation has none, because its only name is an email address. */
const EVENT_LABEL = byResourceType([
  ["project", columnOf("project", `"labelled"."name"`)],
  ["milestone", columnOf("milestone", `"labelled"."name"`)],
  ["project_period_kpi", columnOf("project_period_kpi", `"labelled"."name"`)],
  ["task", columnOf("task", `"labelled"."title"`)],
  ["task_checklist_item", columnOf("task_checklist_item", `"labelled"."label"`)],
  ["task_evidence", columnOf("task_evidence", `NULLIF("labelled"."label", '')`)],
  ["handover", columnOf("handover", `"labelled"."title"`)],
  ["share_link", columnOf("share_link", `"labelled"."label"`)],
  ["github_repo_mapping", columnOf("github_repo_mapping", `"labelled"."repo_full_name"`)],
  ["team", columnOf("team", `"labelled"."name"`)],
  [
    "member",
    columnOf(
      "member",
      `(SELECT NULLIF("person"."name", '') FROM "user" AS "person" WHERE "person"."id" = "labelled"."user_id")`,
    ),
  ],
  ["user", columnOf("user", `NULLIF("labelled"."name", '')`)],
  ["personal_access_token", columnOf("personal_access_token", `"labelled"."label"`)],
  // The channel name; a project discussion has none, and a message never has one.
  ["conversation", columnOf("conversation", `"labelled"."name"`)],
  ["document", whileOn("knowledge", columnOf("document", `"labelled"."title"`))],
  ["workflow", whileOn("workflows", columnOf("workflow", `"labelled"."name"`))],
  ["workflow_run", whileOn("workflows", columnOf("workflow_run", `"labelled"."name"`))],
  [
    "workflow_run_step",
    whileOn(
      "workflows",
      columnOf(
        "workflow_run_step",
        `(SELECT "pinned"."title" FROM "workflow_version_step" AS "pinned" WHERE "pinned"."id" = "labelled"."version_step_id")`,
      ),
    ),
  ],
  ["workflow_step_evidence", whileOn("workflows", columnOf("workflow_step_evidence", `NULLIF("labelled"."label", '')`))],
  ["client", whileOn("clients", columnOf("client", `"labelled"."name"`))],
  // The client's name: a contact is personal data, and a removed one has no name left.
  [
    "client_contact",
    whileOn(
      "clients",
      columnOf(
        "client_contact",
        `(SELECT "employer"."name" FROM "client" AS "employer" WHERE "employer"."id" = "labelled"."client_id")`,
      ),
    ),
  ],
  ["intake_item", whileOn("requests", columnOf("intake_item", `"labelled"."title"`))],
  // A scope change is named by its request.
  [
    "scope_change",
    whileOn(
      "requests",
      columnOf(
        "scope_change",
        `(SELECT "requested"."title" FROM "intake_item" AS "requested" WHERE "requested"."id" = "labelled"."intake_item_id")`,
      ),
    ),
  ],
  ["workspace_module", columnOf("workspace_module", `"labelled"."id"`)],
  ["export", EXPORT_LABEL],
]);

interface ActivityRow {
  id: string;
  occurredAt: string;
  actorId: string;
  actorName: string;
  transport: ActivityItem["transport"];
  action: string;
  resourceType: ActivityItem["resource"]["type"];
  resourceId: string;
  resourceVersion: number;
  mutationId: string;
  label: string | null;
  projectId: string | null;
  projectName: string | null;
  taskId: string | null;
  taskTitle: string | null;
  payloadJson: string | null;
}

export interface ActivityPageInput {
  query: ActivityListQuery;
  /** Position after the previous page's last row; `sortValue` is its `occurredAt`. */
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/**
 * The page statement. The inner page sorts ids only, so no payload enters the
 * sorter; labels and payloads are read for the rows of the page.
 */
export function activityPageSql(scope: ActorScope, { query, after, fetchLimit }: ActivityPageInput): SQL {
  const event = sql.raw(`"dispatch_event"`);
  const conditions: SQL[] = [
    query.resourceType === undefined
      ? sql`${event}."resource_type" IN (SELECT "value" FROM json_each(${UNFILTERED_TYPES}))`
      : sql`${event}."resource_type" = ${query.resourceType}`,
  ];
  if (scope.role !== "owner") {
    conditions.push(
      sql`${event}."action" NOT GLOB 'member.*'`,
      sql`${EVENT_PROJECT_ID} IN (SELECT "id" FROM "visible_project")`,
    );
  }
  if (query.transport !== undefined) {
    conditions.push(sql`${event}."transport" = ${query.transport}`);
  }
  if (query.from !== undefined) {
    conditions.push(sql`${event}."occurred_at" >= ${wibStartOfDay(query.from)}`);
  }
  if (query.to !== undefined) {
    conditions.push(sql`${event}."occurred_at" < ${wibEndOfDay(query.to)}`);
  }
  if (after !== null) {
    conditions.push(sql`(${event}."occurred_at", ${event}."id") < (${after.sortValue}, ${after.id})`);
  }
  return sql`WITH "visible_project" AS MATERIALIZED (SELECT "project"."id" FROM "project" WHERE ${projectVisibility(scope)}),
    "page" AS MATERIALIZED (
      SELECT ${event}."id" FROM "audit_event" AS ${event}
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY ${event}."occurred_at" DESC, ${event}."id" DESC LIMIT ${fetchLimit}),
    "listed" AS MATERIALIZED (
      SELECT ${event}.*, ${EVENT_LABEL} AS "label", ${EVENT_PROJECT_ID} AS "project_id", ${EVENT_TASK_ID} AS "task_id"
      FROM "page" INNER JOIN "audit_event" AS ${event} ON ${event}."id" = "page"."id")
    SELECT "listed"."id", "listed"."occurred_at" AS "occurredAt", "listed"."actor_id" AS "actorId",
      "actor"."name" AS "actorName", "listed"."transport", "listed"."action",
      "listed"."resource_type" AS "resourceType", "listed"."resource_id" AS "resourceId",
      "listed"."resource_version" AS "resourceVersion", "listed"."mutation_id" AS "mutationId", "listed"."label",
      "event_project"."id" AS "projectId", "event_project"."name" AS "projectName",
      "event_task"."id" AS "taskId", "event_task"."title" AS "taskTitle",
      CASE WHEN "listed"."action" IN (SELECT "value" FROM json_each(${ACTIONS_WITH_FIELDS}))
        THEN "listed"."payload_json" END AS "payloadJson"
    FROM "listed"
    INNER JOIN "user" AS "actor" ON "actor"."id" = "listed"."actor_id"
    LEFT JOIN "project" AS "event_project" ON "event_project"."id" = "listed"."project_id"
    LEFT JOIN "task" AS "event_task" ON "event_task"."id" = "listed"."task_id"
    ORDER BY "listed"."occurred_at" DESC, "listed"."id" DESC`;
}

async function readNames(d1: D1Database, ids: readonly string[]): Promise<Names> {
  if (ids.length === 0) {
    return new Map();
  }
  const list = JSON.stringify(ids);
  const [rows] = await readScopedRows<[{ id: string; name: string }[]]>(d1, [
    sql`SELECT "id", "name" FROM "user" WHERE "id" IN (SELECT "value" FROM json_each(${list}))
      UNION ALL SELECT "id", "name" FROM "team" WHERE "id" IN (SELECT "value" FROM json_each(${list}))`,
  ]);
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * Up to `fetchLimit` events `scope` may see, newest first. The caller must
 * have refused a role without the activity log.
 */
export async function listActivity(d1: D1Database, scope: ActorScope, input: ActivityPageInput): Promise<ActivityItem[]> {
  const [rows] = await readScopedRows<[ActivityRow[]]>(d1, [activityPageSql(scope, input)]);
  const payloads = rows.map((row) => (row.payloadJson === null ? null : (JSON.parse(row.payloadJson) as unknown)));
  const names = await readNames(d1, [...new Set(payloads.flatMap(mentionedIds))]);
  return rows.map((row, index) => ({
    id: row.id,
    occurredAt: row.occurredAt,
    actor: { id: row.actorId, name: row.actorName },
    transport: row.transport,
    action: row.action,
    resource: { type: row.resourceType, id: row.resourceId, label: row.label, version: row.resourceVersion },
    project: row.projectId === null ? null : { id: row.projectId, name: row.projectName ?? "" },
    task: row.taskId === null ? null : { id: row.taskId, title: row.taskTitle ?? "" },
    mutationId: row.mutationId,
    changes: activityChanges(row.action, payloads[index], names),
  }));
}
