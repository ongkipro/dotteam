import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  TASK_AUDIENCE_TOO_LARGE_MESSAGE,
  createTaskFromMessageRequestSchema,
  type CreateTaskFromMessageRequest,
} from "@dotteam/shared/contracts/conversations";
import {
  LEADER_ONLY_CREATE_FIELDS,
  TASK_DEFAULT_PRIORITY,
  TASK_EDITABLE_FIELDS,
  TASK_ID_MAX_LENGTH,
  TASK_PROJECT_CLOSED_REASON,
  TASK_UNASSIGN_OUTSIDE_BACKLOG_REASON,
  assignTaskRequestSchema,
  createTaskRequestSchema,
  updateTaskRequestSchema,
  type TaskDetail,
  type TaskEditableField,
} from "@dotteam/shared/contracts/tasks";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type {
  GuardedChildStatement,
  GuardedFieldError,
  GuardedMutationChanges,
} from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { readTaskAudience, type TaskAudience } from "../conversations/task-source";
import { notificationChildren } from "../execution/notifications";
import { taskActivityChild } from "../execution/task-activity";
import {
  prepareGuardedCreate,
  runGuardedMutation,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { loadVisibleTask, type VisibleTask } from "../permissions/task-visibility";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  createProjectFieldErrors,
} from "../projects/project-create";
import { editableTaskFields, isTaskLeader, isUnassignedBacklogCreator } from "./task-authority";
import { findTaskDetail, readTaskDates } from "./task-read";

// Task create, edit and assignment (TASK-060, `domain.tasks`, FR-04, AC-INT-03,
// `B02-L2-01`–`05`). Order of checks: an inactive actor (403); for an
// assignment a non-leader (403); Idempotency-Key and body shape (422); a path
// id that cannot name a row (404); for edits and assignments the task read
// through the TASK-050 predicate (hidden = absent, 404) and an
// `expectedVersion` ahead of the row (409); role field authority (403); rules
// over the loaded row (422); then one TASK-057 guarded write. Every write
// carries `actor_sees_project` and `project_accepts_task_writes`, one
// `eligible_task_member` per assignee or reviewer it stores (each tied to
// that exact user), a `task_activity` child, audit, receipt and outbox; an
// assignment also notifies the new assignee (`task_assigned`) unless that is
// the actor. The guard decides an inactive actor, an idempotent replay or
// payload conflict, a hidden project (404), then a stale row (409) and the
// root conditions (422), all inside the writing transaction.
//
// Authority over an existing task is decided against the row as loaded: the
// guard writes only at `expectedVersion`, so when the loaded row is at that
// version the decision is pinned to the state written over. A loaded row past
// `expectedVersion` can only replay a stored receipt or conflict, so the
// rules over the loaded row are skipped and only authority is rechecked
// (docs/spec/07 "Recheck current access before replaying").
//
// A create from a web session may name the message it comes from (TASK-115,
// `HM-L1-03`, `HM-R2`): both source fields or neither (422), feature off 404,
// a hidden project or message 404, then the stored receipt, and last the
// audience. The current audience is read once; its digest must equal the
// revision the person confirmed (409), and the guard compares that same
// snapshot with the live rows inside the write, so nobody can join, leave or
// be swapped before the commit.

export const TASK_OPERATIONS = {
  created: "task.created",
  updated: "task.updated",
  assigned: "task.assigned",
} as const;

export const TASK_MEMBER_NOT_ELIGIBLE_MESSAGE = "Choose an active member who can see this project.";
export const TASK_PROJECT_CLOSED_MESSAGE = "This project is closed; its tasks cannot change.";
export const TASK_REVIEWER_IS_ASSIGNEE_MESSAGE = "The reviewer cannot be the assignee.";
export const TASK_DATE_ORDER_MESSAGE = "The due date cannot be before the start date.";
export const TASK_UNASSIGN_OUTSIDE_BACKLOG_MESSAGE = "A task can only be unassigned while it is in Backlog.";
export const TASK_ALREADY_ASSIGNED_MESSAGE = "This member is already the assignee.";
export const TASK_ALREADY_UNASSIGNED_MESSAGE = "This task has no assignee.";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

