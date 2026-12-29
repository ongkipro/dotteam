import { activationDueDate, epochMsToInstant } from "@dotteam/shared";
import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  WORKFLOW_RUN_REJECTION_REASONS,
  workflowRunCreateRequestSchema,
  workflowRunUpdateRequestSchema,
  type WorkflowRunCommandResponse,
  type WorkflowRunCreateRequest,
  type WorkflowRunEventKind,
  type WorkflowRunRejectionReason,
} from "@dotteam/shared/contracts/workflow-runs";
import { sql } from "drizzle-orm";
import { MAX_IDENTIFIER_LENGTH, type GuardedChildStatement } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { readScopedRows } from "../coordination/scoped-statements";
import {
  prepareGuardedComposite,
  prepareGuardedCreate,
  type AnyGuardedUpdateCommandStep,
  type GuardedMutationFailure,
  type GuardedUpdateCommandStep,
} from "../guarded-mutation";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import { namedScopeSql, scopeReadableSql } from "../permissions/scope-visibility-sql";
import {
  addFieldError,
  emptyFieldErrors,
  fieldError,
  parseCommandRequest,
  type ParsedCommandRequest,
} from "../updates/update-request";
import { readRun, readRunRows, type RunRows } from "./run-read";

// Workflow run commands (TASK-140, `domain.workflow-run-commands`, FR-08,
// AC-10, AC-INT-03, AC-INT-04, DEC-023, DEC-028): starting a run, its name and
// its owner, and the one path every later command takes. A start is one guarded
// create with all its steps. Any other command is one guarded composite: the
// rows it changes first and the run last, whose version therefore protects
// steps, proof and ticks. The guard decides access, right, receipt, version and
// state in the order of `KP-R2` and again inside the batch. The commands of a
// step are in `run-step-commands.ts`.

export const WORKFLOW_RUN_OPERATIONS = {
  started: "workflow_run.started",
  updated: "workflow_run.updated",
  stepCompleted: "workflow_run.step_completed",
  stepSubmitted: "workflow_run.step_submitted",
  checksChanged: "workflow_run.step_checks_changed",
  evidenceAdded: "workflow_run.step_evidence_added",
  evidenceWithdrawn: "workflow_run.step_evidence_withdrawn",
} as const;

export const RUN_SCOPE_NOT_FOUND_MESSAGE = "Choose a project or team you can see, or the whole company.";
export const RUN_WORKFLOW_NOT_USABLE_MESSAGE = "Choose a workflow that can start here.";
export const RUN_PERSON_NOT_ELIGIBLE_MESSAGE = "Choose an active person who can see this work.";
export const RUN_STEP_UNKNOWN_MESSAGE = "This version has no such step.";
export const RUN_FILE_NOT_LINKABLE_MESSAGE = "Choose a file you uploaded that is not deleted.";
export const RUN_EVIDENCE_LIMIT_MESSAGE = "This step has as much proof as it can take. Withdraw one first.";

export interface WorkflowRunCreateCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface WorkflowRunCommand extends WorkflowRunCreateCommand {
  /** The run id of the path. */
  runId: string;
}

export type WorkflowRunRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: WorkflowRunRejectionReason };
export type WorkflowRunOutcome = WorkflowRunCommandResponse | WorkflowRunRefusal;

export const invalid = (fieldErrors: FieldErrors): WorkflowRunRefusal => ({ ok: false, code: "VALIDATION_FAILED", fieldErrors });
export const rejected = (reason: keyof typeof WORKFLOW_RUN_REJECTION_REASONS): WorkflowRunRefusal => ({
  ok: false,
  code: "TRANSITION_REJECTED",
  reason: WORKFLOW_RUN_REJECTION_REASONS[reason],
});
export const NOT_FOUND: WorkflowRunRefusal = { ok: false, code: "NOT_FOUND" };
const VERSION_CONFLICT: WorkflowRunRefusal = { ok: false, code: "VERSION_CONFLICT" };
/** A hidden and an absent project or team alike. */
const scopeNotFound = () => invalid(fieldError("scope", RUN_SCOPE_NOT_FOUND_MESSAGE));

