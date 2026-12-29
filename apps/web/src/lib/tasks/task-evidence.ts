import { epochMsToInstant } from "@dotteam/shared";
import {
  TASK_FLOW_REJECTION_REASONS,
  acceptTaskEvidenceRequestSchema,
  addTaskEvidenceRequestSchema,
  withdrawTaskEvidenceRequestSchema,
} from "@dotteam/shared/contracts/tasks";
import { and, eq, isNull } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import type { GuardedCreateValues } from "../../db/guarded-columns";
import { fileObject, fileRevision, taskEvidence, taskEvidenceProvenance } from "../../db/schema";
import { taskActivityChild } from "../execution/task-activity";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
} from "../guarded-mutation";
import type { ActorScope } from "../permissions/actor-scope";
import type { VisibleTask } from "../permissions/task-visibility";
import { isTaskLeader, projectAcceptsTaskWrites } from "./task-authority";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  committedPayloadOf,
  decided,
  findCommittedCommand,
  invalid,
  isItemEditableStatus,
  isPathId,
  itemConditions,
  loadFlowCommand,
  payloadColumn,
  rejected,
  settleFlow,
  settlePrepared,
  type PreparedTaskFlowCommand,
  type TaskFlowCommandBase,
  type TaskFlowOutcome,
} from "./task-flow-command";

// Task evidence (TASK-063, `domain.task-flow`, DEC-022 (3), `B02-L2-08`):
// append-only. `POST /api/v1/tasks/:taskId/evidence` by the assignee or a
// leader adds an http(s) URL (≤ 2048, no control character) or a revision of
// a live file the actor created: evidence grants project members read access
// to the file (TASK-058), so another member's file, a tombstoned file or an
// unknown revision is the same 422. `POST …/evidence/:evidenceId/withdraw` by
// the adder or a leader sets the withdrawal pair and keeps the row. Both are
// accepted only while the task is `backlog`, `ready` or `in_progress` (the
// evidence under review is frozen), checked on the fresh read and again in
// SQL (`task_in_statuses`), with `actor_sees_project` and
// `project_accepts_task_writes`. Authority (assignee, adder, leader) and the
// file's creator are decided on the fresh read: no guard kind covers them,
// and a file's creator never changes.
//
// TASK-129 (`B05-L1-07`, `B05-L2-04`): `POST …/evidence/:evidenceId/accept`
// turns GitHub candidate evidence into evidence. Only a person does it: the
// `owner`, a Director, a CTO or the task's designated reviewer, never the
// task's assignee whatever their role, re-checked in SQL by `task_actor_eligible`. The first acceptance
// wins in SQL (`evidence_is_candidate`). Like every evidence change it is
// accepted only before review (`B02-L2-08`). `task_activity` has no kind for it, so
// the history is its `audit_event`.

export const TASK_EVIDENCE_OPERATIONS = {
  added: "task_evidence.added",
  withdrawn: "task_evidence.withdrawn",
  accepted: "task_evidence.accepted",
} as const;

export const EVIDENCE_FILE_NOT_ALLOWED_MESSAGE = "Choose a file you uploaded that has not been deleted.";

export type AddTaskEvidenceCommand = TaskFlowCommandBase;

export interface WithdrawTaskEvidenceCommand extends TaskFlowCommandBase {
  evidenceId: string;
}

export type AcceptTaskEvidenceCommand = WithdrawTaskEvidenceCommand;

/** The assignee or a leader adds evidence. */
function canAddEvidence(scope: ActorScope, task: VisibleTask): boolean {
  return isTaskLeader(scope) || task.assigneeUserId === scope.userId;
}