interface TaskCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface CreateTaskCommand extends TaskCommandBase {
  projectId: string;
  /** The `taskLinking` feature is on. Only a web session may name a source message, and only then. */
  taskLinking?: boolean;
}

export interface UpdateTaskCommand extends TaskCommandBase {
  taskId: string;
}

export type AssignTaskCommand = UpdateTaskCommand;

export type TaskCommandOutcome =
  | {
      ok: true;
      /** `true` when a committed command with the same key and payload was returned. */
      replayed: boolean;
      task: TaskDetail;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors; reason?: string }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

const FORBIDDEN: TaskCommandOutcome = { ok: false, code: "FORBIDDEN" };
const NOT_FOUND: TaskCommandOutcome = { ok: false, code: "NOT_FOUND" };
const VERSION_CONFLICT: TaskCommandOutcome = { ok: false, code: "VERSION_CONFLICT" };
const PROJECT_CLOSED: TaskCommandOutcome = {
  ok: false,
  code: "VALIDATION_FAILED",
  fieldErrors: { body: [TASK_PROJECT_CLOSED_MESSAGE] },
  reason: TASK_PROJECT_CLOSED_REASON,
};

function invalid(fieldErrors: FieldErrors, reason?: string): TaskCommandOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors, ...(reason ? { reason } : {}) };
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

type Prepared<Request> =
  | { ok: true; db: DotteamDb; scope: ActorScope; idempotencyKey: string; request: Request }
  | { ok: false; outcome: TaskCommandOutcome };

/** Active actor (403), optional role authority (403), then the key and the body (422). */
async function prepareCommand<Request>(
  d1: D1Database,
  command: TaskCommandBase,
  schema: z.ZodType<Request>,
  authorize: (scope: ActorScope) => boolean = () => true,
): Promise<Prepared<Request>> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null || !authorize(scope)) {
    return { ok: false, outcome: FORBIDDEN };
  }
  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }) };
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return { ok: false, outcome: invalid({ body: [BODY_INVALID_MESSAGE] }) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, outcome: invalid(createProjectFieldErrors(parsed.error)) };
  }
  return { ok: true, db, scope, idempotencyKey, request: parsed.data };
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= TASK_ID_MAX_LENGTH;
}

/** The conditions every task write carries (TASK-057 carried rule (a)). */
function baseConditions(): GuardedRootCondition[] {
  return [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }];
}

/** One `eligible_task_member` per stored assignee or reviewer, tied to that exact user. */
function eligibleMembers(userIds: readonly (string | null | undefined)[]): GuardedRootCondition[] {
  return [...new Set(userIds.filter((userId): userId is string => typeof userId === "string"))].map(
    (userId) => ({ kind: "eligible_task_member", userId }),
  );
}

/** Request field of each guarded `task` column. */
const GUARD_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  title: "title",
  title_normalized: "title",
  description: "description",
  priority: "priority",
  start_date: "startDate",
  due_date: "dueDate",
  assignee_user_id: "assigneeUserId",
  reviewer_user_id: "reviewerUserId",
};

/**
 * Maps guard field errors (reached only when a stored-data rule fails after
 * request validation, e.g. a concurrent write broke reviewer ≠ assignee) to
 * request fields.
 */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = Object.create(null) as FieldErrors;
  for (const { field, message } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      (head === "values" || head === "changes") && column !== undefined && Object.hasOwn(GUARD_COLUMN_FIELDS, column)
        ? (GUARD_COLUMN_FIELDS[column] ?? "body")
        : "body";
    const messages = Object.hasOwn(fieldErrors, requestField) ? (fieldErrors[requestField] ?? []) : [];
    if (!messages.includes(message)) {
      messages.push(message);
    }
    fieldErrors[requestField] = messages;
  }
  return fieldErrors;
}

/** How a failed `task_in_statuses` condition reads for this command. */
type StatusConditionOutcome = () => TaskCommandOutcome;

/**
 * Maps the guard result to the outcome; on success the task is re-read under
 * the caller's current visibility (also on replay).
 */