/** The schema counts characters, the guard UTF-16 units; no stored id is longer, so a longer one becomes an id of nothing. */
export const guardId = (id: string): string => (id.length > MAX_IDENTIFIER_LENGTH ? crypto.randomUUID() : id);

/** The answer of `KP-R2` to a refused write of a run. */
function refusalOf(failure: GuardedMutationFailure): WorkflowRunRefusal {
  switch (failure.code) {
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "VERSION_CONFLICT":
      return { ok: false, code: failure.code };
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: failure.code,
        reason: failure.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "PRECONDITION_FAILED":
      switch (failure.condition) {
        case "actor_reads_scope":
          return NOT_FOUND;
        case "workflow_usable_in_scope":
          return invalid(fieldError("workflowId", RUN_WORKFLOW_NOT_USABLE_MESSAGE));
        case "actor_leads_scope":
        case "actor_manages_run":
        case "actor_works_on_run":
          return { ok: false, code: "FORBIDDEN" };
        case "workflow_version_is_latest":
          return VERSION_CONFLICT;
        case "scope_open":
          return rejected("projectClosed");
        // Only a run row carries the first, and only a step or its proof the second.
        case "row_in_statuses":
          return rejected("runNotActive");
        case "run_accepts_work":
          return rejected("stepNotCurrent");
        case "step_evidence_present":
          return rejected("stepProofMissing");
        case "step_checklist_closed":
          return rejected("stepChecklistOpen");
        case "scope_members_eligible":
          return invalid(fieldError("ownerUserId", RUN_PERSON_NOT_ELIGIBLE_MESSAGE));
        case "file_revision_linkable":
          return invalid(fieldError("fileRevisionId", RUN_FILE_NOT_LINKABLE_MESSAGE));
        case "below_limit":
          return invalid(fieldError("kind", RUN_EVIDENCE_LIMIT_MESSAGE));
      }
      throw new Error(`workflow run command got unexpected root condition ${failure.condition}`);
    case "VALIDATION_FAILED":
      throw new Error(`workflow run command got an unexpected refusal: ${failure.fieldErrors.map(({ field }) => field).join()}`);
  }
}

const isIneligiblePerson = (failure: GuardedMutationFailure): boolean =>
  failure.code === "PRECONDITION_FAILED" && failure.condition === "scope_members_eligible";

/** The run as the actor may see it now, also on a replay; `null` when they cannot see it any more. */
async function answer(
  d1: D1Database,
  actorId: string,
  runId: string,
  version: number,
  mutationId: string | null,
): Promise<WorkflowRunCommandResponse | null> {
  const run = await readRun(d1, actorId, runId);
  return run === null ? null : { ok: true, run, version, mutationId };
}

/** The one event of a command (`workflow_run_event`). */
export const runEvent = (kind: WorkflowRunEventKind, runStepId: string | null = null): GuardedChildStatement<"workflow_run"> => ({
  kind: "insert",
  table: "workflow_run_event",
  values: { kind, run_step_id: runStepId, reason: null, from_version: null, to_version: null },
});

/** The alert of a `failed` run for its run owner (`KP-R6`); the guard gives it the version of the run. */
export const runFailedAlert = (recipientId: string): GuardedChildStatement<"workflow_run"> => ({
  kind: "insert",
  table: "notification",
  values: { kind: "workflow_run_failed", workflow_run_step_id: null, recipient_user_id: recipientId },
});

