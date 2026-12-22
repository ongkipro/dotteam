import { epochMsToInstant } from "@dotteam/shared";
import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  UPDATE_ALREADY_POSTED_REASON,
  UPDATE_COMPLETED_TASKS_MAX,
  UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE,
  createUpdateRequestSchema,
  editUpdateRequestSchema,
  postUpdateRequestSchema,
  updatePeriodProblem,
  type EditUpdateRequest,
  type ProjectUpdateDetail,
} from "@dotteam/shared/contracts/updates";
import { createDb, type DotteamDb } from "../../db/client";
import type {
  GuardedChildStatement,
  GuardedFieldError,
  GuardedMutationChanges,
} from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  findUpdateDetail,
  isUpdateProjectVisible,
  loadUpdateForCommand,
  tasksOfProject,
  type UpdateForCommand,
} from "./update-read";
import { addFieldError, emptyFieldErrors, fieldError, isUpdatePathId, parseCommandRequest } from "./update-request";

// Project update commands (TASK-064, `domain.updates`, AC-04, `B02-L2-15`).
// Create: any active member who sees the project writes a draft (period,
// summary, active work, next steps, completed tasks of that project). Edit
// (`PATCH`) and post: only the author. A draft is visible only to its author,
// so to anyone else it is the same 404 as a hidden or absent update; a
// posted update is visible to the project and refuses non-authors with 403.
// Posting appends revision 1; each amendment of a posted update (`PATCH`)
// sets `amended_at` and appends the next revision, a copy of the stamped row
// written by the guard. No command ever writes `status = 'draft'`, so a
// posted update stays posted (the TASK-062 comment gate relies on it).
//
// Order of checks: an inactive actor (403), the project or update through
// the TASK-050 predicate (404), authority (403), the Idempotency-Key and body
// (422), an `expectedVersion` ahead of the fresh read (409), then rules over
// the row read at `expectedVersion` (422). One TASK-057 guarded write then
// adds the completed-task children, the revision, audit, receipt and outbox,
// and decides in SQL that the actor still sees the project
// (`actor_sees_project`, else 404). Updates send no notification.
//
// Every write is pinned to `expectedVersion`, so rules checked on the row at
// that version hold for the row written over. A row read past
// `expectedVersion` can only replay a stored receipt or conflict (409): a
// post is rebuilt from the request and the stored `posted_at`; an edit or
// amendment digests only the caller's request (`requestPayload`), so an
// identical retry replays even after a later amendment moved `amended_at`.

export const UPDATE_OPERATIONS = {
  created: "update.created",
  edited: "update.edited",
  amended: "update.amended",
  posted: "update.posted",
} as const;

export const UPDATE_TASK_NOT_IN_PROJECT_MESSAGE = "Choose tasks of this project.";
export const UPDATE_TASK_ALREADY_REFERENCED_MESSAGE = "This task is already referenced.";
export const UPDATE_TASK_NOT_REFERENCED_MESSAGE = "This task is not referenced by the update.";
const STORED_DATA_MESSAGE = "This update cannot be saved. Reload and try again.";

interface UpdateCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms) for `posted_at` and `amended_at`; defaults to `Date.now()`. */
  now?: number;
}

export interface CreateUpdateCommand extends UpdateCommandBase {
  projectId: string;
}

export interface ChangeUpdateCommand extends UpdateCommandBase {
  updateId: string;
}

export type UpdateCommandOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      update: ProjectUpdateDetail;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: typeof UPDATE_ALREADY_POSTED_REASON }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/**
 * An update command after its checks: already decided (`resolved`), or ready
 * to run its single guarded write (`ready`). Exposed like the guard's
 * `prepare*` functions, so tests can land a concurrent write between the
 * checks and the write; the guarded write alone decides that race.
 */
export type PreparedUpdateCommand =
  | { status: "resolved"; outcome: UpdateCommandOutcome }
  | { status: "ready"; commit: () => Promise<UpdateCommandOutcome> };

const FORBIDDEN: UpdateCommandOutcome = { ok: false, code: "FORBIDDEN" };
const NOT_FOUND: UpdateCommandOutcome = { ok: false, code: "NOT_FOUND" };
const VERSION_CONFLICT: UpdateCommandOutcome = { ok: false, code: "VERSION_CONFLICT" };

function invalid(fieldErrors: FieldErrors): UpdateCommandOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

function decided(outcome: UpdateCommandOutcome): PreparedUpdateCommand {
  return { status: "resolved", outcome };
}

