import type {
  BaselineCommandResponse,
  BaselineListResponse,
  MilestoneCommandResponse,
  MilestoneListResponse,
  PeriodKpiCommandResponse,
} from "@dotteam/shared/contracts/milestones";
import type {
  HealthOverrideResponse,
  ProjectCommandResponse,
  ProjectHealthResponse,
  ProjectTeamsCommandResponse,
} from "@dotteam/shared/contracts/projects";
import { Hono, type Context } from "hono";
import { createDb, type DotteamDb } from "../src/db/client";
import { readProjectHealth, recordProjectHealthOverride } from "../src/lib/health/health-override";
import { createBaseline } from "../src/lib/milestones/baseline-commands";
import {
  readProjectMilestones,
  updateMilestoneTasks,
  verifyMilestone,
} from "../src/lib/milestones/milestone-commands";
import { listBaselines } from "../src/lib/milestones/milestone-read";
import { createPeriodKpi, updatePeriodKpi } from "../src/lib/milestones/period-kpi-commands";
import { loadActorScope, type ActorScope } from "../src/lib/permissions/actor-scope";
import type { PlanFailure } from "../src/lib/projects/plan-command";
import {
  canApproveBaselineRevision,
  isProjectPlanLeader,
  loadPlanProject,
  projectAcceptsPlanWrites,
  type PlanProject,
} from "../src/lib/projects/plan-project";
import { changeProjectLifecycle } from "../src/lib/projects/project-lifecycle";
import { changeProjectTeams } from "../src/lib/projects/project-teams";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Project plan routes (`api.milestones`, `api.projects`): TASK-081 registers the
// `/projects/:projectId/...` lifecycle, teams, baselines, milestones,
// period-KPI and health routes here; `worker/projects.ts` keeps list, detail
// and summary.
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route. An unmatched path falls
// through to the TASK-035 `/api/*` 404 envelope.
//
// Every path is a fixed-depth pattern two or more segments below
// `/projects/:projectId`, so none shadows `GET /projects/:projectId` or
// `/projects/summary`, and reads answer a hidden project with the same 404 as
// an absent one (AC-14). Writes need an `Idempotency-Key` header.

export const projectPlanApi = new Hono<WorkerEnv>();

export const PROJECT_LIFECYCLE_PATH = "/projects/:projectId/lifecycle" as const;
export const PROJECT_TEAMS_PATH = "/projects/:projectId/teams" as const;
export const PROJECT_BASELINES_PATH = "/projects/:projectId/baselines" as const;
export const PROJECT_MILESTONES_PATH = "/projects/:projectId/milestones" as const;
export const MILESTONE_VERIFY_PATH = "/projects/:projectId/milestones/:milestoneId/verify" as const;
export const MILESTONE_TASKS_PATH = "/projects/:projectId/milestones/:milestoneId/tasks" as const;
export const PROJECT_PERIOD_KPIS_PATH = "/projects/:projectId/period-kpis" as const;
export const PROJECT_PERIOD_KPI_PATH = "/projects/:projectId/period-kpis/:kpiId" as const;
export const PROJECT_HEALTH_PATH = "/projects/:projectId/health" as const;
export const PROJECT_HEALTH_OVERRIDE_PATH = "/projects/:projectId/health/override" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function failureResponse(c: Context<WorkerEnv>, failure: PlanFailure): Response {
  switch (failure.code) {
    case "VALIDATION_FAILED":
      return apiError(c, failure.code, { fieldErrors: failure.fieldErrors });
    case "TRANSITION_REJECTED":
    case "IDEMPOTENCY_CONFLICT":
      return apiError(c, failure.code, { reason: failure.reason });
    default:
      return apiError(c, failure.code);
  }
}

async function commandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: "web" as const,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
    projectId: c.req.param("projectId") ?? "",
  };
}

type PlanReadHandler = (
  c: Context<WorkerEnv>,
  db: DotteamDb,
  scope: ActorScope,
  project: PlanProject,
) => Promise<Response>;

/** Scope (403) and the visible project (hidden and absent are the same 404), then `handler`. */
function withVisibleProject(handler: PlanReadHandler) {
  return async (c: Context<WorkerEnv>): Promise<Response> => {
    const db = createDb(c.env.DB);
    const scope = await loadActorScope(db, c.get("principal").user.id);
    if (scope === null) {
      return apiError(c, "FORBIDDEN");
    }
    const projectId = c.req.param("projectId") ?? "";
    const project =
      projectId.length > 0 && projectId.length <= 128 ? await loadPlanProject(db, scope, projectId) : null;
    if (project === null) {
      return apiError(c, "NOT_FOUND");
    }
    return handler(c, db, scope, project);
  };
}

