import { epochMsToInstant } from "@dotteam/shared";
import {
  CHECKLIST_LEADER_FIELDS,
  TASK_FLOW_REJECTION_REASONS,
  createChecklistItemRequestSchema,
  deleteChecklistItemRequestSchema,
  updateChecklistItemRequestSchema,
} from "@dotteam/shared/contracts/tasks";
import { and, eq, sql } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import type { GuardedMutationChanges } from "../../db/guarded-columns";
import { taskChecklistItem } from "../../db/schema";
import { taskActivityChild } from "../execution/task-activity";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
} from "../guarded-mutation";
import type { VisibleTask } from "../permissions/task-visibility";
import { isTaskLeader, projectAcceptsTaskWrites } from "./task-authority";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  committedPayloadOf,
  decided,
  findCommittedCommand,
  isItemEditableStatus,
  isPathId,
  itemConditions,
  loadFlowCommand,
  ownField,
  payloadChildren,
  payloadColumn,
  rejected,
  settleFlow,
  settlePrepared,
  type PreparedTaskFlowCommand,
  type TaskFlowCommandBase,
  type TaskFlowOutcome,
} from "./task-flow-command";

// Task checklist (TASK-063, `domain.task-flow`, `B02-L2-07`): acceptance
// criteria are the `required` items. Leaders create, edit (label, required,
// position) and delete items; the assignee or a leader toggles `completed`.
// Every write is refused (422 `TASK_LOCKED`) unless the task is `backlog`,
// `ready` or `in_progress`, on the fresh read and in SQL (`task_in_statuses`),
// so the criteria of a task under review or done cannot change; deleting a
// required item could otherwise satisfy `task_criteria_satisfied`. A create
// or an edit is a guarded write of the item; a delete is a guarded write of
// the task (pinned to the TASK version) whose `task_checklist_item` delete
// child always matches the item id, plus a `checklist_changed` activity
// naming the deleted item's id and label.

export const TASK_CHECKLIST_OPERATIONS = {
  created: "task_checklist_item.created",
  updated: "task_checklist_item.updated",
  deleted: "task.checklist_item_deleted",
} as const;

export type CreateChecklistItemCommand = TaskFlowCommandBase;

export interface ChangeChecklistItemCommand extends TaskFlowCommandBase {
  itemId: string;
}

const TASK_LOCKED: TaskFlowOutcome = rejected(TASK_FLOW_REJECTION_REASONS.taskLocked);

/** The rules over the task every checklist write shares, at the version decided over. */
function checklistStateRefusal(task: Pick<VisibleTask, "projectLifecycle" | "status">): TaskFlowOutcome | null {
  if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
    return rejected(TASK_FLOW_REJECTION_REASONS.projectClosed);
  }
  return isItemEditableStatus(task.status) ? null : TASK_LOCKED;
}

/** The position after the task's last item (0 for the first). */
async function nextChecklistPosition(db: DotteamDb, taskId: string): Promise<number> {
  const [row] = await db
    .select({ next: sql<number>`COALESCE(MAX(${taskChecklistItem.position}) + 1, 0)` })
    .from(taskChecklistItem)
    .where(eq(taskChecklistItem.taskId, taskId));
  return Number(row?.next ?? 0);
}

/** Checks of `POST /api/v1/tasks/:taskId/checklist` (leaders), then the guarded create. */
export async function prepareCreateChecklistItem(
  d1: D1Database,
  command: CreateChecklistItemCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, createChecklistItemRequestSchema, isTaskLeader);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  const committed = committedPayloadOf(
    await findCommittedCommand(db, scope.userId, idempotencyKey),
    TASK_CHECKLIST_OPERATIONS.created,
    "task_checklist_item",
  );
  const replay = committed !== null && payloadColumn(committed, "values", "task_id") === task.id;
  if (!replay) {
    const refusal = checklistStateRefusal(task);
    if (refusal !== null) {
      return decided(refusal);
    }
  }
  const committedPosition = payloadColumn(committed, "values", "position");
  const position =
    request.position ??
    (replay && typeof committedPosition === "number" ? committedPosition : await nextChecklistPosition(db, task.id));
  const guardedCommand: GuardedCreateCommand<"task_checklist_item"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_CHECKLIST_OPERATIONS.created,
    resourceTable: "task_checklist_item",
    values: { task_id: task.id, label: request.label, required: request.required === true ? 1 : 0, position },
    children: [taskActivityChild({ kind: "checklist_changed" })],
    rootConditions: itemConditions(),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedCreate(d1, guardedCommand), {
        statusCondition: TASK_LOCKED,
        writesItem: true,
      }),
  };
}

/** `POST /api/v1/tasks/:taskId/checklist`. */
export async function createChecklistItem(
  d1: D1Database,
  command: CreateChecklistItemCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareCreateChecklistItem(d1, command));
}

interface LoadedChecklistItem {
  id: string;
  label: string;
  completedAt: string | null;
  version: number;
}

/** One checklist item of `taskId` (the task already passed the predicate), or `null`. */
async function loadChecklistItem(db: DotteamDb, taskId: string, itemId: string): Promise<LoadedChecklistItem | null> {
  if (!isPathId(itemId)) {
    return null;
  }
  const [row] = await db
    .select({
      id: taskChecklistItem.id,
      label: taskChecklistItem.label,
      completedAt: taskChecklistItem.completedAt,
      version: taskChecklistItem.version,
    })
    .from(taskChecklistItem)
    .where(and(eq(taskChecklistItem.id, itemId), eq(taskChecklistItem.taskId, taskId)))
    .limit(1);
  return row ?? null;
}

/**
 * Checks of `PATCH /api/v1/tasks/:taskId/checklist/:itemId`, then the guarded
 * update. Label, required and position are leader fields; `completed` is the
 * assignee's or a leader's. Toggling to the state the item is already in
 * keeps its completion time and author.
 */