async function settle(
  db: DotteamDb,
  scope: ActorScope,
  result: GuardedMutationResult,
  members: { assigneeUserId?: string | null; reviewerUserId?: string | null },
  onStatusCondition: StatusConditionOutcome = () => VERSION_CONFLICT,
): Promise<TaskCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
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
        switch (result.condition) {
          case "actor_sees_project":
            // Hidden = absent (AC-14).
            return NOT_FOUND;
          case "project_accepts_task_writes":
            return PROJECT_CLOSED;
          case "eligible_task_member":
            return invalid({
              [result.userId === members.reviewerUserId ? "reviewerUserId" : "assigneeUserId"]: [
                TASK_MEMBER_NOT_ELIGIBLE_MESSAGE,
              ],
            });
          case "task_in_statuses":
            return onStatusCondition();
          case "message_source_member":
            return NOT_FOUND;
          case "task_audience_unchanged":
            return VERSION_CONFLICT;
          default:
            throw new Error(`task command got unexpected root condition ${result.condition}`);
        }
    }
  }
  const current = await findTaskDetail(db, scope, result.result.resourceId);
  if (current === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    task: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** The body names a source message or its audience, in whatever form. */
function carriesTaskSource(bodyText: string): boolean {
  const body = parseJson(bodyText);
  return (
    body.ok &&
    typeof body.value === "object" &&
    body.value !== null &&
    (Object.hasOwn(body.value, "sourceMessageId") || Object.hasOwn(body.value, "audienceRevision"))
  );
}

/**
 * `POST /api/v1/projects/:projectId/tasks`: a `backlog` task by any member
 * who sees the project (`B02-L2-01`); only a leader may send priority, dates,
 * assignee or reviewer (`B02-L2-02`, else 403). Tokens, CLI and MCP keep the
 * request without a source, which refuses both source fields.
 */
export async function createTask(d1: D1Database, command: CreateTaskCommand): Promise<TaskCommandOutcome> {
  const fromSession = command.transport === "web";
  if (fromSession && command.taskLinking !== true && carriesTaskSource(command.bodyText)) {
    return NOT_FOUND;
  }
  const schema: z.ZodType<CreateTaskFromMessageRequest> = fromSession ? createTaskFromMessageRequestSchema : createTaskRequestSchema;
  const prepared = await prepareCommand(d1, command, schema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  const { db, scope, idempotencyKey, request } = prepared;
  if (!isPathId(command.projectId)) {
    return NOT_FOUND;
  }
  const { sourceMessageId, audienceRevision } = request;
  let audience: TaskAudience | null = null;
  if (sourceMessageId !== undefined) {
    audience = await readTaskAudience(d1, scope.userId, command.projectId, sourceMessageId);
    if (audience === null) {
      return NOT_FOUND;
    }
  }
  if (!isTaskLeader(scope) && LEADER_ONLY_CREATE_FIELDS.some((field) => request[field] !== undefined)) {
    return FORBIDDEN;
  }
  const assigneeUserId = request.assigneeUserId ?? undefined;
  const reviewerUserId = request.reviewerUserId ?? undefined;
  const guarded = await prepareGuardedCreate(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_OPERATIONS.created,
    resourceTable: "task",
    values: {
      project_id: command.projectId,
      title: request.title,
      title_normalized: normalizeName(request.title),
      description: request.description ?? "",
      priority: request.priority ?? TASK_DEFAULT_PRIORITY,
      assignee_user_id: assigneeUserId,
      reviewer_user_id: reviewerUserId,
      start_date: request.startDate ?? undefined,
      due_date: request.dueDate ?? undefined,
    },
    children: [
      taskActivityChild({ kind: "created" }),
      ...notificationChildren("task", {
        actorId: scope.userId,
        kind: "task_assigned",
        recipientUserIds: [assigneeUserId],
      }),
      ...(sourceMessageId === undefined
        ? []
        : [{ kind: "insert", table: "message_task_source", values: { message_id: sourceMessageId } } as const]),
    ],
    rootConditions: [
      ...baseConditions(),
      ...eligibleMembers([assigneeUserId, reviewerUserId]),
      ...(sourceMessageId === undefined ? [] : [{ kind: "message_source_member", messageId: sourceMessageId } as const]),
      ...(sourceMessageId === undefined || audience?.ok !== true
        ? []
        : [{ kind: "task_audience_unchanged", messageId: sourceMessageId, snapshot: audience.snapshot } as const]),
    ],
    // Only a request with a source changes its digest, so older receipts still match.
    requestPayload: sourceMessageId === undefined ? undefined : { projectId: command.projectId, ...request },
  });
  // A stored receipt and every other refusal come before the audience (`HM-R2`).
  if (guarded.status === "ready" && audience !== null) {
    if (!audience.ok) {
      return invalid({ sourceMessageId: [TASK_AUDIENCE_TOO_LARGE_MESSAGE] });
    }
    if (audience.revision !== audienceRevision) {
      return VERSION_CONFLICT;
    }
  }
  const result = guarded.status === "resolved" ? guarded.result : await guarded.commit();
  return settle(db, scope, result, { assigneeUserId, reviewerUserId });
}

/** Loads the task through the predicate and compares `expectedVersion`. */
async function loadForCommand(
  db: DotteamDb,
  scope: ActorScope,
  taskId: string,
  expectedVersion: number,
): Promise<{ ok: true; task: VisibleTask; pinned: boolean } | { ok: false; outcome: TaskCommandOutcome }> {
  if (!isPathId(taskId)) {
    return { ok: false, outcome: NOT_FOUND };
  }
  const loaded = await loadVisibleTask(db, scope, taskId);
  if (loaded === null) {
    return { ok: false, outcome: NOT_FOUND };
  }
  // A version the row has not reached cannot belong to a committed retry,
  // and writing at it would not be pinned to the row authority was read from.
  if (expectedVersion > loaded.version) {
    return { ok: false, outcome: VERSION_CONFLICT };
  }
  return { ok: true, task: loaded, pinned: expectedVersion === loaded.version };
}

const COLUMN_OF_FIELD = {
  title: "title",
  description: "description",
  priority: "priority",
  startDate: "start_date",
  dueDate: "due_date",
  reviewerUserId: "reviewer_user_id",
} as const satisfies Record<TaskEditableField, string>;

/**
 * `PATCH /api/v1/tasks/:taskId` (`B02-L2-02`): leaders change any field, the
 * assignee the description, the creator title and description while the task
 * is unassigned in `backlog`; any other field is 403.
 */
export async function updateTask(d1: D1Database, command: UpdateTaskCommand): Promise<TaskCommandOutcome> {
  const prepared = await prepareCommand(d1, command, updateTaskRequestSchema);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  const { db, scope, idempotencyKey, request } = prepared;
  const loaded = await loadForCommand(db, scope, command.taskId, request.expectedVersion);
  if (!loaded.ok) {
    return loaded.outcome;
  }
  const { task: current, pinned } = loaded;

  const requested = TASK_EDITABLE_FIELDS.filter((field) => request[field] !== undefined);
  const allowed = editableTaskFields(scope, current);
  if (requested.some((field) => !allowed.includes(field))) {
    return FORBIDDEN;
  }
  // Only the creator grant depends on the status; the guard re-checks it in SQL.
  const viaCreatorGrant =
    !isTaskLeader(scope) && current.assigneeUserId !== scope.userId && isUnassignedBacklogCreator(scope, current);

  if (pinned) {
    const reviewerUserId = request.reviewerUserId !== undefined ? request.reviewerUserId : current.reviewerUserId;
    if (reviewerUserId !== null && reviewerUserId === current.assigneeUserId) {
      return invalid({ reviewerUserId: [TASK_REVIEWER_IS_ASSIGNEE_MESSAGE] });
    }
    if ((request.startDate === undefined) !== (request.dueDate === undefined)) {
      const dates = await readTaskDates(db, current.id);
      if (dates === null || dates.version !== current.version) {
        return VERSION_CONFLICT;
      }
      const startDate = request.startDate !== undefined ? request.startDate : dates.startDate;
      const dueDate = request.dueDate !== undefined ? request.dueDate : dates.dueDate;
      if (startDate !== null && dueDate !== null && startDate > dueDate) {
        return invalid({
          [request.startDate !== undefined ? "startDate" : "dueDate"]: [TASK_DATE_ORDER_MESSAGE],
        });
      }
    }
  }

  const changes: GuardedMutationChanges<"task"> = {};
  for (const field of requested) {
    changes[COLUMN_OF_FIELD[field]] = request[field] ?? null;
  }
  if (request.title !== undefined) {
    changes.title_normalized = normalizeName(request.title);
  }
  const conditions: GuardedRootCondition[] = [...baseConditions(), ...eligibleMembers([request.reviewerUserId])];
  if (viaCreatorGrant) {
    conditions.push({ kind: "task_in_statuses", statuses: ["backlog"] });
  }
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_OPERATIONS.updated,
    resourceTable: "task",
    resourceId: current.id,
    expectedVersion: request.expectedVersion,
    changes,
    children: [taskActivityChild({ kind: "updated" })],
    rootConditions: conditions,
  });
  // The creator grant ends when the task leaves `backlog`.
  return settle(db, scope, result, { reviewerUserId: request.reviewerUserId }, () => FORBIDDEN);
}