/** `true` when `fileRevisionId` is a revision of a live file the actor created. */
export async function isOwnLiveFileRevision(db: DotteamDb, actorId: string, fileRevisionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: fileRevision.id })
    .from(fileRevision)
    .innerJoin(fileObject, eq(fileObject.id, fileRevision.fileObjectId))
    .where(
      and(
        eq(fileRevision.id, fileRevisionId),
        eq(fileObject.createdByUserId, actorId),
        isNull(fileObject.deletedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Checks of `POST /api/v1/tasks/:taskId/evidence`, then the guarded create. */
export async function prepareAddTaskEvidence(
  d1: D1Database,
  command: AddTaskEvidenceCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, addTaskEvidenceRequestSchema);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  if (!canAddEvidence(scope, task)) {
    return decided(FORBIDDEN);
  }
  const committed = committedPayloadOf(
    await findCommittedCommand(db, scope.userId, idempotencyKey),
    TASK_EVIDENCE_OPERATIONS.added,
    "task_evidence",
  );
  // A committed add for this task replays even if the task moved on since.
  const replay = committed !== null && payloadColumn(committed, "values", "task_id") === task.id;
  if (!replay) {
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
    if (!isItemEditableStatus(task.status)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.taskLocked));
    }
    if (request.kind === "file_revision" && !(await isOwnLiveFileRevision(db, scope.userId, request.fileRevisionId))) {
      return decided(invalid({ fileRevisionId: [EVIDENCE_FILE_NOT_ALLOWED_MESSAGE] }));
    }
  }
  const values: GuardedCreateValues<"task_evidence"> =
    request.kind === "external_url"
      ? { task_id: task.id, kind: "external_url", url: request.url, label: request.label ?? "" }
      : { task_id: task.id, kind: "file_revision", file_revision_id: request.fileRevisionId, label: request.label ?? "" };
  const guardedCommand: GuardedCreateCommand<"task_evidence"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_EVIDENCE_OPERATIONS.added,
    resourceTable: "task_evidence",
    values,
    children: [taskActivityChild({ kind: "evidence_added" })],
    rootConditions: itemConditions(),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedCreate(d1, guardedCommand), {
        statusCondition: rejected(TASK_FLOW_REJECTION_REASONS.taskLocked),
        writesItem: true,
      }),
  };
}

/** `POST /api/v1/tasks/:taskId/evidence`. */
export async function addTaskEvidence(d1: D1Database, command: AddTaskEvidenceCommand): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareAddTaskEvidence(d1, command));
}

interface LoadedEvidence {
  id: string;
  addedByUserId: string;
  withdrawnAt: string | null;
  version: number;
  /** `null` when a person added the evidence. */
  provenance: { acceptedAt: string | null } | null;
}