/** Request field of each guarded `project_update` column. */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  period_start: "periodStart",
  period_end: "periodEnd",
  summary: "summary",
  active_work: "activeWork",
  next_steps: "nextSteps",
};

/**
 * Field errors the guard reports after request validation passed. A child
 * insert that hit a stored-data rule (the `project_update_task` insert only
 * accepts a task of the update's project) names the completed tasks.
 */
function guardFieldErrors(errors: readonly GuardedFieldError[], tasksField: string): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field } of errors) {
    const [head, column] = field.split(".");
    if ((head === "values" || head === "changes") && column !== undefined && Object.hasOwn(GUARD_COLUMN_FIELDS, column)) {
      addFieldError(fieldErrors, GUARD_COLUMN_FIELDS[column] ?? "body", STORED_DATA_MESSAGE);
    } else if (head === "row" || head === "references" || head?.startsWith("children")) {
      addFieldError(fieldErrors, tasksField, UPDATE_TASK_NOT_IN_PROJECT_MESSAGE);
    } else {
      addFieldError(fieldErrors, "body", STORED_DATA_MESSAGE);
    }
  }
  return fieldErrors;
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  result: GuardedMutationResult,
  tasksField: string,
): Promise<UpdateCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors, tasksField));
      case "FORBIDDEN":
      case "NOT_FOUND":
      case "VERSION_CONFLICT":
        return { ok: false, code: result.code };
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      case "PRECONDITION_FAILED":
        // Losing sight of the project between the read and the write: hidden = absent (AC-14).
        if (result.condition === "actor_sees_project") {
          return NOT_FOUND;
        }
        throw new Error(`update command got unexpected root condition ${result.condition}`);
    }
  }
  // The update as it is now under the caller's visibility (also on replay).
  const current = await findUpdateDetail(db, scope, result.result.resourceId);
  if (current === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    update: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

function readyOrDecided(
  db: DotteamDb,
  scope: ActorScope,
  prepared: PreparedGuardedMutation,
  tasksField: string,
): PreparedUpdateCommand | Promise<PreparedUpdateCommand> {
  if (prepared.status === "resolved") {
    return settle(db, scope, prepared.result, tasksField).then(decided);
  }
  return { status: "ready", commit: async () => settle(db, scope, await prepared.commit(), tasksField) };
}

/** Sorted, so the same set in another order digests the same payload. */
function sortedIds(ids: readonly string[] | undefined): string[] {
  return (ids ?? []).toSorted();
}

/** Checks of `POST /api/v1/projects/:projectId/updates`: a new draft at version 1. */
export async function prepareCreateUpdate(d1: D1Database, command: CreateUpdateCommand): Promise<PreparedUpdateCommand> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return decided(FORBIDDEN);
  }
  if (!isUpdatePathId(command.projectId) || !(await isUpdateProjectVisible(db, scope, command.projectId))) {
    return decided(NOT_FOUND);
  }
  const parsed = parseCommandRequest(command, createUpdateRequestSchema);
  if (!parsed.ok) {
    return decided(invalid(parsed.fieldErrors));
  }
  const { idempotencyKey, request } = parsed;
  const completedTaskIds = sortedIds(request.completedTaskIds);
  const ofProject = await tasksOfProject(db, command.projectId, completedTaskIds);
  if (completedTaskIds.some((taskId) => !ofProject.has(taskId))) {
    return decided(invalid(fieldError("completedTaskIds", UPDATE_TASK_NOT_IN_PROJECT_MESSAGE)));
  }
  const guarded: GuardedCreateCommand<"project_update"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: UPDATE_OPERATIONS.created,
    resourceTable: "project_update",
    values: {
      project_id: command.projectId,
      period_start: request.periodStart,
      period_end: request.periodEnd,
      summary: request.summary,
      // Search key (`B03-L1-05`), written with every summary.
      summary_normalized: normalizeName(request.summary),
      active_work: request.activeWork,
      next_steps: request.nextSteps,
    },
    children: completedTaskIds.map((taskId) => ({
      kind: "insert" as const,
      table: "project_update_task" as const,
      values: { task_id: taskId },
    })),
    rootConditions: [{ kind: "actor_sees_project" }],
  };
  return readyOrDecided(db, scope, await prepareGuardedCreate(d1, guarded), "completedTaskIds");
}

type LoadedUpdate =
  | { ok: true; db: DotteamDb; scope: ActorScope; loaded: UpdateForCommand }
  | { ok: false; outcome: UpdateCommandOutcome };

