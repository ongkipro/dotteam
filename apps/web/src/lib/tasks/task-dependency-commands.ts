import { wouldCreateDependencyCycle, type TaskDependency } from "@dotteam/shared";
import {
  TASK_FLOW_REJECTION_REASONS,
  createTaskDependencyRequestSchema,
  deleteTaskDependencyRequestSchema,
} from "@dotteam/shared/contracts/tasks";
import { and, eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { taskDependency } from "../../db/schema";
import { taskActivityChild } from "../execution/task-activity";
import {
  runGuardedComposite,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadVisibleTask } from "../permissions/task-visibility";
import { isTaskLeader, projectAcceptsTaskWrites } from "./task-authority";
import {
  NOT_FOUND,
  TASK_DEPENDENCY_CYCLE_MESSAGE,
  TASK_FLOW_STORED_DATA_MESSAGE,
  VERSION_CONFLICT,
  baseConditions,
  committedPayloadOf,
  decided,
  findCommittedCommand,
  invalid,
  isPathId,
  loadFlowCommand,
  ownField,
  payloadChildren,
  rejected,
  settleFlow,
  settlePrepared,
  type PreparedTaskFlowCommand,
  type TaskFlowCommandBase,
  type TaskFlowOutcome,
} from "./task-flow-command";

// Finish-to-start dependency commands (TASK-083, `domain.task-dependencies`,
// `B03-L2-06`). `:taskId` is the successor. Leaders only (`Staff` `403`,
// re-checked in SQL by `task_actor_eligible`); the project must accept task
// writes (`422 PROJECT_CLOSED`); the predecessor must be a task of the same
// project (`422`; the guard's scoped insert re-checks it); a self link, a
// duplicate and a link that closes a cycle are `422` (`wouldCreateDependencyCycle`
// over the links reachable from the successor, re-checked in SQL by
// `task_dependency_acyclic` so two concurrent opposite links never both commit).
//
// Create is one guarded composite over the successor (the `task_dependency`
// insert and a `dependency_added` activity, at the caller's `expectedVersion`)
// and the predecessor (a `dependency_added` activity at the version read), so
// the predecessor's version moves too: a reopen of the predecessor decided
// before the new link then refuses (`409`) instead of missing the new
// successor. Its digest covers the request; the new link's id is read back
// from the committed audit payload on a replay. Delete is one guarded update
// of the successor whose `task_dependency` delete child always matches the
// link id and the successor, plus a `dependency_removed` activity.

export const TASK_DEPENDENCY_OPERATIONS = {
  added: "task.dependency_added",
  removed: "task.dependency_removed",
} as const;

export const TASK_DEPENDENCY_SELF_MESSAGE = "A task cannot depend on itself.";
export const TASK_DEPENDENCY_DUPLICATE_MESSAGE = "This task already depends on that task.";
export const TASK_DEPENDENCY_PREDECESSOR_MESSAGE = "Choose a task of this project.";

export type CreateTaskDependencyCommand = TaskFlowCommandBase;

export interface DeleteTaskDependencyCommand extends TaskFlowCommandBase {
  dependencyId: string;
}

/**
 * The links reachable from `successorTaskId` (its successors, theirs, and so
 * on), as the edge list `wouldCreateDependencyCycle` reads.
 */
async function readReachableLinks(d1: D1Database, successorTaskId: string): Promise<TaskDependency[]> {
  const { results } = await d1
    .prepare(
      `WITH RECURSIVE "reached"("task_id") AS (
         SELECT ?1
         UNION
         SELECT "reach_link"."successor_task_id" FROM "task_dependency" AS "reach_link"
           INNER JOIN "reached" ON "reach_link"."predecessor_task_id" = "reached"."task_id")
       SELECT "link"."predecessor_task_id" AS "predecessor_id", "link"."successor_task_id" AS "successor_id"
       FROM "task_dependency" AS "link"
       WHERE "link"."predecessor_task_id" IN (SELECT "reached"."task_id" FROM "reached")
       ORDER BY "link"."id"`,
    )
    .bind(successorTaskId)
    .all<TaskDependency>();
  return results;
}

async function linkExists(db: DotteamDb, predecessorTaskId: string, successorTaskId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: taskDependency.id })
    .from(taskDependency)
    .where(
      and(eq(taskDependency.predecessorTaskId, predecessorTaskId), eq(taskDependency.successorTaskId, successorTaskId)),
    )
    .limit(1);
  return row !== undefined;
}