/** One evidence row of `taskId` (the task already passed the predicate), or `null`. */
async function loadTaskEvidence(db: DotteamDb, taskId: string, evidenceId: string): Promise<LoadedEvidence | null> {
  const [row] = await db
    .select({
      id: taskEvidence.id,
      addedByUserId: taskEvidence.addedByUserId,
      withdrawnAt: taskEvidence.withdrawnAt,
      version: taskEvidence.version,
      provenanceId: taskEvidenceProvenance.id,
      acceptedAt: taskEvidenceProvenance.acceptedAt,
    })
    .from(taskEvidence)
    .leftJoin(taskEvidenceProvenance, eq(taskEvidenceProvenance.taskEvidenceId, taskEvidence.id))
    .where(and(eq(taskEvidence.id, evidenceId), eq(taskEvidence.taskId, taskId)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const { provenanceId, acceptedAt, ...evidence } = row;
  return { ...evidence, provenance: provenanceId === null ? null : { acceptedAt } };
}

/** Checks of `POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw`, then the guarded update. */
export async function prepareWithdrawTaskEvidence(
  d1: D1Database,
  command: WithdrawTaskEvidenceCommand,
): Promise<PreparedTaskFlowCommand> {
  const prepared = await loadFlowCommand(d1, command, withdrawTaskEvidenceRequestSchema);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  const evidence = isPathId(command.evidenceId) ? await loadTaskEvidence(db, task.id, command.evidenceId) : null;
  if (evidence === null) {
    return decided(NOT_FOUND);
  }
  if (!isTaskLeader(scope) && evidence.addedByUserId !== scope.userId) {
    return decided(FORBIDDEN);
  }
  if (request.expectedVersion > evidence.version) {
    return decided(VERSION_CONFLICT);
  }
  const committed = committedPayloadOf(
    await findCommittedCommand(db, scope.userId, idempotencyKey),
    TASK_EVIDENCE_OPERATIONS.withdrawn,
    "task_evidence",
    evidence.id,
  );
  const committedWithdrawnAt = payloadColumn(committed, "changes", "withdrawn_at");
  if (committed === null && request.expectedVersion === evidence.version) {
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
    if (evidence.withdrawnAt !== null) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.evidenceWithdrawn));
    }
    if (!isItemEditableStatus(task.status)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.taskLocked));
    }
  }
  const guardedCommand: GuardedMutationCommand<"task_evidence"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_EVIDENCE_OPERATIONS.withdrawn,
    resourceTable: "task_evidence",
    resourceId: evidence.id,
    expectedVersion: request.expectedVersion,
    changes: {
      withdrawn_at:
        typeof committedWithdrawnAt === "string" ? committedWithdrawnAt : epochMsToInstant(command.now ?? Date.now()),
      withdrawn_by_user_id: scope.userId,
    },
    children: [taskActivityChild({ kind: "evidence_withdrawn" })],
    rootConditions: itemConditions(),
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        statusCondition: rejected(TASK_FLOW_REJECTION_REASONS.taskLocked),
        writesItem: true,
      }),
  };
}

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw`. */
export async function withdrawTaskEvidence(
  d1: D1Database,
  command: WithdrawTaskEvidenceCommand,
): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareWithdrawTaskEvidence(d1, command));
}

/** Checks of `POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept`, then the guarded update. */
export async function prepareAcceptTaskEvidence(
  d1: D1Database,
  command: AcceptTaskEvidenceCommand,
): Promise<PreparedTaskFlowCommand> {
  // The route is closed to tokens; this keeps every other caller out as well.
  if (command.transport !== "web") {
    return decided(FORBIDDEN);
  }
  const prepared = await loadFlowCommand(d1, command, acceptTaskEvidenceRequestSchema);
  if (!prepared.ok) {
    return decided(prepared.outcome);
  }
  const { db, scope, idempotencyKey, request, task } = prepared.loaded;
  const evidence = isPathId(command.evidenceId) ? await loadTaskEvidence(db, task.id, command.evidenceId) : null;
  if (evidence === null) {
    return decided(NOT_FOUND);
  }
  const mayReview = isTaskLeader(scope) || task.reviewerUserId === scope.userId;
  // Nobody accepts evidence of their own work, whatever their role.
  if (!mayReview || task.assigneeUserId === scope.userId) {
    return decided(FORBIDDEN);
  }
  if (request.expectedVersion > evidence.version) {
    return decided(VERSION_CONFLICT);
  }
  // A committed acceptance raised the version, so its retry never gets here.
  if (request.expectedVersion === evidence.version) {
    if (evidence.withdrawnAt !== null) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.evidenceWithdrawn));
    }
    if (evidence.provenance === null) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.evidenceNotCandidate));
    }
    if (evidence.provenance.acceptedAt !== null) {
      return decided(VERSION_CONFLICT);
    }
    if (!projectAcceptsTaskWrites(task.projectLifecycle)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.projectClosed));
    }
    if (!isItemEditableStatus(task.status)) {
      return decided(rejected(TASK_FLOW_REJECTION_REASONS.taskLocked));
    }
  }
  const guardedCommand: GuardedMutationCommand<"task_evidence"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: TASK_EVIDENCE_OPERATIONS.accepted,
    resourceTable: "task_evidence",
    resourceId: evidence.id,
    expectedVersion: request.expectedVersion,
    changes: {},
    children: [{ kind: "update", table: "task_evidence_provenance" }],
    rootConditions: [
      ...itemConditions(),
      { kind: "task_actor_eligible", allowReviewer: true, refuseAssignee: true },
      { kind: "evidence_is_candidate" },
    ],
  };
  return {
    status: "ready",
    commit: async () =>
      settleFlow(db, scope, task.id, await runGuardedMutation(d1, guardedCommand), {
        statusCondition: rejected(TASK_FLOW_REJECTION_REASONS.taskLocked),
        writesItem: true,
      }),
  };
}

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept`. */
export async function acceptTaskEvidence(d1: D1Database, command: AcceptTaskEvidenceCommand): Promise<TaskFlowOutcome> {
  return settlePrepared(await prepareAcceptTaskEvidence(d1, command));
}