/** The alert of a step for one person (`KP-R6`); the guard gives it the version of that step. */
export const stepAlert = (
  kind: "workflow_step_assigned" | "workflow_step_review_requested",
  runStepId: string,
  recipientId: string,
): GuardedChildStatement<"workflow_run"> => ({
  kind: "insert",
  table: "notification",
  values: { kind, workflow_run_step_id: runStepId, recipient_user_id: recipientId },
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

interface StartStep {
  id: string;
  step_key: string;
  position: number;
  due_in_days: number | null;
}

/** Who of `people` and the owner cannot act in the scope, and which chosen steps the version lacks. */
async function startProblems(
  d1: D1Database,
  scope: WorkflowRunCreateRequest["scope"],
  ownerUserId: string,
  people: NonNullable<WorkflowRunCreateRequest["people"]>,
  stepKeys: ReadonlySet<string>,
): Promise<FieldErrors | null> {
  const source = namedScopeSql(scope.scopeType, scopeId(scope), "chosen_scope");
  const reads = scopeReadableSql("chosen_scope", { sql: `"named"."value"`, params: [] }, "member");
  const [able] = await readScopedRows<[{ id: string }[]]>(d1, [
    sql`SELECT "named"."value" AS "id" FROM json_each(${JSON.stringify([ownerUserId, ...people.map(({ userId }) => userId)])}) AS "named"
      INNER JOIN ${visibilitySqlToDrizzle(source)} WHERE ${visibilitySqlToDrizzle(reads)}`,
  ]);
  const ableIds = new Set(able.map(({ id }) => id));
  const fieldErrors = emptyFieldErrors();
  if (!ableIds.has(ownerUserId)) {
    addFieldError(fieldErrors, "ownerUserId", RUN_PERSON_NOT_ELIGIBLE_MESSAGE);
  }
  for (const [index, { stepKey, userId }] of people.entries()) {
    if (!stepKeys.has(stepKey)) {
      addFieldError(fieldErrors, `people.${index}.stepKey`, RUN_STEP_UNKNOWN_MESSAGE);
    }
    if (!ableIds.has(userId)) {
      addFieldError(fieldErrors, `people.${index}.userId`, RUN_PERSON_NOT_ELIGIBLE_MESSAGE);
    }
  }
  return Object.keys(fieldErrors).length === 0 ? null : fieldErrors;
}

function scopeId(scope: WorkflowRunCreateRequest["scope"]): { sql: string; params: string[] } | null {
  switch (scope.scopeType) {
    case "project":
      return { sql: "?", params: [scope.projectId] };
    case "team":
      return { sql: "?", params: [scope.teamId] };
    case "organization":
      return null;
  }
}

/** `POST /api/v1/workflow-runs`: a run of the newest version, whose first step is active. */
export async function startWorkflowRun(d1: D1Database, command: WorkflowRunCreateCommand): Promise<WorkflowRunOutcome> {
  const parsed = parseCommandRequest(command, workflowRunCreateRequestSchema);
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport } = command;
  const { workflowId, workflowVersion, scope, name, people = [] } = parsed.request;
  const ownerUserId = guardId(parsed.request.ownerUserId ?? actorId);
  const personOf = new Map(people.map(({ stepKey, userId }) => [stepKey, guardId(userId)]));
  // A published version never changes, so these rows hold whatever is decided below; none means not published yet.
  const [versionSteps] = await readScopedRows<[StartStep[]]>(d1, [
    sql`SELECT "text"."id", "text"."step_key", "text"."position", "text"."due_in_days" FROM "workflow_version_step" AS "text"
      WHERE "text"."workflow_id" = ${workflowId} AND "text"."version" = ${workflowVersion} ORDER BY "text"."position"`,
  ]);
  const now = epochMsToInstant(Date.now());
  const steps = versionSteps.map((step, index) => ({
    id: crypto.randomUUID(),
    version_step_id: step.id,
    assignee_user_id: personOf.get(step.step_key) ?? ownerUserId,
    status: index === 0 ? "active" : "pending",
    activated_at: index === 0 ? now : null,
    due_on: index === 0 ? activationDueDate(step.due_in_days, now) : null,
  }));
  const [first] = steps;
  const namesOwner = ownerUserId !== actorId;
  const prepared = await prepareGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: WORKFLOW_RUN_OPERATIONS.started,
    resourceTable: "workflow_run",
    values: {
      workflow_id: guardId(workflowId),
      pinned_version: workflowVersion,
      scope_type: scope.scopeType,
      team_id: scope.scopeType === "team" ? guardId(scope.teamId) : null,
      project_id: scope.scopeType === "project" ? guardId(scope.projectId) : null,
      name,
      name_normalized: normalizeName(name),
      owner_user_id: ownerUserId,
    },
    children: [
      ...steps.map((values) => ({ kind: "insert" as const, table: "workflow_run_step" as const, values })),
      runEvent("run_started"),
      ...(first === undefined || first.assignee_user_id === actorId
        ? []
        : [stepAlert("workflow_step_assigned", first.id, first.assignee_user_id)]),
    ],
    rootConditions: [
      { kind: "actor_reads_scope" },
      { kind: "workflow_usable_in_scope" },
      ...(scope.scopeType === "organization" || namesOwner ? [{ kind: "actor_leads_scope" as const }] : []),
      { kind: "workflow_version_is_latest" },
      { kind: "scope_open" },
      { kind: "scope_members_eligible", userIds: [...new Set([ownerUserId, ...personOf.values()])] },
    ],
    requestPayload: parsed.request,
  });
  const problems = () => startProblems(d1, scope, ownerUserId, people, new Set(versionSteps.map(({ step_key }) => step_key)));
  if (prepared.status === "ready") {
    if (first === undefined) {
      // This version was published after its steps were read; a published version always has some.
      return VERSION_CONFLICT;
    }
    const fieldErrors = await problems();
    if (fieldErrors !== null) {
      return invalid(fieldErrors);
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (!result.ok) {
    if (result.code === "PRECONDITION_FAILED" && result.condition === "actor_reads_scope") {
      return scopeNotFound();
    }
    const fieldErrors = isIneligiblePerson(result) ? await problems() : null;
    return fieldErrors === null ? refusalOf(result) : invalid(fieldErrors);
  }
  const { resourceId, version, mutationId } = result.result;
  return (await answer(d1, actorId, resourceId, version, mutationId)) ?? scopeNotFound();
}

// ---------------------------------------------------------------------------
// Every other command
// ---------------------------------------------------------------------------

export interface RunChange {
  operation: string;
  /** The changed rows, then the run itself (`runRow`). */
  steps: readonly AnyGuardedUpdateCommandStep[];
  /** The write would leave everything as it is. */
  unchanged?: boolean;
  /** What the guard cannot judge about the request, `null` for nothing; asked after the state. */
  problem?: WorkflowRunRefusal | null;
  /** The plan names a person that the request does not, so a refusal of them needs another plan. */
  picksPerson?: boolean;
}

/** The run as the last row of a command. `startsState` marks a new status or owner (`KP-R6`). */
export function runRow(
  { run }: RunRows,
  expectedVersion: number,
  { changes = {}, startsState = false, ...row }: Partial<GuardedUpdateCommandStep<"workflow_run">> & { startsState?: boolean },
): AnyGuardedUpdateCommandStep {
  return {
    resourceTable: "workflow_run",
    resourceId: run.id,
    expectedVersion,
    // A stale version writes nothing, and its successor may not be a number the guard takes.
    changes: { ...changes, ...(startsState && run.version === expectedVersion ? { state_version: expectedVersion + 1 } : {}) },
    ...row,
  };
}

/** Plans tried when the picked person of the next step loses access in between. */
const MAX_PLANS = 2;

/**
 * One guarded change of a run, planned from its stored rows; `plan` gives
 * `null` when the path names a step or proof that this run does not have. The
 * plan holds for those rows only, so a write is sent only for the version it
 * was made from. `target` is the rest of the path, which the receipt binds too.
 */
export async function changeRun<Request extends { expectedVersion: number }>(
  d1: D1Database,
  command: WorkflowRunCommand,
  target: Readonly<Record<string, string>>,
  parsed: ParsedCommandRequest<Request>,
  plan: (rows: RunRows, request: Request) => RunChange | null | Promise<RunChange | null>,
): Promise<WorkflowRunOutcome> {
  if (!parsed.ok) {
    return invalid(parsed.fieldErrors);
  }
  const { actorId, transport, runId } = command;
  const { request, idempotencyKey } = parsed;
  const { expectedVersion } = request;
  for (let plans = 1; ; plans += 1) {
    const rows = await readRunRows(d1, actorId, runId);
    const change = rows === null ? null : await plan(rows, request);
    if (rows === null || change === null) {
      return NOT_FOUND;
    }
    const { operation, steps, unchanged = false, problem = null, picksPerson = false } = change;
    const prepared = await prepareGuardedComposite(d1, {
      actorId,
      transport,
      idempotencyKey,
      operation,
      steps,
      requestPayload: { runId, ...target, request },
    });
    if (prepared.status === "ready") {
      // Access, right, receipt and state are judged; the version is next, then the request.
      if (rows.run.version !== expectedVersion) {
        return VERSION_CONFLICT;
      }
      if (problem !== null) {
        return problem;
      }
      if (unchanged) {
        return (await answer(d1, actorId, runId, expectedVersion, null)) ?? NOT_FOUND;
      }
    }
    const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
    if (result.ok) {
      const { mutationId, steps: written = [] } = result.result;
      const run = written.find(({ resourceType }) => resourceType === "workflow_run");
      if (run === undefined) {
        throw new Error("a workflow run command wrote no run");
      }
      return (await answer(d1, actorId, runId, run.version, mutationId)) ?? NOT_FOUND;
    }
    if (!picksPerson || !isIneligiblePerson(result)) {
      return refusalOf(result);
    }
    if (plans === MAX_PLANS) {
      return VERSION_CONFLICT;
    }
  }
}

/** `PATCH /api/v1/workflow-runs/:runId`: the name, and for a scope leader the owner. */
export function updateWorkflowRun(d1: D1Database, command: WorkflowRunCommand): Promise<WorkflowRunOutcome> {
  return changeRun(d1, command, {}, parseCommandRequest(command, workflowRunUpdateRequestSchema), (rows, request) => {
    const { run } = rows;
    const { name, expectedVersion } = request;
    const ownerUserId = request.ownerUserId === undefined ? undefined : guardId(request.ownerUserId);
    const renames = name !== undefined && name !== run.name;
    const changesOwner = ownerUserId !== undefined && ownerUserId !== run.owner_id;
    const rootConditions: GuardedRootCondition[] = [
      { kind: "actor_reads_scope" },
      { kind: ownerUserId === undefined ? "actor_manages_run" : "actor_leads_scope" },
      { kind: "scope_open" },
      { kind: "row_in_statuses", statuses: ["active", "paused", "failed"] },
      ...(ownerUserId === undefined ? [] : [{ kind: "scope_members_eligible" as const, userIds: [ownerUserId] }]),
    ];
    return {
      operation: WORKFLOW_RUN_OPERATIONS.updated,
      steps: [
        runRow(rows, expectedVersion, {
          changes: {
            ...(renames ? { name, name_normalized: normalizeName(name) } : {}),
            ...(changesOwner ? { owner_user_id: ownerUserId } : {}),
          },
          startsState: changesOwner,
          // One event for one command; the owner is the weightier of two changes.
          children: [
            runEvent(changesOwner ? "run_owner_changed" : "run_renamed"),
            ...(changesOwner && run.status === "failed" && ownerUserId !== command.actorId ? [runFailedAlert(ownerUserId)] : []),
          ],
          rootConditions,
        }),
      ],
      unchanged: !renames && !changesOwner,
    };
  });
}