/** The link a committed create inserted: its id and predecessor, read from the audit payload. */
function committedLink(payload: Record<string, unknown> | null): { id: string; predecessorTaskId: string } | null {
  const values = ownField(
    payloadChildren(payload).find(
      (child) => ownField(child, "table") === "task_dependency" && ownField(child, "kind") === "insert",
    ),
    "values",
  );
  const id = ownField(values, "id");
  const predecessorTaskId = ownField(values, "predecessor_task_id");
  return typeof id === "string" && typeof predecessorTaskId === "string" ? { id, predecessorTaskId } : null;
}

/**
 * A failure on the predecessor step means it changed after the read (`409`);
 * a stored-data failure after the checks (a concurrent duplicate, a
 * predecessor that left the project) is a field error on `predecessorTaskId`.
 * Anything else keeps the task-flow mapping of `settleFlow`.
 */
function dependencyCreateOutcome(result: GuardedMutationResult): TaskFlowOutcome | null {
  if (result.ok) {
    return null;
  }
  if (
    (result.code === "PRECONDITION_FAILED" || result.code === "NOT_FOUND") &&
    result.stepIndex !== undefined &&
    result.stepIndex > 0
  ) {
    return VERSION_CONFLICT;
  }
  if (result.code === "VALIDATION_FAILED") {
    return invalid({ predecessorTaskId: [TASK_FLOW_STORED_DATA_MESSAGE] });
  }
  return null;
}

/** Checks of `POST /api/v1/tasks/:taskId/dependencies` (leaders), then the guarded composite. */
export async function prepareCreateTaskDependency(
  d1: D1Database,
  command: CreateTaskDependencyCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, createTaskDependencyRequestSchema, isTaskLeader);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  if (request.expectedVersion > task.version) {
    return decided(VERSION_CONFLICT);
  }
  const committed = committedLink(
    committedPayloadOf(
      await findCommittedCommand(db, scope.userId, idempotencyKey),
      TASK_DEPENDENCY_OPERATIONS.added,
      "task",
      task.id,
    ),
  );
  const pinned = committed === null && request.expectedVersion === task.version;
  const predecessorStep: AnyGuardedUpdateCommandStep[] = [];
  if (pinned) {
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
    if (request.predecessorTaskId === task.id) {
      return decided(invalid({ predecessorTaskId: [TASK_DEPENDENCY_SELF_MESSAGE] }));
    }
    // A hidden task and a task of another project read the same.
    const predecessor = await loadVisibleTask(db, scope, request.predecessorTaskId);
    if (predecessor === null || predecessor.projectId !== task.projectId) {
      return decided(invalid({ predecessorTaskId: [TASK_DEPENDENCY_PREDECESSOR_MESSAGE] }));
    }
    if (await linkExists(db, predecessor.id, task.id)) {
      return decided(invalid({ predecessorTaskId: [TASK_DEPENDENCY_DUPLICATE_MESSAGE] }));
    }
    const candidate: TaskDependency = { predecessor_id: predecessor.id, successor_id: task.id };
    if (wouldCreateDependencyCycle(await readReachableLinks(d1, task.id), candidate)) {
      return decided(invalid({ predecessorTaskId: [TASK_DEPENDENCY_CYCLE_MESSAGE] }));
    }
    predecessorStep.push({
      resourceTable: "task",
      resourceId: predecessor.id,
      expectedVersion: predecessor.version,
      changes: {},
      children: [taskActivityChild({ kind: "dependency_added" })],
    });
  }
  // A replay or a stale command writes nothing: the guard answers from the
  // receipt or with 409 on the successor step.
  const dependencyId = committed?.id ?? crypto.randomUUID();
  const predecessorTaskId = committed?.predecessorTaskId ?? request.predecessorTaskId;
  const steps: AnyGuardedUpdateCommandStep[] = [
    {
      resourceTable: "task",
      resourceId: task.id,
      expectedVersion: request.expectedVersion,
      changes: {},
      children: [
        { kind: "insert", table: "task_dependency", values: { id: dependencyId, predecessor_task_id: predecessorTaskId } },
        taskActivityChild({ kind: "dependency_added" }),
      ],
      rootConditions: [
        ...baseConditions(),
        { kind: "task_actor_eligible", allowReviewer: false },
        { kind: "task_dependency_acyclic", predecessorTaskId },
      ],
    },
    ...predecessorStep,
  ];
  return {
    status: "ready",
    commit: async () => {
      const result = await runGuardedComposite(d1, {
        actorId: scope.userId,
        transport: command.transport,
        idempotencyKey,
        operation: TASK_DEPENDENCY_OPERATIONS.added,
        steps,
        requestPayload: {
          taskId: task.id,
          predecessorTaskId: request.predecessorTaskId,
          expectedVersion: request.expectedVersion,
        },
      });
      const refused = dependencyCreateOutcome(result);
      if (refused !== null) {
        return refused;
      }
      const outcome = await settleFlow(db, scope, task.id, result, {
        statusCondition: VERSION_CONFLICT,
        writesItem: false,
      });
      if (!outcome.ok) {
        return outcome;
      }
      const itemId =
        outcome.replayed && committed === null
          ? (committedLink(
              committedPayloadOf(
                await findCommittedCommand(db, scope.userId, idempotencyKey),
                TASK_DEPENDENCY_OPERATIONS.added,
                "task",
                task.id,
              ),
            )?.id ?? dependencyId)
          : dependencyId;
      return { ...outcome, itemId };
    },
  };
}

