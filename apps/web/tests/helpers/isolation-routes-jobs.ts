import { V1, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/jobs.ts` (`jobsApi`): the TASK-087 isolation catalogue entries of
// this module (split per module by TASK-097).

export const JOBS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/jobs`, "collection", () => `${V1}/jobs`),
  route("POST", `${V1}/jobs/:jobName/run`, "collection", () => `${V1}/jobs/outbox_dispatch/run`),
];
