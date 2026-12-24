import { V1, enc, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/coordination.ts` (`coordinationApi`): the TASK-087 isolation
// catalogue entries of this module (split per module by TASK-097).

export const COORDINATION_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/team-workspaces`, "collection", () => `${V1}/team-workspaces`),
  route("GET", `${V1}/team-workspaces/:teamId`, "detail", (t) => `${V1}/team-workspaces/${enc(t.teamId)}`),
  route("GET", `${V1}/calendar`, "collection", () => `${V1}/calendar?from=2099-06-01&to=2099-06-30`),
  route("GET", `${V1}/weekly-summary`, "collection", () => `${V1}/weekly-summary`),
  route("GET", `${V1}/checkins/missing`, "collection", () => `${V1}/checkins/missing`),
];