/** Scope (403), the readable update (404: hidden, absent or another author's draft) and authorship (403). */
async function loadAuthoredUpdate(d1: D1Database, command: ChangeUpdateCommand): Promise<LoadedUpdate> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: FORBIDDEN };
  }
  const loaded = isUpdatePathId(command.updateId) ? await loadUpdateForCommand(db, scope, command.updateId) : null;
  if (loaded === null) {
    return { ok: false, outcome: NOT_FOUND };
  }
  if (loaded.authorUserId !== scope.userId) {
    return { ok: false, outcome: FORBIDDEN };
  }
  return { ok: true, db, scope, loaded };
}

/**
 * Rules of an edit over the row read at `expectedVersion`: the merged period
 * (`B02-L2-15`), added tasks of the project and not yet referenced, removed
 * tasks referenced, and at most `UPDATE_COMPLETED_TASKS_MAX` references after.
 */
async function editRuleErrors(
  db: DotteamDb,
  loaded: UpdateForCommand,
  request: EditUpdateRequest,
): Promise<FieldErrors | null> {
  const periodProblem = updatePeriodProblem(
    request.periodStart ?? loaded.periodStart,
    request.periodEnd ?? loaded.periodEnd,
  );
  if (periodProblem !== null) {
    return fieldError(request.periodEnd === undefined ? "periodStart" : "periodEnd", periodProblem);
  }
  const referenced = new Set(loaded.completedTaskIds);
  const added = request.addCompletedTaskIds ?? [];
  const removed = request.removeCompletedTaskIds ?? [];
  if (removed.some((taskId) => !referenced.has(taskId))) {
    return fieldError("removeCompletedTaskIds", UPDATE_TASK_NOT_REFERENCED_MESSAGE);
  }
  if (added.some((taskId) => referenced.has(taskId))) {
    return fieldError("addCompletedTaskIds", UPDATE_TASK_ALREADY_REFERENCED_MESSAGE);
  }
  const ofProject = await tasksOfProject(db, loaded.projectId, added);
  if (added.some((taskId) => !ofProject.has(taskId))) {
    return fieldError("addCompletedTaskIds", UPDATE_TASK_NOT_IN_PROJECT_MESSAGE);
  }
  if (referenced.size - removed.length + added.length > UPDATE_COMPLETED_TASKS_MAX) {
    return fieldError("addCompletedTaskIds", UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE);
  }
  return null;
}

/**
 * The guarded edit (a draft) or amendment (a posted update, with
 * `amendedAt`): only the sent fields, removed then added task references,
 * and for an amendment the next revision.
 */
export function buildEditUpdateCommand(input: {
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  updateId: string;
  request: EditUpdateRequest;
  /** Set for an amendment of a posted update; absent for a draft edit. */
  amendedAt?: string;
}): GuardedMutationCommand<"project_update"> {
  const { request } = input;
  const changes: GuardedMutationChanges<"project_update"> = {};
  if (request.periodStart !== undefined) changes.period_start = request.periodStart;
  if (request.periodEnd !== undefined) changes.period_end = request.periodEnd;
  if (request.summary !== undefined) {
    changes.summary = request.summary;
    changes.summary_normalized = normalizeName(request.summary);
  }
  if (request.activeWork !== undefined) changes.active_work = request.activeWork;
  if (request.nextSteps !== undefined) changes.next_steps = request.nextSteps;
  if (input.amendedAt !== undefined) changes.amended_at = input.amendedAt;
  const children: GuardedChildStatement<"project_update">[] = [
    ...sortedIds(request.removeCompletedTaskIds).map((taskId) => ({
      kind: "delete" as const,
      table: "project_update_task" as const,
      where: { task_id: taskId },
    })),
    ...sortedIds(request.addCompletedTaskIds).map((taskId) => ({
      kind: "insert" as const,
      table: "project_update_task" as const,
      values: { task_id: taskId },
    })),
    ...(input.amendedAt === undefined
      ? []
      : [{ kind: "insert" as const, table: "project_update_revision" as const, values: {} }]),
  ];
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: input.amendedAt === undefined ? UPDATE_OPERATIONS.edited : UPDATE_OPERATIONS.amended,
    resourceTable: "project_update",
    resourceId: input.updateId,
    expectedVersion: request.expectedVersion,
    changes,
    children,
    rootConditions: [{ kind: "actor_sees_project" }],
    // `amended_at` is server-derived and overwritten by each later
    // amendment, so the receipt digests the caller's request instead: a
    // retry of amendment 1 still replays after amendment 2 committed.
    requestPayload: {
      updateId: input.updateId,
      request: {
        ...request,
        addCompletedTaskIds: request.addCompletedTaskIds && sortedIds(request.addCompletedTaskIds),
        removeCompletedTaskIds: request.removeCompletedTaskIds && sortedIds(request.removeCompletedTaskIds),
      },
    },
  };
}

