import { V1, enc, route, type IsolationRoute } from "./isolation-routes-core";

// `worker/resource-scopes.ts` (`resourceScopesApi`, TASK-137). The people list
// names its scope in the query.

export const RESOURCE_SCOPES_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/resource-scopes`, "collection", () => `${V1}/resource-scopes`),
  route("GET", `${V1}/resource-scopes/people`, "restricted-detail", (t) => `${V1}/resource-scopes/people?scopeType=project&projectId=${enc(t.projectId)}`),
];
