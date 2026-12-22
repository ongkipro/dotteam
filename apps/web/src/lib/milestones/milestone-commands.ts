import { epochMsToInstant } from "@dotteam/shared";
import {
  PLAN_REJECTION_REASONS,
  updateMilestoneTasksRequestSchema,
  verifyMilestoneRequestSchema,
  type Milestone,
  type MilestoneListResponse,
  type MilestoneStatus,
} from "@dotteam/shared/contracts/milestones";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import {
  prepareGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  addFieldError,
  emptyFieldErrors,
  guardFieldErrors,
  invalid,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  settlePlanCommand,
  type PlanCommandBase,
  type PlanOutcome,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import {
  canApproveBaselineRevision,
  isProjectPlanLeader,
  loadPlanProject,
  projectAcceptsPlanWrites,
  type PlanProject,
} from "../projects/plan-project";
import { loadProjectSnapshots } from "../projects/project-snapshot";
import { projectProgressReport } from "./milestone-progress";
import {
  findMilestoneOfProject,
  listPeriodKpis,
  loadCurrentBaseline,
  loadMilestoneDetails,
  loadTaskMilestoneLinks,
  toMilestone,
} from "./milestone-read";

// Milestone reads and writes (`domain.milestones`, TASK-081, `B03-L2-05`,
// AC-05): `GET .../milestones` (`buildProjectProgressReport`, next milestone,
// server `allowedActions`), `POST .../milestones/:id/verify` and
// `PUT .../milestones/:id/tasks`. Both writes are leader-only (`Staff` 403)
// on an `active` milestone of a project that accepts writes; each is one
// guarded milestone update pinned to `expectedVersion` with audit, receipt and
// outbox, deciding in SQL: `actor_sees_project` (404),
// `eligible_project_owner_of_row` for the actor (403, the leader rule on the
// milestone's project), `project_accepts_task_writes` and
// `milestone_in_statuses` (422) and, for
// verification, `milestone_tasks_done` (422 `MILESTONE_TASKS_INCOMPLETE`: a
// linked required non-canceled task not `done`, or with an open required or
// critical blocker). Verification is binary (`verified_fraction` 1).

export const MILESTONE_OPERATIONS = {
  verified: "milestone.verified",
  tasksLinked: "milestone.tasks_changed",
} as const;

export const TASK_NOT_IN_PROJECT_MESSAGE = "Choose tasks of this project.";
export const TASK_IN_OTHER_MILESTONE_MESSAGE = "A task belongs to at most one milestone.";
export const TASK_NOT_LINKED_MESSAGE = "Unlink only tasks linked to this milestone.";

export interface MilestoneCommand extends PlanCommandBase {
  projectId: string;
  milestoneId: string;
}

export type MilestoneCommandOutcome = PlanOutcome<{ milestone: Milestone }>;

function milestoneAllowedActions(leaderOpen: boolean, status: MilestoneStatus): Milestone["allowedActions"] {
  const writable = leaderOpen && status === "active";
  return { verify: writable, editTasks: writable };
}

/** `GET /api/v1/projects/:projectId/milestones` for a project the caller sees. */
export async function readProjectMilestones(
  db: DotteamDb,
  scope: ActorScope,
  project: PlanProject,
  nowMs: number,
): Promise<MilestoneListResponse> {
  const snapshot = (await loadProjectSnapshots(db, [project], nowMs)).get(project.id);
  if (snapshot === undefined) {
    throw new Error("project without a snapshot");
  }
  const leader = isProjectPlanLeader(scope, project.teamIds);
  const leaderOpen = leader && projectAcceptsPlanWrites(project.lifecycle);
  const finite = project.reportingMode === "finite";
  const baselineVersion = snapshot.progress.reportingMode === "finite" ? snapshot.progress.baselineVersion : null;
  const details = await loadMilestoneDetails(
    db,
    project.id,
    snapshot.baselineMilestones.map((milestone) => milestone.id),
  );
  const milestones = snapshot.baselineMilestones.flatMap((entry) => {
    const detail = details.get(entry.id);
    return detail === undefined ? [] : [toMilestone(detail, entry.weight, milestoneAllowedActions(leaderOpen, detail.row.status))];
  });
  return {
    ok: true,
    progress: finite
      ? projectProgressReport({ reportingMode: "finite", baselineVersion, milestones: snapshot.baselineMilestones })
      : projectProgressReport({ reportingMode: "retainer", periodKpis: await listPeriodKpis(db, project.id) }),
    nextMilestone: snapshot.nextMilestone,
    milestones,
    projectVersion: project.version,
    allowedActions: {
      createBaseline:
        leaderOpen &&
        finite &&
        (baselineVersion === null || canApproveBaselineRevision(scope, project.requiresOwnerApproval)),
      managePeriodKpis: leaderOpen && !finite,
    },
    computedAt: epochMsToInstant(nowMs),
  };
}

/** One milestone as the caller sees it now, weighted as in the current baseline. */
async function milestoneView(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  milestoneId: string,
): Promise<Milestone | null> {
  const project = await loadPlanProject(db, scope, projectId);
  if (project === null) {
    return null;
  }
  const [details, baseline, stored] = await Promise.all([
    loadMilestoneDetails(db, projectId, [milestoneId]),
    loadCurrentBaseline(db, projectId),
    findMilestoneOfProject(db, projectId, milestoneId),
  ]);
  const detail = details.get(milestoneId);
  if (detail === undefined || stored === null) {
    return null;
  }
  const weight = baseline?.milestones.find((milestone) => milestone.id === milestoneId)?.weight ?? stored.weight;
  const leaderOpen = isProjectPlanLeader(scope, project.teamIds) && projectAcceptsPlanWrites(project.lifecycle);
  return toMilestone(detail, weight, milestoneAllowedActions(leaderOpen, detail.row.status));
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  result: GuardedMutationResult,
): Promise<MilestoneCommandOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        project_accepts_task_writes: rejected(PLAN_REJECTION_REASONS.projectClosed),
        milestone_in_statuses: rejected(PLAN_REJECTION_REASONS.milestoneNotActive),
        milestone_tasks_done: rejected(PLAN_REJECTION_REASONS.milestoneTasksIncomplete),
      },
      (errors) => guardFieldErrors(errors, {}, "add"),
    );
  }
  const milestone = await milestoneView(db, scope, projectId, result.result.resourceId);
  if (milestone === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    milestone,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

type LoadedMilestone =
  | {
      ok: true;
      db: DotteamDb;
      scope: ActorScope;
      project: PlanProject;
      milestone: { id: string; status: MilestoneStatus; version: number };
    }
  | { ok: false; outcome: MilestoneCommandOutcome };

/** Scope (403), the visible project and its milestone (404) and leader authority (403). */
async function loadLeaderMilestone(d1: D1Database, command: MilestoneCommand): Promise<LoadedMilestone> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: FORBIDDEN };
  }
  const project =
    isPathId(command.projectId) && isPathId(command.milestoneId)
      ? await loadPlanProject(db, scope, command.projectId)
      : null;
  const milestone = project === null ? null : await findMilestoneOfProject(db, project.id, command.milestoneId);
  if (project === null || milestone === null) {
    return { ok: false, outcome: NOT_FOUND };
  }
  if (!isProjectPlanLeader(scope, project.teamIds)) {
    return { ok: false, outcome: FORBIDDEN };
  }
  return { ok: true, db, scope, project, milestone };
}

