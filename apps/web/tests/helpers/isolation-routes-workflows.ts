import { env } from "cloudflare:workers";
import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/workflows.ts` (`workflowsApi`, TASK-139). A template belongs to a
// team, never to a project; a create names it in its body.

const DRAFT_STEP = {
  stepKey: "isolation-step",
  title: "Isolation step",
  instructions: "Isolation instructions",
  expectedOutput: "",
  evidenceRule: "none",
  checklist: [{ key: "isolation-item", label: "Isolation item" }],
  approverRoles: ["director"],
  dueInDays: null,
  linkedDocument: null,
};

/** An unpublished draft with one step, and a version whose step has a filled list of each kind. */
async function fillTemplate({ workflowId }: { workflowId: string }): Promise<object> {
  await env.DB.batch([
    env.DB.prepare("UPDATE workflow SET draft_steps_json = ?, draft_revision = 2 WHERE id = ?").bind(JSON.stringify([DRAFT_STEP]), workflowId),
    env.DB.prepare("UPDATE workflow_version_step SET checklist_json = ?, approver_roles_json = ? WHERE workflow_id = ?").bind(
      JSON.stringify(DRAFT_STEP.checklist),
      JSON.stringify(DRAFT_STEP.approverRoles),
      workflowId,
    ),
  ]);
  return {};
}
const filled = { success: { prepare: fillTemplate } };

export const WORKFLOWS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/workflows`, "collection", () => `${V1}/workflows`),
  route("POST", `${V1}/workflows`, "write", () => `${V1}/workflows`, (t) => ({ scope: { scopeType: "team", teamId: t.teamId }, name: "Isolation workflow" }), { refusal: 422 }),
  route("GET", `${V1}/workflows/:workflowId`, "detail", (t) => `${V1}/workflows/${enc(t.workflowId)}`, undefined, filled),
  route("PATCH", `${V1}/workflows/:workflowId`, "write", (t) => `${V1}/workflows/${enc(t.workflowId)}`, () => ({ name: "Isolation renamed", ...version() })),
  route("POST", `${V1}/workflows/:workflowId/publish`, "write", (t) => `${V1}/workflows/${enc(t.workflowId)}/publish`, () => ({ changeNote: "Isolation note", ...version() }), filled),
  route("POST", `${V1}/workflows/:workflowId/archive`, "write", (t) => `${V1}/workflows/${enc(t.workflowId)}/archive`, version),
  route("POST", `${V1}/workflows/:workflowId/unarchive`, "write", (t) => `${V1}/workflows/${enc(t.workflowId)}/unarchive`, version, {
    success: {
      prepare: async ({ workflowId }) => {
        await env.DB.prepare("UPDATE workflow SET archived_at = updated_at, archived_by_user_id = created_by_user_id WHERE id = ?").bind(workflowId).run();
        return {};
      },
    },
  }),
  route("GET", `${V1}/workflows/:workflowId/versions/:version`, "detail", (t) => `${V1}/workflows/${enc(t.workflowId)}/versions/1`, undefined, filled),
];