export async function prepareUpdateChecklistItem(
  d1: D1Database,
  command: ChangeChecklistItemCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, updateChecklistItemRequestSchema);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  const item = await loadChecklistItem(db, task.id, command.itemId);
  if (item === null) {
    return decided(NOT_FOUND);
  }
  const leader = isTaskLeader(scope);
  const leaderFieldRequested = CHECKLIST_LEADER_FIELDS.some((field) => request[field] !== undefined);
  if ((leaderFieldRequested && !leader) || (request.completed !== undefined && !leader && task.assigneeUserId !== scope.userId)) {
    return decided(FORBIDDEN);
  }
  if (request.expectedVersion > item.version) {
    return decided(VERSION_CONFLICT);
  }
  const committed = committedPayloadOf(
    await findCommittedCommand(db, scope.userId, idempotencyKey),
    TASK_CHECKLIST_OPERATIONS.updated,
    "task_checklist_item",
    item.id,
  );
  const pinned = committed === null && request.expectedVersion === item.version;
  if (pinned) {
    const refusal = checklistStateRefusal(task);
    if (refusal !== null) {
      return decided(refusal);
    }
  }

  const changes: GuardedMutationChanges<"task_checklist_item"> = {};
  if (request.label !== undefined) changes.label = request.label;
  if (request.required !== undefined) changes.required = request.required ? 1 : 0;
  if (request.position !== undefined) changes.position = request.position;
  if (committed !== null) {
    // The completion pair exactly as committed (or absent when it did not change).
    const completedAt = payloadColumn(committed, "changes", "completed_at");
    if (completedAt !== undefined) {
      changes.completed_at = typeof completedAt === "string" ? completedAt : null;
      changes.completed_by_user_id = typeof completedAt === "string" ? scope.userId : null;
    }
  } else if (request.completed !== undefined && request.completed !== (item.completedAt !== null)) {
    changes.completed_at = request.completed ? epochMsToInstant(command.now ?? Date.now()) : null;
    changes.completed_by_user_id = request.completed ? scope.userId : null;
  }
  const guardedCommand: GuardedMutationCommand<"task_checklist_item"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_CHECKLIST_OPERATIONS.updated,
    resourceTable: "task_checklist_item",
    resourceId: item.id,
    expectedVersion: request.expectedVersion,
    changes,
    children: [taskActivityChild({ kind: "checklist_changed" })],
    rootConditions: itemConditions(),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        statusCondition: TASK_LOCKED,
        writesItem: true,
      }),
  };
}

/** `PATCH /api/v1/tasks/:taskId/checklist/:itemId`. */
export async function updateChecklistItem(
  d1: D1Database,
  command: ChangeChecklistItemCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareUpdateChecklistItem(d1, command));
}

/** The activity reason of a delete: the item's id and label. */
export function deletedChecklistItemReason(item: { id: string; label: string }): string {
  return `Deleted checklist item ${item.id}: ${item.label}`;
}

/** The deleted item's activity reason as committed, for the replay of a delete of `itemId`. */
function committedDeleteReason(payload: Record<string, unknown> | null, itemId: string): string | null {
  const children = payloadChildren(payload);
  const deletesItem = children.some(
    (child) =>
      ownField(child, "table") === "task_checklist_item" && ownField(ownField(child, "where"), "id") === itemId,
  );
  const reason = ownField(
    ownField(
      children.find((child) => ownField(child, "table") === "task_activity"),
      "values",
    ),
    "reason",
  );
  return deletesItem && typeof reason === "string" ? reason : null;
}

/**
 * Checks of `DELETE /api/v1/tasks/:taskId/checklist/:itemId` (leaders), then
 * the guarded task update pinned to the task's `expectedVersion`. The item
 * must belong to the task on the fresh read (else 404); the delete child
 * always names it, never the task's other items.
 */
export async function prepareDeleteChecklistItem(
  d1: D1Database,
  command: ChangeChecklistItemCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, deleteChecklistItemRequestSchema, isTaskLeader);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  if (!isPathId(command.itemId)) {
    return decided(NOT_FOUND);
  }
  if (request.expectedVersion > task.version) {
    return decided(VERSION_CONFLICT);
  }
  const committedReason = committedDeleteReason(
    committedPayloadOf(
      await findCommittedCommand(db, scope.userId, idempotencyKey),
      TASK_CHECKLIST_OPERATIONS.deleted,
      "task",
      task.id,
    ),
    command.itemId,
  );
  let reason = committedReason;
  if (committedReason === null && request.expectedVersion === task.version) {
    const item = await loadChecklistItem(db, task.id, command.itemId);
    if (item === null) {
      return decided(NOT_FOUND);
    }
    const refusal = checklistStateRefusal(task);
    if (refusal !== null) {
      return decided(refusal);
    }
    reason = deletedChecklistItemReason(item);
  }
  const guardedCommand: GuardedMutationCommand<"task"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_CHECKLIST_OPERATIONS.deleted,
    resourceTable: "task",
    resourceId: task.id,
    expectedVersion: request.expectedVersion,
    changes: {},
    children: [
      { kind: "delete", table: "task_checklist_item", where: { id: command.itemId } },
      taskActivityChild({ kind: "checklist_changed", ...(reason === null ? {} : { reason }) }),
    ],
    rootConditions: itemConditions(),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        statusCondition: TASK_LOCKED,
        writesItem: false,
      }),
  };
}

/** `DELETE /api/v1/tasks/:taskId/checklist/:itemId`. */
export async function deleteChecklistItem(
  d1: D1Database,
  command: ChangeChecklistItemCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareDeleteChecklistItem(d1, command));
}