/** State rules at the version read: a writable project and an `active` milestone (422). */
function milestoneStateRefusal(project: PlanProject, status: MilestoneStatus): MilestoneCommandOutcome | null {
  if (!projectAcceptsPlanWrites(project.lifecycle)) {
    return rejected(PLAN_REJECTION_REASONS.projectClosed);
  }
  if (status !== "active") {
    return rejected(PLAN_REJECTION_REASONS.milestoneNotActive);
  }
  return null;
}

function readyCommand(
  d1: D1Database,
  loaded: Extract<LoadedMilestone, { ok: true }>,
  guarded: GuardedMutationCommand<"milestone">,
): PreparedPlanCommand<MilestoneCommandOutcome> {
  return {
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuardedMutation(d1, guarded);
      return settle(
        loaded.db,
        loaded.scope,
        loaded.project.id,
        prepared.status === "resolved" ? prepared.result : await prepared.commit(),
      );
    },
  };
}

/** The guarded verification; `verified_at` is derived, so the digest covers the request only. */
export function buildVerifyMilestoneCommand(input: {
  actorId: string;
  transport: PlanCommandBase["transport"];
  idempotencyKey: string;
  milestoneId: string;
  expectedVersion: number;
  verifiedAt: string;
}): GuardedMutationCommand<"milestone"> {
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: MILESTONE_OPERATIONS.verified,
    resourceTable: "milestone",
    resourceId: input.milestoneId,
    expectedVersion: input.expectedVersion,
    changes: { status: "verified", verified_at: input.verifiedAt, verified_by_user_id: input.actorId },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "eligible_project_owner_of_row", userId: input.actorId },
      { kind: "project_accepts_task_writes" },
      { kind: "milestone_in_statuses", statuses: ["active"] },
      { kind: "milestone_tasks_done" },
    ],
    requestPayload: { milestoneId: input.milestoneId, expectedVersion: input.expectedVersion },
  };
}