/** Checks of `PATCH /api/v1/updates/:updateId`: the author edits a draft or amends a posted update. */
export async function prepareEditUpdate(d1: D1Database, command: ChangeUpdateCommand): Promise<PreparedUpdateCommand> {
  const loadedUpdate = await loadAuthoredUpdate(d1, command);
  if (!loadedUpdate.ok) {
    return decided(loadedUpdate.outcome);
  }
  const { db, scope, loaded } = loadedUpdate;
  const parsed = parseCommandRequest(command, editUpdateRequestSchema);
  if (!parsed.ok) {
    return decided(invalid(parsed.fieldErrors));
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > loaded.version) {
    return decided(VERSION_CONFLICT);
  }
  const atVersion = request.expectedVersion === loaded.version;
  if (atVersion) {
    const ruleErrors = await editRuleErrors(db, loaded, request);
    if (ruleErrors !== null) {
      return decided(invalid(ruleErrors));
    }
  }
  // At `expectedVersion` the status read is the status written over. Past
  // it, only a replay can succeed: a posted row with `amended_at` rebuilds
  // the amendment that set it, any other row the draft edit.
  const amendment = loaded.status === "posted" && (atVersion || loaded.amendedAt !== null);
  const amendedAt = !amendment
    ? undefined
    : atVersion
      ? epochMsToInstant(command.now ?? Date.now())
      : (loaded.amendedAt ?? undefined);
  const guarded = buildEditUpdateCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    updateId: loaded.id,
    request,
    amendedAt,
  });
  const tasksField = request.addCompletedTaskIds === undefined ? "removeCompletedTaskIds" : "addCompletedTaskIds";
  return readyOrDecided(db, scope, await prepareGuardedMutation(d1, guarded), tasksField);
}

/** Checks of `POST /api/v1/updates/:updateId/post`: draft → posted with revision 1. */
export async function preparePostUpdate(d1: D1Database, command: ChangeUpdateCommand): Promise<PreparedUpdateCommand> {
  const loadedUpdate = await loadAuthoredUpdate(d1, command);
  if (!loadedUpdate.ok) {
    return decided(loadedUpdate.outcome);
  }
  const { db, scope, loaded } = loadedUpdate;
  const parsed = parseCommandRequest(command, postUpdateRequestSchema);
  if (!parsed.ok) {
    return decided(invalid(parsed.fieldErrors));
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > loaded.version) {
    return decided(VERSION_CONFLICT);
  }
  if (request.expectedVersion === loaded.version && loaded.status === "posted") {
    return decided({ ok: false, code: "TRANSITION_REJECTED", reason: UPDATE_ALREADY_POSTED_REASON });
  }
  // A posted row keeps its `posted_at`, so a retry of the committed post
  // digests the same payload and replays; anything else conflicts (409).
  const postedAt =
    loaded.status === "posted" && loaded.postedAt !== null
      ? loaded.postedAt
      : epochMsToInstant(command.now ?? Date.now());
  const guarded: GuardedMutationCommand<"project_update"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: UPDATE_OPERATIONS.posted,
    resourceTable: "project_update",
    resourceId: loaded.id,
    expectedVersion: request.expectedVersion,
    changes: { status: "posted", posted_at: postedAt },
    children: [{ kind: "insert", table: "project_update_revision", values: {} }],
    rootConditions: [{ kind: "actor_sees_project" }],
  };
  return readyOrDecided(db, scope, await prepareGuardedMutation(d1, guarded), "body");
}

async function settlePrepared(prepared: PreparedUpdateCommand): Promise<UpdateCommandOutcome> {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

/** `POST /api/v1/projects/:projectId/updates`. */
export async function createUpdate(d1: D1Database, command: CreateUpdateCommand): Promise<UpdateCommandOutcome> {
  return settlePrepared(await prepareCreateUpdate(d1, command));
}

/** `PATCH /api/v1/updates/:updateId`. */
export async function editUpdate(d1: D1Database, command: ChangeUpdateCommand): Promise<UpdateCommandOutcome> {
  return settlePrepared(await prepareEditUpdate(d1, command));
}

/** `POST /api/v1/updates/:updateId/post`. */
export async function postUpdate(d1: D1Database, command: ChangeUpdateCommand): Promise<UpdateCommandOutcome> {
  return settlePrepared(await preparePostUpdate(d1, command));
}
