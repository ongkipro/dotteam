import type { OrgRole } from "@dotteam/shared";
import type { ResourceScopeLabel, ResourceScopeType } from "@dotteam/shared/contracts/resource-scope";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import type {
  WorkflowRunCheck,
  WorkflowRunDetail,
  WorkflowRunEvent,
  WorkflowRunEventKind,
  WorkflowRunEvidence,
  WorkflowRunStepDetail,
} from "@dotteam/shared/contracts/workflow-runs";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { openProjectSql } from "../permissions/conversation-access-sql";
import { visibilitySqlToDrizzle, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import { scopeLedSql, scopeReadableSql, workflowReadableSql } from "../permissions/scope-visibility-sql";
import { isProjectClosed, runActions, stepActions } from "./run-actions";
import {
  openDocumentsOf,
  openDocumentsSql,
  versionStepView,
  type OpenDocumentRow,
  type OpenDocuments,
  type VersionStepRow,
} from "./template-steps";

// Workflow run reads (TASK-140, `api.workflow-runs`, AC-10, `KP-R1`, `KP-R3`,
// `KP-R4`): one run with the texts its steps pinned, the proof and ticks of
// every attempt, and its history. Every reader of the scope gets the same run;
// what differs is the template, a linked document and the allowed actions. Each
// read is one D1 batch whose first statement decides access.

const bound = (value: string): RenderedVisibilitySql => ({ sql: "?", params: [value] });
const column = (name: string): RenderedVisibilitySql => ({ sql: name, params: [] });

/** `userId`, a value or a column, is active and reads the scope of `"run"` now, so they can act on it (`KP-R4`). */
const canActSql = (user: RenderedVisibilitySql, prefix: string): SQL =>
  visibilitySqlToDrizzle(scopeReadableSql("run", user, prefix));

export interface RunRow {
  id: string;
  version: number;
  status: WorkflowRunDetail["status"];
  scope_type: ResourceScopeType;
  project_id: string | null;
  project_name: string | null;
  project_open: number | null;
  team_id: string | null;
  team_name: string | null;
  workflow_id: string;
  workflow_name: string;
  pinned_version: number;
  step_count: number;
  latest_version: number;
  template_readable: number;
  name: string;
  owner_id: string;
  owner_name: string;
  owner_can_act: number;
  starter_id: string;
  starter_name: string;
  paused_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  actor_role: OrgRole;
  actor_leads: number;
}

export interface RunStepRow extends VersionStepRow {
  id: string;
  version: number;
  position: number;
  status: WorkflowRunStepDetail["status"];
  /** The pinned version has a step with this key. */
  in_pinned: number;
  attempt: number;
  assignee_id: string;
  assignee_name: string;
  assignee_can_act: number;
  activated_at: string | null;
  due_on: string | null;
  submitter_id: string | null;
  submitter_name: string | null;
  submitted_at: string | null;
  finisher_id: string | null;
  finisher_name: string | null;
  finished_at: string | null;
  approver_id: string | null;
  approver_name: string | null;
  skip_reason: string | null;
}

export interface RunEvidenceRow {
  id: string;
  run_step_id: string;
  version: number;
  attempt: number;
  kind: "file_revision" | "external_url";
  url: string | null;
  label: string;
  status: "active" | "withdrawn";
  added_by_id: string;
  added_by_name: string;
  created_at: string;
  withdrawn_at: string | null;
  file_id: string | null;
  revision_id: string | null;
  revision_number: number | null;
  original_filename: string | null;
  content_type: string | null;
  byte_size: number | null;
  file_deleted: number;
}

export interface RunCheckRow {
  run_step_id: string;
  attempt: number;
  item_key: string;
  checked_by_id: string;
  checked_by_name: string;
  checked_at: string;
}

/** The rows of one run in one snapshot: what a reader gets and what a command is planned from. */
export interface RunRows {
  run: RunRow;
  steps: RunStepRow[];
  evidence: RunEvidenceRow[];
  checks: RunCheckRow[];
  documents: OpenDocuments;
}

/** The run as `actorId` can read it now; `null` when it is absent or hidden. */
export async function readRunRows(d1: D1Database, actorId: string, runId: string): Promise<RunRows | null> {
  const actor = bound(actorId);
  const [[run], steps, evidence, checks, documents] = await readScopedRows<
    [RunRow[], RunStepRow[], RunEvidenceRow[], RunCheckRow[], OpenDocumentRow[]]
  >(d1, [
    sql`SELECT "run"."id", "run"."version", "run"."status", "run"."scope_type", "run"."project_id", "run"."team_id",
        "own_project"."name" AS "project_name", ${sql.raw(openProjectSql("own_project"))} AS "project_open", "own_team"."name" AS "team_name",
        "run"."workflow_id", "pinned"."name" AS "workflow_name", "run"."pinned_version", "pinned"."step_count",
        "template"."latest_version", ${visibilitySqlToDrizzle(workflowReadableSql("template", actor, "opener"))} AS "template_readable",
        "run"."name", "run"."owner_user_id" AS "owner_id", "run_owner"."name" AS "owner_name",
        ${canActSql(column(`"run"."owner_user_id"`), "able")} AS "owner_can_act",
        "run"."started_by_user_id" AS "starter_id", "starter"."name" AS "starter_name",
        "run"."paused_at", "run"."finished_at", "run"."created_at", "run"."updated_at", "acting"."role" AS "actor_role",
        ${visibilitySqlToDrizzle(scopeLedSql("run", actor, "leader"))} AS "actor_leads"
      FROM "workflow_run" AS "run"
      INNER JOIN "workflow" AS "template" ON "template"."id" = "run"."workflow_id"
      INNER JOIN "workflow_version" AS "pinned" ON "pinned"."workflow_id" = "run"."workflow_id" AND "pinned"."version" = "run"."pinned_version"
      INNER JOIN "user" AS "run_owner" ON "run_owner"."id" = "run"."owner_user_id"
      INNER JOIN "user" AS "starter" ON "starter"."id" = "run"."started_by_user_id"
      INNER JOIN "member" AS "acting" ON "acting"."user_id" = ${actorId}
      LEFT JOIN "project" AS "own_project" ON "own_project"."id" = "run"."project_id"
      LEFT JOIN "team" AS "own_team" ON "own_team"."id" = "run"."team_id"
      WHERE "run"."id" = ${runId} AND ${canActSql(actor, "reader")}`,
    sql`SELECT "step"."id", "step"."version", "step"."position", "step"."status", "step"."attempt",
        "text"."step_key", "text"."title", "text"."instructions", "text"."expected_output", "text"."evidence_rule",
        "text"."checklist_json", "text"."approver_roles_json", "text"."due_in_days", "text"."doc_id",
        EXISTS (SELECT 1 FROM "workflow_version_step" AS "kept" WHERE "kept"."workflow_id" = "run"."workflow_id"
          AND "kept"."version" = "run"."pinned_version" AND "kept"."step_key" = "step"."step_key") AS "in_pinned",
        "step"."assignee_user_id" AS "assignee_id", "assignee"."name" AS "assignee_name",
        ${canActSql(column(`"step"."assignee_user_id"`), "able")} AS "assignee_can_act",
        "step"."activated_at", "step"."due_on",
        "step"."submitted_by_user_id" AS "submitter_id", "submitter"."name" AS "submitter_name", "step"."submitted_at",
        "step"."finished_by_user_id" AS "finisher_id", "finisher"."name" AS "finisher_name", "step"."finished_at",
        "step"."approved_by_user_id" AS "approver_id", "approver"."name" AS "approver_name", "step"."skip_reason"
      FROM "workflow_run_step" AS "step"
      INNER JOIN "workflow_run" AS "run" ON "run"."id" = "step"."run_id"
      INNER JOIN "workflow_version_step" AS "text" ON "text"."id" = "step"."version_step_id"
      INNER JOIN "user" AS "assignee" ON "assignee"."id" = "step"."assignee_user_id"
      LEFT JOIN "user" AS "submitter" ON "submitter"."id" = "step"."submitted_by_user_id"
      LEFT JOIN "user" AS "finisher" ON "finisher"."id" = "step"."finished_by_user_id"
      LEFT JOIN "user" AS "approver" ON "approver"."id" = "step"."approved_by_user_id"
      WHERE "step"."run_id" = ${runId} ORDER BY "step"."position", "step"."rowid"`,
    sql`SELECT "proof"."id", "proof"."run_step_id", "proof"."version", "proof"."attempt", "proof"."kind", "proof"."url",
        "proof"."label", "proof"."status", "proof"."added_by_user_id" AS "added_by_id", "adder"."name" AS "added_by_name",
        "proof"."created_at", "proof"."withdrawn_at",
        "file"."id" AS "file_id", "revision"."id" AS "revision_id", "revision"."revision_number", "revision"."original_filename",
        "revision"."content_type", "revision"."byte_size", "file"."deleted_at" IS NOT NULL AS "file_deleted"
      FROM "workflow_step_evidence" AS "proof"
      INNER JOIN "workflow_run_step" AS "step" ON "step"."id" = "proof"."run_step_id"
      INNER JOIN "user" AS "adder" ON "adder"."id" = "proof"."added_by_user_id"
      LEFT JOIN "file_revision" AS "revision" ON "revision"."id" = "proof"."file_revision_id"
      LEFT JOIN "file_object" AS "file" ON "file"."id" = "revision"."file_object_id"
      WHERE "step"."run_id" = ${runId} ORDER BY "proof"."rowid"`,
    sql`SELECT "tick"."run_step_id", "tick"."attempt", "tick"."item_key", "tick"."checked_by_user_id" AS "checked_by_id",
        "checker"."name" AS "checked_by_name", "tick"."checked_at"
      FROM "workflow_run_step_check" AS "tick"
      INNER JOIN "workflow_run_step" AS "step" ON "step"."id" = "tick"."run_step_id"
      INNER JOIN "user" AS "checker" ON "checker"."id" = "tick"."checked_by_user_id"
      WHERE "step"."run_id" = ${runId} ORDER BY "tick"."attempt", "tick"."rowid"`,
    openDocumentsSql(
      actorId,
      sql`SELECT "linking"."doc_id" FROM "workflow_run_step" AS "step"
        INNER JOIN "workflow_version_step" AS "linking" ON "linking"."id" = "step"."version_step_id" WHERE "step"."run_id" = ${runId}`,
    ),
  ]);
  return run === undefined ? null : { run, steps, evidence, checks, documents: openDocumentsOf(documents) };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function scopeLabel(run: RunRow): ResourceScopeLabel {
  switch (run.scope_type) {
    case "project":
      return { scopeType: "project", project: { id: run.project_id ?? "", name: run.project_name ?? "" } };
    case "team":
      return { scopeType: "team", team: { id: run.team_id ?? "", name: run.team_name ?? "" } };
    case "organization":
      return { scopeType: "organization" };
  }
}

const person = (id: string | null, name: string | null): TaskPerson | null => (id === null ? null : { id, name: name ?? "" });

function evidenceView(row: RunEvidenceRow): WorkflowRunEvidence {
  const shared = {
    id: row.id,
    attempt: row.attempt,
    label: row.label,
    addedBy: { id: row.added_by_id, name: row.added_by_name },
    createdAt: row.created_at,
    withdrawnAt: row.withdrawn_at,
  };
  return row.kind === "external_url"
    ? { ...shared, kind: "external_url", url: row.url ?? "" }
    : {
        ...shared,
        kind: "file_revision",
        file: {
          fileId: row.file_id ?? "",
          revisionId: row.revision_id ?? "",
          revisionNumber: row.revision_number ?? 0,
          filename: row.original_filename ?? "",
          contentType: row.content_type ?? "",
          byteSize: row.byte_size ?? 0,
          deleted: row.file_deleted === 1,
        },
      };
}

const checkView = (row: RunCheckRow): WorkflowRunCheck => ({
  attempt: row.attempt,
  itemKey: row.item_key,
  checkedBy: { id: row.checked_by_id, name: row.checked_by_name },
  checkedAt: row.checked_at,
});

const OPEN_STEP_STATUSES: readonly string[] = ["pending", "active", "in_review", "failed"];

function runDetail(actorId: string, rows: RunRows): WorkflowRunDetail {
  const { run, steps, evidence, checks, documents } = rows;
  const projectClosed = isProjectClosed(rows);
  // Nobody can be named any more once the run ended or its project closed.
  const takesPeople = !projectClosed && run.status !== "completed" && run.status !== "canceled";
  return {
    id: run.id,
    name: run.name,
    scope: scopeLabel(run),
    projectClosed,
    status: run.status,
    workflow: { id: run.template_readable === 1 ? run.workflow_id : null, name: run.workflow_name, version: run.pinned_version },
    owner: { id: run.owner_id, name: run.owner_name },
    needsReassignment: takesPeople && run.owner_can_act === 0,
    stepCount: run.step_count,
    updatedAt: run.updated_at,
    newerVersion: run.template_readable === 1 && run.latest_version > run.pinned_version ? run.latest_version : null,
    startedBy: { id: run.starter_id, name: run.starter_name },
    startedAt: run.created_at,
    pausedAt: run.paused_at,
    finishedAt: run.finished_at,
    steps: steps.map((step) => ({
      ...versionStepView(step, documents),
      id: step.id,
      position: step.position,
      status: step.status,
      setAside: step.status === "superseded" || step.in_pinned === 0,
      attempt: step.attempt,
      assignee: { id: step.assignee_id, name: step.assignee_name },
      needsReassignment: takesPeople && step.assignee_can_act === 0 && OPEN_STEP_STATUSES.includes(step.status),
      activatedAt: step.activated_at,
      dueOn: step.due_on,
      submittedBy: person(step.submitter_id, step.submitter_name),
      submittedAt: step.submitted_at,
      finishedBy: person(step.finisher_id, step.finisher_name),
      finishedAt: step.finished_at,
      approvedBy: person(step.approver_id, step.approver_name),
      skipReason: step.skip_reason,
      evidence: evidence.filter((proof) => proof.run_step_id === step.id).map(evidenceView),
      checks: checks.filter((tick) => tick.run_step_id === step.id).map(checkView),
      allowedActions: stepActions(actorId, rows, step),
    })),
    allowedActions: runActions(actorId, rows),
    version: run.version,
  };
}

/** The run as `actorId` may see it now; `null` when it is absent or hidden. */
export async function readRun(d1: D1Database, actorId: string, runId: string): Promise<WorkflowRunDetail | null> {
  const rows = await readRunRows(d1, actorId, runId);
  return rows === null ? null : runDetail(actorId, rows);
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/** Cursor binding of the history (`api.pagination`). */
export const RUN_EVENTS_RESOURCE = "workflow-run-events";
export const RUN_EVENTS_SORT = "created_at:desc,rowid:desc";

interface EventRow {
  id: string;
  kind: WorkflowRunEventKind;
  actor_id: string;
  actor_name: string;
  run_step_id: string | null;
  step_title: string | null;
  reason: string | null;
  from_version: number | null;
  to_version: number | null;
  created_at: string;
}

export interface RunEventsPage {
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/**
 * Up to `fetchLimit` events of a run after `after`, newest first; `null` when
 * `actorId` cannot read the run. A time has whole seconds and an id is random,
 * so events of one second follow the `rowid` of this insert-only table.
 */
export async function listRunEvents(
  d1: D1Database,
  actorId: string,
  runId: string,
  { after, fetchLimit }: RunEventsPage,
): Promise<WorkflowRunEvent[] | null> {
  const older =
    after === null
      ? sql``
      : sql`AND ("event"."created_at", "event"."rowid") < (${after.sortValue}, (SELECT "last"."rowid" FROM "workflow_run_event" AS "last" WHERE "last"."id" = ${after.id}))`;
  const [probe, rows] = await readScopedRows<[unknown[], EventRow[]]>(d1, [
    sql`SELECT 1 AS "readable" FROM "workflow_run" AS "run" WHERE "run"."id" = ${runId} AND ${canActSql(bound(actorId), "reader")}`,
    sql`SELECT "event"."id", "event"."kind", "event"."actor_user_id" AS "actor_id", "actor"."name" AS "actor_name",
        "event"."run_step_id", "text"."title" AS "step_title", "event"."reason", "event"."from_version", "event"."to_version", "event"."created_at"
      FROM "workflow_run_event" AS "event"
      INNER JOIN "user" AS "actor" ON "actor"."id" = "event"."actor_user_id"
      LEFT JOIN "workflow_run_step" AS "step" ON "step"."id" = "event"."run_step_id"
      LEFT JOIN "workflow_version_step" AS "text" ON "text"."id" = "step"."version_step_id"
      WHERE "event"."run_id" = ${runId} ${older}
      ORDER BY "event"."created_at" DESC, "event"."rowid" DESC LIMIT ${fetchLimit}`,
  ]);
  if (probe.length === 0) {
    return null;
  }
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    actor: { id: row.actor_id, name: row.actor_name },
    step: row.run_step_id === null ? null : { id: row.run_step_id, title: row.step_title ?? "" },
    reason: row.reason,
    fromVersion: row.from_version,
    toVersion: row.to_version,
    createdAt: row.created_at,
  }));
}
