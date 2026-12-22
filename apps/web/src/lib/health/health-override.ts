import {
  PROJECT_REJECTION_REASONS,
  healthOverrideRequestSchema,
  type HealthOverrideView,
  type ProjectHealthResponse,
  type ProjectHealthView,
} from "@dotteam/shared/contracts/projects";
import { desc, eq, sql } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { projectHealthOverride, user } from "../../db/schema";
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
  guardFieldErrors,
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
  isProjectPlanLeader,
  loadPlanProject,
  projectAcceptsPlanWrites,
  type PlanProject,
} from "../projects/plan-project";
import { loadProjectSnapshots } from "../projects/project-snapshot";

// Project health read and the 7-day override (`domain.health`, TASK-081,
// `B03-L2-07`, DEC-022). `GET .../health` returns live WIB health (computed
// base always shown), the override history newest first and whether the
// caller may override. `POST .../health/override` is leader-only (`Staff`
// 403), needs a non-empty audited reason and is refused 422 `PROJECT_CLOSED`
// on a `completed`/`canceled` project. One guarded project update (pinned to
// `expectedVersion`) inserts the insert-only `project_health_override` row:
// the guard derives its actor, the actor's role from `member` and the expiry
// `now + 7 days` in SQL (no caller value), and the 0006 CHECK refuses any
// role but `owner`/`director`/`cto`. SQL also checks `actor_sees_project`
// (404), `eligible_project_owner_of_row` for the actor (403) and
// `project_accepts_task_writes` (422), with audit, receipt and outbox.

export const HEALTH_OVERRIDE_OPERATION = "project.health_overridden";
/** Newest overrides returned with the health read. */
export const HEALTH_HISTORY_LIMIT = 20;

export interface HealthOverrideCommand extends PlanCommandBase {
  projectId: string;
}

export type HealthOverrideOutcome = PlanOutcome<{ health: ProjectHealthView }>;

async function liveHealth(db: DotteamDb, project: PlanProject, nowMs: number): Promise<ProjectHealthView> {
  const snapshot = (await loadProjectSnapshots(db, [project], nowMs)).get(project.id);
  if (snapshot === undefined) {
    throw new Error("project without a snapshot");
  }
  return snapshot.health;
}

/** The project's overrides, newest first (expired ones included, for attribution history). */
async function overrideHistory(db: DotteamDb, projectId: string): Promise<HealthOverrideView[]> {
  const rows = await db
    .select({
      id: projectHealthOverride.id,
      health: projectHealthOverride.health,
      reason: projectHealthOverride.reason,
      actorUserId: projectHealthOverride.actorUserId,
      actorName: user.name,
      actorRole: projectHealthOverride.actorRole,
      recordedAt: projectHealthOverride.createdAt,
      expiresAt: projectHealthOverride.expiresAt,
    })
    .from(projectHealthOverride)
    .innerJoin(user, eq(user.id, projectHealthOverride.actorUserId))
    .where(eq(projectHealthOverride.projectId, projectId))
    .orderBy(desc(projectHealthOverride.createdAt), desc(sql`"project_health_override"."rowid"`))
    .limit(HEALTH_HISTORY_LIMIT);
  return rows.map((row) => ({
    id: row.id,
    health: row.health,
    reason: row.reason,
    actor: { id: row.actorUserId, name: row.actorName },
    actorRole: row.actorRole,
    recordedAt: row.recordedAt,
    expiresAt: row.expiresAt,
  }));
}

/** `GET /api/v1/projects/:projectId/health` for a project the caller sees. */
export async function readProjectHealth(
  db: DotteamDb,
  scope: ActorScope,
  project: PlanProject,
  nowMs: number,
): Promise<ProjectHealthResponse> {
  const [health, history] = await Promise.all([liveHealth(db, project, nowMs), overrideHistory(db, project.id)]);
  return {
    ok: true,
    health,
    history,
    projectVersion: project.version,
    allowedActions: {
      override: isProjectPlanLeader(scope, project.teamIds) && projectAcceptsPlanWrites(project.lifecycle),
    },
  };
}

export function buildHealthOverrideCommand(input: {
  actorId: string;
  transport: PlanCommandBase["transport"];
  idempotencyKey: string;
  projectId: string;
  expectedVersion: number;
  health: HealthOverrideView["health"];
  reason: string;
}): GuardedMutationCommand<"project"> {
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: HEALTH_OVERRIDE_OPERATION,
    resourceTable: "project",
    resourceId: input.projectId,
    expectedVersion: input.expectedVersion,
    changes: {},
    children: [{ kind: "insert", table: "project_health_override", values: { health: input.health, reason: input.reason } }],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "eligible_project_owner_of_row", userId: input.actorId },
      { kind: "project_accepts_task_writes" },
    ],
  };
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  result: GuardedMutationResult,
  nowMs: number,
): Promise<HealthOverrideOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        project_accepts_task_writes: rejected(PROJECT_REJECTION_REASONS.projectClosed),
      },
      (errors) => guardFieldErrors(errors, {}, "health"),
    );
  }
  const project = await loadPlanProject(db, scope, projectId);
  if (project === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    health: await liveHealth(db, project, nowMs),
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** Checks of `POST /api/v1/projects/:projectId/health/override`; `ready` runs the single guarded write. */
export async function prepareHealthOverride(
  d1: D1Database,
  command: HealthOverrideCommand,
): Promise<PreparedPlanCommand<HealthOverrideOutcome>> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { status: "resolved", outcome: FORBIDDEN };
  }
  const project = isPathId(command.projectId) ? await loadPlanProject(db, scope, command.projectId) : null;
  if (project === null) {
    return { status: "resolved", outcome: NOT_FOUND };
  }
  if (!isProjectPlanLeader(scope, project.teamIds)) {
    return { status: "resolved", outcome: FORBIDDEN };
  }
  const parsed = parsePlanRequest(command, healthOverrideRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > project.version) {
    return { status: "resolved", outcome: VERSION_CONFLICT };
  }
  if (request.expectedVersion === project.version && !projectAcceptsPlanWrites(project.lifecycle)) {
    return { status: "resolved", outcome: rejected(PROJECT_REJECTION_REASONS.projectClosed) };
  }
  const guarded = buildHealthOverrideCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    projectId: project.id,
    expectedVersion: request.expectedVersion,
    health: request.health,
    reason: request.reason,
  });
  return {
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuardedMutation(d1, guarded);
      return settle(
        db,
        scope,
        project.id,
        prepared.status === "resolved" ? prepared.result : await prepared.commit(),
        command.now ?? Date.now(),
      );
    },
  };
}

/** `POST /api/v1/projects/:projectId/health/override`. */
export async function recordProjectHealthOverride(
  d1: D1Database,
  command: HealthOverrideCommand,
): Promise<HealthOverrideOutcome> {
  return settlePlanCommand(await prepareHealthOverride(d1, command));
}