/** `POST /api/v1/tasks/:taskId/dependencies`. */
export async function createTaskDependency(
  d1: D1Database,
  command: CreateTaskDependencyCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareCreateTaskDependency(d1, command));
}

/** Whether a committed delete under this key removed `dependencyId`. */
function committedDeleteOf(payload: Record<string, unknown> | null, dependencyId: string): boolean {
  return payloadChildren(payload).some(
    (child) =>
      ownField(child, "table") === "task_dependency" &&
      ownField(child, "kind") === "delete" &&
      ownField(ownField(child, "where"), "id") === dependencyId,
  );
}

/** Checks of `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` (leaders), then the guarded update. */
export async function prepareDeleteTaskDependency(
  d1: D1Database,
  command: DeleteTaskDependencyCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, deleteTaskDependencyRequestSchema, isTaskLeader);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  if (!isPathId(command.dependencyId)) {
    return decided(NOT_FOUND);
  }
  if (request.expectedVersion > task.version) {
    return decided(VERSION_CONFLICT);
  }
  const committed = committedDeleteOf(
    committedPayloadOf(
      await findCommittedCommand(db, scope.userId, idempotencyKey),
      TASK_DEPENDENCY_OPERATIONS.removed,
      "task",
      task.id,
    ),
    command.dependencyId,
  );
  if (!committed && request.expectedVersion === task.version) {
    const [link] = await db
      .select({ id: taskDependency.id })
      .from(taskDependency)
      .where(and(eq(taskDependency.id, command.dependencyId), eq(taskDependency.successorTaskId, task.id)))
      .limit(1);
    if (link === undefined) {
      return decided(NOT_FOUND);
    }
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
  }
  const guardedCommand: GuardedMutationCommand<"task"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_DEPENDENCY_OPERATIONS.removed,
    resourceTable: "task",
    resourceId: task.id,
    expectedVersion: request.expectedVersion,
    changes: {},
    children: [
      { kind: "delete", table: "task_dependency", where: { id: command.dependencyId } },
      taskActivityChild({ kind: "dependency_removed" }),
    ],
    rootConditions: [...baseConditions(), { kind: "task_actor_eligible", allowReviewer: false }],
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        statusCondition: VERSION_CONFLICT,
        writesItem: false,
      }),
  };
}

/** `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId`. */
export async function deleteTaskDependency(
  d1: D1Database,
  command: DeleteTaskDependencyCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareDeleteTaskDependency(d1, command));
}
