import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/workflows.ts` (`workflowsApi`, TASK-137). A template belongs to a
// team, never to a project; a create names it in its body.

export const WORKFLOWS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/workflows`, "collection", () => `${V1}/workflows`),
  route("POST", `${V1}/workflows`, "restricted-detail", () => `${V1}/workflows`, (t) => ({ scope: { scopeType: "team", teamId: t.teamId }, name: "Isolation workflow" })),
  route("GET", `${V1}/workflows/:workflowId`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}`),
  route("PATCH", `${V1}/workflows/:workflowId`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}`, () => ({ name: "Isolation renamed", ...version() })),
  route("POST", `${V1}/workflows/:workflowId/publish`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}/publish`, () => ({ changeNote: "Isolation note", ...version() })),
  route("POST", `${V1}/workflows/:workflowId/archive`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}/archive`, version),
  route("POST", `${V1}/workflows/:workflowId/unarchive`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}/unarchive`, version),
  route("GET", `${V1}/workflows/:workflowId/versions/:version`, "restricted-detail", (t) => `${V1}/workflows/${enc(t.workflowId)}/versions/1`),
];
