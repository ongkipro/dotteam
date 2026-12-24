import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/project-plan.ts` (`projectPlanApi`): the TASK-087 isolation
// catalogue entries of this module (split per module by TASK-097).

export const PROJECT_PLAN_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("POST", `${V1}/projects/:projectId/lifecycle`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/lifecycle`, () => ({
    action: "pause",
    expectedVersion: 1,
    reason: PROBE_REASON,
    nextReviewDate: "2099-07-01",
  })),
  route("PUT", `${V1}/projects/:projectId/teams`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/teams`, (t) => ({
    teamIds: [t.teamId],
    expectedVersion: 1,
  })),
  route("GET", `${V1}/projects/:projectId/baselines`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/baselines`),
  route("POST", `${V1}/projects/:projectId/baselines`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/baselines`, () => ({
    expectedVersion: 1,
    reason: PROBE_REASON,
    addMilestones: [{ name: "Isolation probe milestone", weight: 1, targetDate: "2099-07-01" }],
  })),
  route("GET", `${V1}/projects/:projectId/milestones`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/milestones`),
  route(
    "POST",
    `${V1}/projects/:projectId/milestones/:milestoneId/verify`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/milestones/${enc(t.milestoneId)}/verify`,
    version,
  ),
  route(
    "PUT",
    `${V1}/projects/:projectId/milestones/:milestoneId/tasks`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/milestones/${enc(t.milestoneId)}/tasks`,
    (t) => ({ expectedVersion: 1, add: [{ taskId: t.taskId }] }),
  ),
  route("POST", `${V1}/projects/:projectId/period-kpis`, "write", (t) => `${V1}/projects/${enc(t.projectId)}/period-kpis`, () => ({
    name: "Isolation probe KPI",
    periodStart: "2099-06-01",
    periodEnd: "2099-06-30",
    target: 5,
  })),
  route(
    "PATCH",
    `${V1}/projects/:projectId/period-kpis/:kpiId`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/period-kpis/${enc(t.kpiId)}`,
    () => ({ expectedVersion: 1, name: "Isolation probe KPI" }),
  ),
  route("GET", `${V1}/projects/:projectId/health`, "detail", (t) => `${V1}/projects/${enc(t.projectId)}/health`),
  route(
    "POST",
    `${V1}/projects/:projectId/health/override`,
    "write",
    (t) => `${V1}/projects/${enc(t.projectId)}/health/override`,
    () => ({ health: "at_risk", reason: PROBE_REASON, expectedVersion: 1 }),
  ),
];
