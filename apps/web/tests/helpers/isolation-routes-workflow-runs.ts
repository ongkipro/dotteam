import { env } from "cloudflare:workers";
import { PROBE_REASON, V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/workflow-runs.ts` (`workflowRunsApi`, TASK-137). A start names its
// scope and template in its body, so a hidden one is a field error there.

/** The one step of the run gets a checklist, an approval and a tick, so its detail has a filled list of each kind. */
async function fillRun({ runId, runStepId }: { runId: string; runStepId: string }): Promise<object> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE workflow_version_step SET checklist_json = '[{"key":"isolation-item","label":"Isolation item"}]', approver_roles_json = '["director"]'
       WHERE id = (SELECT version_step_id FROM workflow_run_step WHERE id = ?)`,
    ).bind(runStepId),
    env.DB.prepare(
      `INSERT INTO workflow_run_step_check (run_step_id, attempt, item_key, checked_by_user_id)
       SELECT ?, 1, 'isolation-item', owner_user_id FROM workflow_run WHERE id = ?`,
    ).bind(runStepId, runId),
  ]);
  return {};
}

export const WORKFLOW_RUNS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/workflow-runs`, "collection", () => `${V1}/workflow-runs`),
  route("POST", `${V1}/workflow-runs`, "write", () => `${V1}/workflow-runs`, (t) => ({ workflowId: t.workflowId, workflowVersion: 1, scope: { scopeType: "project", projectId: t.projectId }, name: "Isolation run" }), { refusal: 422 }),
  route("GET", `${V1}/workflow-runs/:runId`, "detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}`, undefined, { success: { prepare: fillRun } }),
  route("PATCH", `${V1}/workflow-runs/:runId`, "write", (t) => `${V1}/workflow-runs/${enc(t.runId)}`, () => ({ name: "Isolation renamed", ...version() })),
  route("GET", `${V1}/workflow-runs/:runId/events`, "detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/events`),
  route("POST", `${V1}/workflow-runs/:runId/transitions`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/transitions`, () => ({ action: "pause", reason: PROBE_REASON, ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/steps/:stepId/transitions`, "write", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/transitions`, () => ({ action: "complete", ...version() })),
  route("PUT", `${V1}/workflow-runs/:runId/steps/:stepId/assignee`, "restricted-detail", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/assignee`, (t) => ({ userId: t.userId, ...version() })),
  route("PUT", `${V1}/workflow-runs/:runId/steps/:stepId/checks`, "write", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/checks`, () => ({ checkedItemKeys: [], ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/steps/:stepId/evidence`, "write", (t) => `${V1}/workflow-runs/${enc(t.runId)}/steps/${enc(t.runStepId)}/evidence`, () => ({ kind: "external_url", url: "https://example.test/isolation", ...version() })),
  route("POST", `${V1}/workflow-runs/:runId/evidence/:evidenceId/withdraw`, "write", (t) => `${V1}/workflow-runs/${enc(t.runId)}/evidence/${enc(t.runEvidenceId)}/withdraw`, version),
];