/** Checks of `POST /api/v1/projects/:projectId/milestones/:milestoneId/verify`. */
export async function prepareVerifyMilestone(
  d1: D1Database,
  command: MilestoneCommand,
): Promise<PreparedPlanCommand<MilestoneCommandOutcome>> {
  const loaded = await loadLeaderMilestone(d1, command);
  if (!loaded.ok) {
    return { status: "resolved", outcome: loaded.outcome };
  }
  const parsed = parsePlanRequest(command, verifyMilestoneRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > loaded.milestone.version) {
    return { status: "resolved", outcome: VERSION_CONFLICT };
  }
  if (request.expectedVersion === loaded.milestone.version) {
    const refusal = milestoneStateRefusal(loaded.project, loaded.milestone.status);
    if (refusal !== null) {
      return { status: "resolved", outcome: refusal };
    }
  }
  return readyCommand(
    d1,
    loaded,
    buildVerifyMilestoneCommand({
      actorId: loaded.scope.userId,
      transport: command.transport,
      idempotencyKey,
      milestoneId: loaded.milestone.id,
      expectedVersion: request.expectedVersion,
      verifiedAt: epochMsToInstant(command.now ?? Date.now()),
    }),
  );
}

/** `POST /api/v1/projects/:projectId/milestones/:milestoneId/verify`. */
export async function verifyMilestone(d1: D1Database, command: MilestoneCommand): Promise<MilestoneCommandOutcome> {
  return settlePlanCommand(await prepareVerifyMilestone(d1, command));
}

/** Checks of `PUT /api/v1/projects/:projectId/milestones/:milestoneId/tasks` (`<= 25` adds and removes). */
export async function prepareUpdateMilestoneTasks(
  d1: D1Database,
  command: MilestoneCommand,
): Promise<PreparedPlanCommand<MilestoneCommandOutcome>> {
  const loaded = await loadLeaderMilestone(d1, command);
  if (!loaded.ok) {
    return { status: "resolved", outcome: loaded.outcome };
  }
  const parsed = parsePlanRequest(command, updateMilestoneTasksRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > loaded.milestone.version) {
    return { status: "resolved", outcome: VERSION_CONFLICT };
  }
  if (request.expectedVersion === loaded.milestone.version) {
    const refusal = milestoneStateRefusal(loaded.project, loaded.milestone.status);
    if (refusal !== null) {
      return { status: "resolved", outcome: refusal };
    }
    const links = await loadTaskMilestoneLinks(loaded.db, loaded.project.id, [
      ...request.add.map((item) => item.taskId),
      ...request.remove,
    ]);
    const fieldErrors = emptyFieldErrors();
    for (const { taskId } of request.add) {
      if (!links.projectTaskIds.has(taskId)) {
        addFieldError(fieldErrors, "add", TASK_NOT_IN_PROJECT_MESSAGE);
      } else if (links.linkedMilestone.has(taskId)) {
        addFieldError(fieldErrors, "add", TASK_IN_OTHER_MILESTONE_MESSAGE);
      }
    }
    for (const taskId of request.remove) {
      if (links.linkedMilestone.get(taskId) !== loaded.milestone.id) {
        addFieldError(fieldErrors, "remove", TASK_NOT_LINKED_MESSAGE);
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      return { status: "resolved", outcome: invalid(fieldErrors) };
    }
  }
  const children: GuardedChildStatement<"milestone">[] = [
    ...request.remove.map(
      (taskId): GuardedChildStatement<"milestone"> => ({ kind: "delete", table: "milestone_task", where: { task_id: taskId } }),
    ),
    ...request.add.map(
      ({ taskId, required }): GuardedChildStatement<"milestone"> => ({
        kind: "insert",
        table: "milestone_task",
        values: { task_id: taskId, required: required ? 1 : 0 },
      }),
    ),
  ];
  return readyCommand(d1, loaded, {
    actorId: loaded.scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: MILESTONE_OPERATIONS.tasksLinked,
    resourceTable: "milestone",
    resourceId: loaded.milestone.id,
    expectedVersion: request.expectedVersion,
    changes: {},
    children,
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "eligible_project_owner_of_row", userId: loaded.scope.userId },
      { kind: "project_accepts_task_writes" },
      { kind: "milestone_in_statuses", statuses: ["active"] },
    ],
  });
}

/** `PUT /api/v1/projects/:projectId/milestones/:milestoneId/tasks`. */
export async function updateMilestoneTasks(d1: D1Database, command: MilestoneCommand): Promise<MilestoneCommandOutcome> {
  return settlePlanCommand(await prepareUpdateMilestoneTasks(d1, command));
}
