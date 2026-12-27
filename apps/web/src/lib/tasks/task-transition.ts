import {
  epochMsToInstant,
  transitionTask,
  type Actor,
  type Blocker,
  type TaskEvidence,
  type TaskStatus,
  type TaskTransitionKind,
} from "@dotteam/shared";
import { PAT_REFUSED_TRANSITION_TARGETS } from "@dotteam/shared/contracts/integrations";
import {
  TASK_FLOW_REJECTION_REASONS,
  TASK_STATUSES,
  transitionTaskRequestSchema,
} from "@dotteam/shared/contracts/tasks";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { noUnacceptedProvenanceSql } from "../../db/guarded-columns";
import {
  TASK_COMPLETE_PREDECESSOR_STATUSES,
  type GuardedRootCondition,
} from "../../db/guarded-root-conditions";
import {
  blocker,
  fileObject,
  fileRevision,
  task as taskTable,
  taskChecklistItem,
  taskDependency,
  taskEvidence,
} from "../../db/schema";
import { notificationChildren, type NotificationKindOf } from "../execution/notifications";
import { taskActivityChild } from "../execution/task-activity";
import { runGuardedMutation, type GuardedMutationCommand } from "../guarded-mutation";
import type { VisibleTask } from "../permissions/task-visibility";
import { isTaskLeader, projectAcceptsTaskWrites } from "./task-authority";
import {
  FORBIDDEN,
  VERSION_CONFLICT,
  baseConditions,
  committedPayloadOf,
  decided,
  findCommittedCommand,
  invalid,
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
import { prepareReopenComposite } from "./task-reopen";

// Task status transitions (TASK-063, `domain.task-flow`, AC-03, AC-05,
// AC-INT-04, DEC-020, DEC-022): `POST /api/v1/tasks/:taskId/transitions`
// `{ to, reason?, expectedVersion }`. `transitionTask` from `packages/shared`
// (TASK-003) decides authority and every gate over the task as loaded at
// `expectedVersion`; ready evidence enters it as the non-withdrawn evidence
// rows plus ONE aggregate checklist item (`required`: the task has a
// required item; `completed`: none of them is incomplete), never one item per
// row. The guarded `task` update then re-checks in SQL: `task_in_statuses`
// for the source status always, `task_has_ready_evidence` on submit, and
// `task_criteria_satisfied` plus `task_no_open_required_blocker` on accept,
// so a withdrawal, checklist change or blocker landing after the read makes
// the write a no-op (422 `TRANSITION_REJECTED` naming the gate). The
// `task_activity` child records the prior status of the row written over
// (pinned by `expectedVersion` and `task_in_statuses`), never a request
// value. Notifications (`B02-L2-06`): `review_requested` to the designated
// reviewer, else the project's accountable owner; `changes_requested`,
// `task_accepted` and `task_reopened` to the assignee; never the actor.
// `request_changes` keeps assignee and evidence: only `status` and
// `status_changed_at` change.
//
// TASK-083 (`B03-L2-06`): `Start` with a predecessor that is not `done` or
// `canceled` is `422 DEPENDENCY_INCOMPLETE`, re-checked in SQL
// (`task_predecessors_complete`), unless the request carries
// `dependencyOverrideReason`. That override is leader-only (a `Staff` override
// is `403`, re-checked in SQL by `task_actor_eligible`), applies to `Start`
// only (`422` otherwise) and records a `dependency_override` activity with
// the reason when a predecessor was incomplete at the version decided over.
// `Reopen` is one guarded composite that also invalidates dependent
// completions and verified milestones (`task-reopen.ts`).

export const TASK_TRANSITION_OPERATION = "task.transitioned";

/** Notification of each transition that sends one. */
const TRANSITION_NOTIFICATIONS: Partial<Record<TaskTransitionKind, NotificationKindOf<"task">>> = {
  submit_for_review: "review_requested",
  request_changes: "changes_requested",
  accept: "task_accepted",
  reopen: "task_reopened",
};

export interface TransitionTaskCommand extends TaskFlowCommandBase {
  /**
   * Only the local dev seed sets this: its `cli` transport is a script run by
   * the operator, not a token. Never set it for a request.
   */
  operatorScript?: true;
}

/**
 * Finishing or canceling a task is a person's decision (DEC-022, `B05-L1-05`):
 * no token does it on any transport. The gate cannot see the body, so this is
 * the one check for REST, MCP and dry runs.
 */
function refusesTokenTarget(command: TransitionTaskCommand, to: TaskStatus): boolean {
  return (
    command.transport !== "web" &&
    command.operatorScript !== true &&
    (PAT_REFUSED_TRANSITION_TARGETS as readonly TaskStatus[]).includes(to)
  );
}

/** The inputs of `transitionTask` read from D1 for the submit and accept gates. */
export interface TransitionGateState {
  evidence: TaskEvidence[];
  blockers: Blocker[];
  criteriaSatisfied: boolean;
}

/**
 * Reads the gate inputs of one task in one snapshot: non-withdrawn evidence,
 * without GitHub evidence no person accepted yet
 * (a file is ready unless tombstoned; every stored revision passed upload
 * validation), the checklist as one aggregate item, and the blockers.
 */
export async function readTransitionGates(db: DotteamDb, taskId: string): Promise<TransitionGateState> {
  const [evidenceRows, checklistRows, blockerRows] = await db.batch([
    db
      .select({
        evidenceKind: taskEvidence.kind,
        evidenceUrl: taskEvidence.url,
        evidenceRevisionId: taskEvidence.fileRevisionId,
        fileDeletedAt: fileObject.deletedAt,
      })
      .from(taskEvidence)
      .leftJoin(fileRevision, eq(fileRevision.id, taskEvidence.fileRevisionId))
      .leftJoin(fileObject, eq(fileObject.id, fileRevision.fileObjectId))
      .where(
        and(
          eq(taskEvidence.taskId, taskId),
          isNull(taskEvidence.withdrawnAt),
          sql.raw(noUnacceptedProvenanceSql("task_evidence")),
        ),
      ),
    db
      .select({ itemRequired: taskChecklistItem.required, itemCompletedAt: taskChecklistItem.completedAt })
      .from(taskChecklistItem)
      .where(eq(taskChecklistItem.taskId, taskId)),
    db
      .select({
        blockerId: blocker.id,
        blockerRequired: blocker.required,
        blockerCritical: blocker.critical,
        blockerCreatedAt: blocker.createdAt,
        blockerResolvedAt: blocker.resolvedAt,
        blockerStatus: blocker.status,
      })
      .from(blocker)
      .where(eq(blocker.taskId, taskId)),
  ]);
  const required = checklistRows.filter((row) => row.itemRequired);
  const criteriaSatisfied = required.every((row) => row.itemCompletedAt !== null);
  const evidence: TaskEvidence[] = evidenceRows.map((row): TaskEvidence =>
    row.evidenceKind === "external_url"
      ? { kind: "external_url", url: row.evidenceUrl ?? "" }
      : {
          kind: "file_revision",
          file_revision_id: row.evidenceRevisionId ?? "",
          validation_state: row.fileDeletedAt === null ? "validated" : "failed",
        },
  );
  evidence.push({
    kind: "checklist",
    checklist_id: taskId,
    required: required.length > 0,
    completed: criteriaSatisfied,
  });
  return {
    evidence,
    criteriaSatisfied,
    blockers: blockerRows.map((row) => ({
      id: row.blockerId,
      required: row.blockerRequired,
      critical: row.blockerCritical,
      opened_at: row.blockerCreatedAt,
      // `mitigating` is still open; only `resolved` closes a blocker.
      resolved_at: row.blockerStatus === "resolved" ? (row.blockerResolvedAt ?? row.blockerCreatedAt) : null,
    })),
  };
}

/**
 * Gate inputs that pass every gate: a replayed or stale command is checked
 * for authority only, because the guard replays its receipt or answers 409.
 */
const PASSING_GATES: TransitionGateState = {
  evidence: [{ kind: "checklist", checklist_id: "replay", required: true, completed: true }],
  blockers: [],
  criteriaSatisfied: true,
};

/** What a committed transition derived on the server, read back for its replay. */
interface CommittedTransition {
  fromStatus: TaskStatus;
  statusChangedAt: string;
  recipientUserIds: string[];
  /** The reason of a committed `dependency_override` activity, else `null`. */
  overrideReason: string | null;
}

export const DEPENDENCY_OVERRIDE_START_ONLY_MESSAGE = "Only Start can override an incomplete dependency.";

/** Whether a predecessor of the task is neither `done` nor `canceled`. */
async function hasIncompletePredecessor(db: DotteamDb, taskId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: taskDependency.id })
    .from(taskDependency)
    .innerJoin(taskTable, eq(taskTable.id, taskDependency.predecessorTaskId))
    .where(
      and(
        eq(taskDependency.successorTaskId, taskId),
        notInArray(taskTable.status, [...TASK_COMPLETE_PREDECESSOR_STATUSES]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return (TASK_STATUSES as readonly unknown[]).includes(value);
}

function committedTransition(payload: Record<string, unknown> | null): CommittedTransition | null {
  const statusChangedAt = payloadColumn(payload, "changes", "status_changed_at");
  const children = payloadChildren(payload);
  const fromStatus = ownField(
    ownField(
      children.find((child) => ownField(child, "table") === "task_activity"),
      "values",
    ),
    "from_status",
  );
  if (typeof statusChangedAt !== "string" || !isTaskStatus(fromStatus)) {
    return null;
  }
  const recipientUserIds = children
    .filter((child) => ownField(child, "table") === "notification")
    .map((child) => ownField(ownField(child, "values"), "recipient_user_id"))
    .filter((userId): userId is string => typeof userId === "string");
  const overrideReason = ownField(
    ownField(
      children.find(
        (child) =>
          ownField(child, "table") === "task_activity" &&
          ownField(ownField(child, "values"), "kind") === "dependency_override",
      ),
      "values",
    ),
    "reason",
  );
  return {
    fromStatus,
    statusChangedAt,
    recipientUserIds,
    overrideReason: typeof overrideReason === "string" ? overrideReason : null,
  };
}

/** Who a transition notifies (`B02-L2-06`); the builder drops the actor. */
function transitionRecipient(kind: TaskTransitionKind, task: VisibleTask): string | null {
  if (kind === "submit_for_review") {
    return task.reviewerUserId ?? task.projectOwnerUserId;
  }
  return task.assigneeUserId;
}

/**
 * The SQL re-check of the shared gates of `kind`, plus the source status. A
 * `Start` re-checks the predecessors unless it overrides them, and an
 * override request re-checks the leader.
 */
function transitionConditions(
  kind: TaskTransitionKind | null,
  fromStatus: TaskStatus,
  dependencies: { overrideRequested: boolean; overridden: boolean },
): GuardedRootCondition[] {
  const conditions: GuardedRootCondition[] = [
    ...baseConditions(),
    { kind: "task_in_statuses", statuses: [fromStatus] },
  ];
  if (dependencies.overrideRequested) {
    conditions.push({ kind: "task_actor_eligible", allowReviewer: false });
  }
  if (kind === "start" && !dependencies.overridden) {
    conditions.push({ kind: "task_predecessors_complete" });
  }
  if (kind === "submit_for_review") {
    conditions.push({ kind: "task_has_ready_evidence" });
  }
  if (kind === "accept") {
    conditions.push({ kind: "task_criteria_satisfied" }, { kind: "task_no_open_required_blocker" });
  }
  return conditions;
}

/** Maps a `transitionTask` refusal of a pinned command to the API outcome. */
function refusal(
  error: { code: "FORBIDDEN" | "VALIDATION_FAILED" | "TRANSITION_REJECTED"; message: string },
  kind: TaskTransitionKind | null,
  gates: TransitionGateState,
): TaskFlowOutcome {
  switch (error.code) {
    case "FORBIDDEN":
      return FORBIDDEN;
    case "VALIDATION_FAILED":
      // A missing reason (reopen, cancel) or a missing assignee (triage, start, submit).
      return invalid({ [kind === "reopen" || kind === "cancel" ? "reason" : "to"]: [error.message] });
    case "TRANSITION_REJECTED":
      if (kind === "submit_for_review") {
        return rejected(TASK_FLOW_REJECTION_REASONS.evidenceRequired);
      }
      if (kind === "accept") {
        // `transitionTask` checks the blockers before the criteria.
        return rejected(
          gates.blockers.some((item) => item.resolved_at === null && (item.required || item.critical))
            ? TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen
            : TASK_FLOW_REJECTION_REASONS.criteriaNotSatisfied,
        );
      }
      return rejected(TASK_FLOW_REJECTION_REASONS.transitionNotAllowed);
  }
}

/** The transition kind of `from → to`, or `null` when it is not a transition. */
function transitionKindOf(from: TaskStatus, to: TaskStatus, actor: Actor): TaskTransitionKind | null {
  // `transitionTask` names the kind only on success; with passing gates and a
  // leader actor every legal pair succeeds except for a missing reason or assignee.
  const probe = transitionTask({
    task: { status: from, assignee_id: "probe-assignee", reviewer_id: null },
    to,
    actor: { ...actor, role: "owner" },
    reason: "probe",
    evidence: PASSING_GATES.evidence,
    blockers: [],
    criteria_satisfied: true,
  });
  return probe.ok ? probe.value.transition : null;
}

/** Checks of `POST /api/v1/tasks/:taskId/transitions`, then the guarded write. */
export async function prepareTransitionTask(
  d1: D1Database,
  command: TransitionTaskCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, transitionTaskRequestSchema);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  if (refusesTokenTarget(command, request.to)) {
    return decided(FORBIDDEN);
  }
  // A version the row has not reached cannot belong to a committed retry, and
  // writing at it would not be pinned to the row the decision was read from.
  if (request.expectedVersion > task.version) {
    return decided(VERSION_CONFLICT);
  }
  const committed = committedTransition(
    committedPayloadOf(
      await findCommittedCommand(db, scope.userId, idempotencyKey),
      TASK_TRANSITION_OPERATION,
      "task",
      task.id,
    ),
  );
  const pinned = committed === null && request.expectedVersion === task.version;
  const fromStatus = committed?.fromStatus ?? task.status;
  const actor: Actor = { id: scope.userId, role: scope.role, capabilities: [] };
  const gates = pinned ? await readTransitionGates(db, task.id) : PASSING_GATES;
  const decision = transitionTask({
    task: { status: fromStatus, assignee_id: task.assigneeUserId, reviewer_id: task.reviewerUserId },
    to: request.to,
    actor,
    reason: request.reason,
    evidence: gates.evidence,
    blockers: gates.blockers,
    criteria_satisfied: gates.criteriaSatisfied,
  });
  const kind = decision.ok ? decision.value.transition : transitionKindOf(fromStatus, request.to, actor);
  // Authority is rechecked on every path, also before a replay (docs/spec/07).
  if (!decision.ok && decision.error.code === "FORBIDDEN") {
    return decided(FORBIDDEN);
  }
  const overrideReason = request.dependencyOverrideReason ?? null;
  if (overrideReason !== null && !isTaskLeader(scope)) {
    return decided(FORBIDDEN);
  }
  if (overrideReason !== null && kind !== "start") {
    return decided(invalid({ dependencyOverrideReason: [DEPENDENCY_OVERRIDE_START_ONLY_MESSAGE] }));
  }
  let incompletePredecessor = false;
  if (pinned) {
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
    if (!decision.ok) {
      return decided(refusal(decision.error, kind, gates));
    }
    if (kind === "start") {
      incompletePredecessor = await hasIncompletePredecessor(db, task.id);
      if (incompletePredecessor && overrideReason === null) {
        return decided(rejected(TASK_FLOW_REJECTION_REASONS.dependencyIncomplete));
      }
    }
  }

  const reason = decision.ok ? decision.value.reason : (request.reason?.trim() ?? null) || null;
  const statusChangedAt = committed?.statusChangedAt ?? epochMsToInstant(command.now ?? Date.now());
  if (kind === "reopen") {
    return prepareReopenComposite({
      d1,
      db,
      scope,
      transport: command.transport,
      idempotencyKey,
      operation: TASK_TRANSITION_OPERATION,
      request,
      task,
      reason,
      pinned,
      statusChangedAt,
    });
  }
  // The override activity is written when a predecessor was incomplete at the
  // version decided over; a replay rebuilds it only when one was committed.
  let dependencyOverrideReason: string | null = incompletePredecessor ? overrideReason : null;
  if (committed !== null) {
    dependencyOverrideReason = committed.overrideReason === null ? null : overrideReason;
  }
  const notification = kind === null ? undefined : TRANSITION_NOTIFICATIONS[kind];
  const recipientUserIds = committed?.recipientUserIds ?? (kind === null ? [] : [transitionRecipient(kind, task)]);
  const guardedCommand: GuardedMutationCommand<"task"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_TRANSITION_OPERATION,
    resourceTable: "task",
    resourceId: task.id,
    expectedVersion: request.expectedVersion,
    changes: { status: request.to, status_changed_at: statusChangedAt },
    children: [
      taskActivityChild({
        kind: "status_changed",
        fromStatus,
        toStatus: request.to,
        ...(reason === null ? {} : { reason }),
      }),
      ...(dependencyOverrideReason === null
        ? []
        : [taskActivityChild({ kind: "dependency_override", reason: dependencyOverrideReason })]),
      ...(notification === undefined
        ? []
        : notificationChildren("task", { actorId: scope.userId, kind: notification, recipientUserIds })),
    ],
    rootConditions: transitionConditions(kind, fromStatus, {
      overrideRequested: overrideReason !== null,
      overridden: dependencyOverrideReason !== null,
    }),
    // An override reason sent with every predecessor already complete writes
    // no child, so the request itself is digested: another reason, or none,
    // under the same key is a payload mismatch. Requests without one keep the
    // write-derived digest.
    ...(overrideReason === null
      ? {}
      : {
          requestPayload: {
            to: request.to,
            reason: request.reason ?? null,
            dependencyOverrideReason: overrideReason,
            expectedVersion: request.expectedVersion,
          },
        }),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        // The source status moved on: the row is no longer the one decided over.
        statusCondition: VERSION_CONFLICT,
        writesItem: false,
      }),
  };
}

/** `POST /api/v1/tasks/:taskId/transitions`. */
export async function transitionTaskCommand(d1: D1Database, command: TransitionTaskCommand): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareTransitionTask(d1, command));
}