/**
 * `PUT /api/v1/tasks/:taskId/assignee` (`B02-L2-03`, `B02-L2-04`): leaders
 * only; the status is kept; `null` unassigns, only in `backlog`; the new
 * assignee gets `task_assigned` unless they are the actor.
 */
export async function assignTask(d1: D1Database, command: AssignTaskCommand): Promise<TaskCommandOutcome> {
  const prepared = await prepareCommand(d1, command, assignTaskRequestSchema, isTaskLeader);
  if (!prepared.ok) {
    return prepared.outcome;
  }
  const { db, scope, idempotencyKey, request } = prepared;
  const loaded = await loadForCommand(db, scope, command.taskId, request.expectedVersion);
  if (!loaded.ok) {
    return loaded.outcome;
  }
  const { task: current, pinned } = loaded;
  const { assigneeUserId } = request;

  if (pinned) {
    if (assigneeUserId === null && current.assigneeUserId === null) {
      return invalid({ assigneeUserId: [TASK_ALREADY_UNASSIGNED_MESSAGE] });
    }
    if (assigneeUserId === null && current.status !== "backlog") {
      return invalid({ assigneeUserId: [TASK_UNASSIGN_OUTSIDE_BACKLOG_MESSAGE] }, TASK_UNASSIGN_OUTSIDE_BACKLOG_REASON);
    }
    if (assigneeUserId !== null && assigneeUserId === current.assigneeUserId) {
      return invalid({ assigneeUserId: [TASK_ALREADY_ASSIGNED_MESSAGE] });
    }
    if (assigneeUserId !== null && assigneeUserId === current.reviewerUserId) {
      return invalid({ assigneeUserId: [TASK_REVIEWER_IS_ASSIGNEE_MESSAGE] });
    }
  }

  const children: GuardedChildStatement<"task">[] = [
    taskActivityChild({ kind: "assigned" }),
    ...notificationChildren("task", {
      actorId: scope.userId,
      kind: "task_assigned",
      recipientUserIds: [assigneeUserId],
    }),
  ];
  const conditions: GuardedRootCondition[] =
    assigneeUserId === null
      ? [...baseConditions(), { kind: "task_in_statuses", statuses: ["backlog"] }]
      : [...baseConditions(), ...eligibleMembers([assigneeUserId])];
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_OPERATIONS.assigned,
    resourceTable: "task",
    resourceId: current.id,
    expectedVersion: request.expectedVersion,
    changes: { assignee_user_id: assigneeUserId },
    children,
    rootConditions: conditions,
  });
  return settle(db, scope, result, { assigneeUserId }, () =>
    invalid({ assigneeUserId: [TASK_UNASSIGN_OUTSIDE_BACKLOG_MESSAGE] }, TASK_UNASSIGN_OUTSIDE_BACKLOG_REASON),
  );
}
