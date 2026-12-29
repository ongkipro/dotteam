import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/workflow-runs.ts` (`workflowRunsApi`, TASK-137). A start names its
// scope and template in its body.

export const WORKFLOW_RUNS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/workflow-runs`, "collection", () => `${V1}/workflow-runs`),
  route("POST", `${V1}/workflow-runs`, "restricted-detail", () => `${V1}/workflow-runs`, (t) => ({ workflowId: t.workflowId, workflowVersion: 1, scope: { scopeType: "project", projectId: t.projectId }, name: "Isolation run" })),
  route("GET", `${V1}/workflow-runs/:runId`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}`),
  route("PATCH", `${V1}/workflow-runs/:runId`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}`, () => ({ name: "Isolation renamed", ...version() })),
  route("GET", `${V1}/workflow-runs/:runId/events`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/events`),
  route("POST", `${V1}/workflow-runs/:runId/transitions`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/transitions`, () => ({ action: "pause", reason: PROBE_REASON, ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/steps/:stepId/transitions`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/transitions`, () => ({ action: "complete", ...version() })),
  route("PUT", `${V1}/workflow-runs/:runId/steps/:stepId/assignee`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/assignee`, (t) => ({ userId: t.userId, ...version() })),
  route("PUT", `${V1}/workflow-runs/:runId/steps/:stepId/checks`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/checks`, () => ({ checkedItemKeys: [], ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/steps/:stepId/evidence`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/evidence`, () => ({ kind: "external_url", url: "https://example.test/isolation", ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/evidence/:evidenceId/withdraw`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/evidence/${enc(t.runEvidenceId)}/withdraw`, version),
];