/** `POST /api/v1/projects/:projectId/lifecycle` with `{ action, expectedVersion, ... }`. */
export async function handleProjectLifecycle(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await changeProjectLifecycle(c.env.DB, await commandBase(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: ProjectCommandResponse = {
    ok: true,
    project: outcome.project,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 200);
}

/** `PUT /api/v1/projects/:projectId/teams` with `{ teamIds, expectedVersion }`. */
export async function handleProjectTeams(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await changeProjectTeams(c.env.DB, await commandBase(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: ProjectTeamsCommandResponse = {
    ok: true,
    project: outcome.project,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 200);
}

/** `GET /api/v1/projects/:projectId/baselines`: every version, newest first. */
export const handleListBaselines = withVisibleProject(async (c, db, scope, project) => {
  const baselines = await listBaselines(db, project.id);
  const leaderOpen = isProjectPlanLeader(scope, project.teamIds) && projectAcceptsPlanWrites(project.lifecycle);
  const finite = project.reportingMode === "finite";
  const body: BaselineListResponse = {
    ok: true,
    baselines,
    requiresOwnerApproval: project.requiresOwnerApproval,
    projectVersion: project.version,
    allowedActions: {
      createBaseline:
        leaderOpen &&
        finite &&
        (baselines.length === 0 || canApproveBaselineRevision(scope, project.requiresOwnerApproval)),
      managePeriodKpis: leaderOpen && !finite,
    },
  };
  return c.json(body, 200);
});

/** `POST /api/v1/projects/:projectId/baselines`: `v1`, or a revision with a reason. */
export async function handleCreateBaseline(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await createBaseline(c.env.DB, await commandBase(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: BaselineCommandResponse = {
    ok: true,
    baseline: outcome.baseline,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 201);
}

/** `GET /api/v1/projects/:projectId/milestones`: progress report, next milestone, milestones. */
export const handleListMilestones = withVisibleProject(async (c, db, scope, project) => {
  const body: MilestoneListResponse = await readProjectMilestones(db, scope, project, Date.now());
  return c.json(body, 200);
});

function milestoneResponse(
  c: Context<WorkerEnv>,
  outcome: Awaited<ReturnType<typeof verifyMilestone>>,
): Response {
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: MilestoneCommandResponse = {
    ok: true,
    milestone: outcome.milestone,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 200);
}

/** `POST /api/v1/projects/:projectId/milestones/:milestoneId/verify` with `{ expectedVersion }`. */
export async function handleVerifyMilestone(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await verifyMilestone(c.env.DB, {
    ...(await commandBase(c)),
    milestoneId: c.req.param("milestoneId") ?? "",
  });
  return milestoneResponse(c, outcome);
}

/** `PUT /api/v1/projects/:projectId/milestones/:milestoneId/tasks` with `{ expectedVersion, add, remove }`. */
export async function handleMilestoneTasks(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await updateMilestoneTasks(c.env.DB, {
    ...(await commandBase(c)),
    milestoneId: c.req.param("milestoneId") ?? "",
  });
  return milestoneResponse(c, outcome);
}

function periodKpiResponse(
  c: Context<WorkerEnv>,
  outcome: Awaited<ReturnType<typeof createPeriodKpi>>,
  status: 200 | 201,
): Response {
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: PeriodKpiCommandResponse = {
    ok: true,
    kpi: outcome.kpi,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, status);
}

/** `POST /api/v1/projects/:projectId/period-kpis` (retainer projects). */
export async function handleCreatePeriodKpi(c: Context<WorkerEnv>): Promise<Response> {
  return periodKpiResponse(c, await createPeriodKpi(c.env.DB, await commandBase(c)), 201);
}

/** `PATCH /api/v1/projects/:projectId/period-kpis/:kpiId` with the changed fields and `expectedVersion`. */
export async function handleUpdatePeriodKpi(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await updatePeriodKpi(c.env.DB, {
    ...(await commandBase(c)),
    kpiId: c.req.param("kpiId") ?? "",
  });
  return periodKpiResponse(c, outcome, 200);
}

/** `GET /api/v1/projects/:projectId/health`: live WIB health, override and history. */
export const handleProjectHealth = withVisibleProject(async (c, db, scope, project) => {
  const body: ProjectHealthResponse = await readProjectHealth(db, scope, project, Date.now());
  return c.json(body, 200);
});

/** `POST /api/v1/projects/:projectId/health/override` with `{ health, reason, expectedVersion }`. */
export async function handleHealthOverride(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await recordProjectHealthOverride(c.env.DB, await commandBase(c));
  if (!outcome.ok) return failureResponse(c, outcome);
  const body: HealthOverrideResponse = {
    ok: true,
    health: outcome.health,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 201);
}

projectPlanApi.post(PROJECT_LIFECYCLE_PATH, handleProjectLifecycle);
projectPlanApi.put(PROJECT_TEAMS_PATH, handleProjectTeams);
projectPlanApi.get(PROJECT_BASELINES_PATH, handleListBaselines);
projectPlanApi.post(PROJECT_BASELINES_PATH, handleCreateBaseline);
projectPlanApi.get(PROJECT_MILESTONES_PATH, handleListMilestones);
projectPlanApi.post(MILESTONE_VERIFY_PATH, handleVerifyMilestone);
projectPlanApi.put(MILESTONE_TASKS_PATH, handleMilestoneTasks);
projectPlanApi.post(PROJECT_PERIOD_KPIS_PATH, handleCreatePeriodKpi);
projectPlanApi.patch(PROJECT_PERIOD_KPI_PATH, handleUpdatePeriodKpi);
projectPlanApi.get(PROJECT_HEALTH_PATH, handleProjectHealth);
projectPlanApi.post(PROJECT_HEALTH_OVERRIDE_PATH, handleHealthOverride);
