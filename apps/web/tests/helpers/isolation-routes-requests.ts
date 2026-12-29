import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/requests.ts` (`requestsApi`, TASK-137). A create names its project in
// its body.

export const REQUESTS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/requests`, "collection", () => `${V1}/requests`),
  route("POST", `${V1}/requests`, "restricted-detail", () => `${V1}/requests`, (t) => ({ kind: "request", title: "Isolation new request", projectId: t.projectId })),
  route("GET", `${V1}/requests/:requestId`, "restricted-detail", (t) => `${V1}/requests/${enc(t.requestId)}`),
  route("PATCH", `${V1}/requests/:requestId`, "restricted-detail", (t) => `${V1}/requests/${enc(t.requestId)}`, () => ({ title: "Isolation renamed", ...version() })),
  route("POST", `${V1}/requests/:requestId/transitions`, "restricted-detail", (t) => `${V1}/requests/${enc(t.requestId)}/transitions`, () => ({ action: "start_triage", ...version() })),
  route("POST", `${V1}/requests/:requestId/accept`, "restricted-detail", (t) => `${V1}/requests/${enc(t.requestId)}/accept`, (t) => ({ mode: "link", taskId: t.taskId, ...version() })),
  route("POST", `${V1}/requests/:requestId/scope-changes`, "restricted-detail", (t) => `${V1}/requests/${enc(t.requestId)}/scope-changes`, () => ({ scheduleImpactDays: 1, costImpactIdr: 0, reason: PROBE_REASON, addMilestones: [], excludeMilestoneIds: [], ...version() })),
  route("POST", `${V1}/scope-changes/:scopeChangeId/decision`, "restricted-detail", (t) => `${V1}/scope-changes/${enc(t.scopeChangeId)}/decision`, () => ({ decision: "reject", reason: PROBE_REASON, ...version() })),
];
