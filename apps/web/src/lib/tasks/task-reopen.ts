import { TASK_REOPEN_MAX_SUCCESSORS, type TransitionTaskRequest } from "@dotteam/shared/contracts/tasks";
import type { TaskStatus } from "@dotteam/shared";
import type { DotteamDb } from "../../db/client";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import { notificationChildren } from "../execution/notifications";
import { taskActivityChild, type TaskActivityChild } from "../execution/task-activity";
import {
  runGuardedComposite,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import type { ActorScope } from "../permissions/actor-scope";
import type { VisibleTask } from "../permissions/task-visibility";
import {
  VERSION_CONFLICT,
  baseConditions,
  invalid,
  settleFlow,
  type PreparedTaskFlowCommand,
} from "./task-flow-command";

// Reopen with dependent-completion and milestone invalidation (TASK-083,
// `domain.task-flow`, AC-03, `B03-L2-06`). `Reopen` (`done → in_progress`,
// reason required, sign-off authority) is ONE guarded composite, so either
// every row below moves or none does:
// - step 0, the reopened task: `done → in_progress`, a `status_changed`
//   activity with the reason and `task_reopened` to its assignee;
// - one step per transitive successor that is `done` or `in_review`, reached
//   through links whose successor is itself `done` or `in_review` (a bounded
//   recursive CTE, `LIMIT 21`): `→ in_progress` with its evidence, checklist
//   and assignee kept, a `dependency_invalidated` activity naming both
//   statuses and the reason, and the existing informational `task_reopened`
//   to its assignee;
// - one step per `verified` milestone with any of those tasks linked as
//   required (`milestone_task.required = 1`, the only links its verification
//   checks): `verified → active`, verification cleared, so progress is
//   recomputed on the next read. An optional link leaves it verified. A link
//   change after the read moves the milestone's version, so its pinned step
//   refuses with `409`.
// More than `TASK_REOPEN_MAX_SUCCESSORS` (20) successors is `422` before any
// write. Every step carries the version it was read at, and its source status
// as a condition, so a concurrent edit of any of them is `409` with nothing
// written. Step 0 also carries `task_reopen_successors_covered` and
// `task_reopen_milestones_covered`, so a successor submitted or accepted, or
// a required milestone verified, after the read (neither moves the reopened
// task's version) is `409` with nothing written too. A new link into a reopened task bumps that predecessor's version
// (the dependency create is a composite over both tasks), so a link added
// after the read also refuses the reopen. Notifications never reach the
// actor. Bounds: `1 + 20` task steps plus at most `21` milestone steps (one
// milestone per task) is `<= 42` of `MAX_COMPOSITE_STEPS` (50); `2` children
// per task step is `<= 42` of the composite-wide `MAX_CHILD_STATEMENTS` (50).
// The digest covers the request, so a retry of a committed reopen replays
// although the rows it derived have moved on.
// lazy: over 20 successors is refused; upgrade = a chunked saga.

/** Task statuses whose completion a reopen invalidates. */
const INVALIDATED_STATUSES = ["done", "in_review"] as const satisfies readonly TaskStatus[];

export const REOPEN_TOO_MANY_SUCCESSORS_MESSAGE = `Reopening would move more than ${TASK_REOPEN_MAX_SUCCESSORS} dependent tasks back to In progress. Reopen a later task in the chain first.`;

/** The transitive `done`/`in_review` successors of `?1` (never `?1` itself), at most 21 rows. */
const INVALIDATED_SUCCESSORS_CTE = `WITH RECURSIVE "invalidated"("task_id") AS (
    SELECT "first_link"."successor_task_id" FROM "task_dependency" AS "first_link"
      INNER JOIN "task" AS "first_task" ON "first_task"."id" = "first_link"."successor_task_id"
      WHERE "first_link"."predecessor_task_id" = ?1 AND "first_link"."successor_task_id" <> ?1
        AND "first_task"."status" IN (${INVALIDATED_STATUSES.map((status) => `'${status}'`).join(", ")})
    UNION
    SELECT "next_link"."successor_task_id" FROM "task_dependency" AS "next_link"
      INNER JOIN "invalidated" ON "next_link"."predecessor_task_id" = "invalidated"."task_id"
      INNER JOIN "task" AS "next_task" ON "next_task"."id" = "next_link"."successor_task_id"
      WHERE "next_link"."successor_task_id" <> ?1
        AND "next_task"."status" IN (${INVALIDATED_STATUSES.map((status) => `'${status}'`).join(", ")})
    LIMIT ${TASK_REOPEN_MAX_SUCCESSORS + 1})`;

const INVALIDATED_SUCCESSORS_SQL = `${INVALIDATED_SUCCESSORS_CTE}
  SELECT "successor"."id", "successor"."status", "successor"."version", "successor"."assignee_user_id"
  FROM "invalidated" INNER JOIN "task" AS "successor" ON "successor"."id" = "invalidated"."task_id"
  ORDER BY "successor"."id"`;

/** Verified milestones requiring `?1` or one of its invalidated successors. */
const INVALIDATED_MILESTONES_SQL = `${INVALIDATED_SUCCESSORS_CTE}
  SELECT DISTINCT "linked_milestone"."id", "linked_milestone"."version"
  FROM "milestone_task" AS "milestone_link"
    INNER JOIN "milestone" AS "linked_milestone" ON "linked_milestone"."id" = "milestone_link"."milestone_id"
  WHERE "linked_milestone"."status" = 'verified'
    AND "milestone_link"."required" = 1
    AND ("milestone_link"."task_id" = ?1
      OR "milestone_link"."task_id" IN (SELECT "invalidated"."task_id" FROM "invalidated"))
  ORDER BY "linked_milestone"."id"`;

interface InvalidatedSuccessor {
  id: string;
  status: (typeof INVALIDATED_STATUSES)[number];
  version: number;
  assignee_user_id: string | null;
}

interface InvalidatedMilestone {
  id: string;
  version: number;
}

/** The rows one reopen would move, read in one snapshot. */
export async function readReopenInvalidation(
  d1: D1Database,
  taskId: string,
): Promise<{ successors: InvalidatedSuccessor[]; milestones: InvalidatedMilestone[] }> {
  const [successorRows, milestoneRows] = await d1.batch([
    d1.prepare(INVALIDATED_SUCCESSORS_SQL).bind(taskId),
    d1.prepare(INVALIDATED_MILESTONES_SQL).bind(taskId),
  ]);
  return {
    successors: (successorRows?.results ?? []) as InvalidatedSuccessor[],
    milestones: (milestoneRows?.results ?? []) as InvalidatedMilestone[],
  };
}

export interface ReopenInput {
  d1: D1Database;
  db: DotteamDb;
  scope: ActorScope;
  transport: MutationTransport;
  idempotencyKey: string;
  operation: string;
  request: TransitionTaskRequest;
  task: VisibleTask;
  /** The trimmed reopen reason; `null` only on a replay or a stale command the guard refuses anyway. */
  reason: string | null;
  /** Decided at `expectedVersion` with no committed receipt: the rows are read and moved. */
  pinned: boolean;
  statusChangedAt: string;
}

/** The guarded composite of a reopen and its outcome mapping. */
export async function prepareReopenComposite(input: ReopenInput): Promise<PreparedTaskFlowCommand> {
  const { d1, db, scope, task, request, reason } = input;
  const invalidation = input.pinned ? await readReopenInvalidation(d1, task.id) : { successors: [], milestones: [] };
  if (invalidation.successors.length > TASK_REOPEN_MAX_SUCCESSORS) {
    return { status: "resolved", outcome: invalid({ to: [REOPEN_TOO_MANY_SUCCESSORS_MESSAGE] }) };
  }
  const successorIds = invalidation.successors.map((successor) => successor.id);
  const milestoneIds = invalidation.milestones.map((milestone) => milestone.id);
  const activityReason = reason === null ? {} : { reason };
  const reopenedChildren: TaskActivityChild[] = [
    taskActivityChild({ kind: "status_changed", fromStatus: "done", toStatus: "in_progress", ...activityReason }),
  ];
  const steps: AnyGuardedUpdateCommandStep[] = [
    {
      resourceTable: "task",
      resourceId: task.id,
      expectedVersion: request.expectedVersion,
      changes: { status: "in_progress", status_changed_at: input.statusChangedAt },
      children: [
        ...reopenedChildren,
        ...notificationChildren("task", {
          actorId: scope.userId,
          kind: "task_reopened",
          recipientUserIds: [task.assigneeUserId],
        }),
      ],
      rootConditions: [
        ...baseConditions(),
        // Sign-off authority (`transitionTask` reopen): a leader, or the
        // designated reviewer who is not the assignee.
        { kind: "task_actor_eligible", allowReviewer: true },
        { kind: "task_in_statuses", statuses: ["done"] },
        { kind: "task_reopen_successors_covered", successorIds },
        { kind: "task_reopen_milestones_covered", successorIds, milestoneIds },
      ],
    },
    ...invalidation.successors.map(
      (successor): AnyGuardedUpdateCommandStep => ({
        resourceTable: "task",
        resourceId: successor.id,
        expectedVersion: successor.version,
        changes: { status: "in_progress", status_changed_at: input.statusChangedAt },
        children: [
          // The activity names both statuses; `taskActivityChild` keeps them
          // for `status_changed` only, so the child is written out here.
          {
            kind: "insert",
            table: "task_activity",
            values: {
              kind: "dependency_invalidated",
              from_status: successor.status,
              to_status: "in_progress",
              reason,
            },
          },
          ...notificationChildren("task", {
            actorId: scope.userId,
            kind: "task_reopened",
            recipientUserIds: [successor.assignee_user_id],
          }),
        ],
        rootConditions: [{ kind: "task_in_statuses", statuses: [successor.status] }],
      }),
    ),
    ...invalidation.milestones.map(
      (milestone): AnyGuardedUpdateCommandStep => ({
        resourceTable: "milestone",
        resourceId: milestone.id,
        expectedVersion: milestone.version,
        changes: { status: "active", verified_at: null, verified_by_user_id: null },
        rootConditions: [{ kind: "milestone_in_statuses", statuses: ["verified"] }],
      }),
    ),
  ];
  const composite: GuardedCompositeCommand = {
    actorId: scope.userId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: input.operation,
    steps,
    // Binds everything that decides the steps: the task, the target, the
    // reason as sent and the version the caller read.
    requestPayload: {
      taskId: task.id,
      to: request.to,
      reason: request.reason ?? null,
      expectedVersion: request.expectedVersion,
    },
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, invalidatedStepAsConflict(await runGuardedComposite(d1, composite)), {
        // The reopened task left `done`: the row is no longer the one decided over.
        statusCondition: VERSION_CONFLICT,
        writesItem: false,
      }),
  };
}

/** Step 0 conditions refusing rows completed or verified after the read. */
const REOPEN_COVERAGE_CONDITIONS: readonly string[] = [
  "task_reopen_successors_covered",
  "task_reopen_milestones_covered",
];

/**
 * A successor or milestone step (index > 0) that is missing, moved or no
 * longer in its read status, or a step 0 coverage condition that fails,
 * means the rows changed after the read: `409`, nothing written. Step 0
 * otherwise keeps the task-flow mapping.
 */
function invalidatedStepAsConflict(result: GuardedMutationResult): GuardedMutationResult {
  if (result.ok || (result.code !== "PRECONDITION_FAILED" && result.code !== "NOT_FOUND")) {
    return result;
  }
  const { stepIndex } = result;
  const laterStepChanged = stepIndex !== undefined && stepIndex > 0;
  const coverageFailed =
    result.code === "PRECONDITION_FAILED" && REOPEN_COVERAGE_CONDITIONS.includes(result.condition);
  if (laterStepChanged || coverageFailed) {
    return { ok: false, code: "VERSION_CONFLICT", currentVersion: 0, stepIndex: stepIndex ?? 0 };
  }
  return result;
}
