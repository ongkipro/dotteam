import type {
  WorkflowRunCommandResponse,
  WorkflowRunDetailResponse,
  WorkflowRunEventListResponse,
} from "@dotteam/shared/contracts/workflow-runs";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { requestFieldErrors } from "../src/lib/updates/update-request";
import {
  startWorkflowRun,
  transitionRun,
  updateWorkflowRun,
  type WorkflowRunCommand,
  type WorkflowRunCreateCommand,
  type WorkflowRunOutcome,
} from "../src/lib/workflows/run-commands";
import { RUN_EVENTS_RESOURCE, RUN_EVENTS_SORT, listRunEvents, readRun } from "../src/lib/workflows/run-read";
import { addStepEvidence, changeStepPerson, setStepChecks, transitionStep, withdrawEvidence } from "../src/lib/workflows/run-step-commands";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule, type ModuleRouteHandler } from "./module-gate";
import { readTextKeyedPage } from "./teams";

// Workflow run routes (`api.workflow-runs`, FR-08, AC-10), mounted by TASK-137
// at `/api/v1` after the member gate. Every handler is wrapped by
// `withModule("workflows", ...)`; none calls `use()`, and none is in
// `PAT_SCOPE_ROUTES`. Then each answers in the order of `KP-R2`: request `422`,
// run `404`. The statements of `run-read.ts` decide what the actor reads, and
// each command is one guarded write (TASK-140, TASK-207). The list still has
// `unfinishedRoute`, which answers the neutral `404`, and so does the action
// `migrate`; TASK-208 replaces both.

export const workflowRunsApi = new Hono<WorkerEnv>();

export const WORKFLOW_RUNS_PATH = "/workflow-runs" as const;
export const WORKFLOW_RUN_PATH = "/workflow-runs/:runId" as const;
export const WORKFLOW_RUN_EVENTS_PATH = "/workflow-runs/:runId/events" as const;
export const WORKFLOW_RUN_TRANSITIONS_PATH = "/workflow-runs/:runId/transitions" as const;
export const WORKFLOW_RUN_STEP_TRANSITIONS_PATH = "/workflow-runs/:runId/steps/:stepId/transitions" as const;
export const WORKFLOW_RUN_STEP_ASSIGNEE_PATH = "/workflow-runs/:runId/steps/:stepId/assignee" as const;
export const WORKFLOW_RUN_STEP_CHECKS_PATH = "/workflow-runs/:runId/steps/:stepId/checks" as const;
export const WORKFLOW_RUN_STEP_EVIDENCE_PATH = "/workflow-runs/:runId/steps/:stepId/evidence" as const;
export const WORKFLOW_RUN_EVIDENCE_WITHDRAW_PATH = "/workflow-runs/:runId/evidence/:evidenceId/withdraw" as const;

workflowRunsApi.get(WORKFLOW_RUNS_PATH, withModule("workflows", unfinishedRoute));

/** `GET /api/v1/workflow-runs/:runId`: the run with the texts, proof and ticks of all its steps. */
workflowRunsApi.get(
  WORKFLOW_RUN_PATH,
  withModule("workflows", async (c) => {
    const run = await readRun(c.env.DB, c.get("principal").user.id, c.req.param("runId") ?? "");
    if (run === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: WorkflowRunDetailResponse = { ok: true, run };
    return c.json(body, 200);
  }),
);

/** `readTextKeyedPage` judges the two values; no other field is one of this query. */
const eventsQuerySchema = z.strictObject({ limit: z.string().optional(), cursor: z.string().optional() });

/** `GET /api/v1/workflow-runs/:runId/events?cursor&limit`: the history, newest first. */
workflowRunsApi.get(
  WORKFLOW_RUN_EVENTS_PATH,
  withModule("workflows", async (c) => {
    const query = eventsQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return apiError(c, "VALIDATION_FAILED", { fieldErrors: requestFieldErrors(query.error) });
    }
    const runId = c.req.param("runId") ?? "";
    const actorId = c.get("principal").user.id;
    const page = await readTextKeyedPage(c, { actorId, resource: RUN_EVENTS_RESOURCE, filters: { runId }, sort: RUN_EVENTS_SORT });
    if (!page.ok) {
      return page.response;
    }
    const events = await listRunEvents(c.env.DB, actorId, runId, { after: page.after, fetchLimit: page.page.fetchLimit });
    if (events === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: WorkflowRunEventListResponse = await page.page.toPage(events, ({ id, createdAt }) => ({ sortValue: createdAt, id }));
    return c.json(body, 200);
  }),
);

async function commandOf(c: Context<WorkerEnv>): Promise<WorkflowRunCreateCommand> {
  return {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  };
}

function outcomeResponse(c: Context<WorkerEnv>, outcome: WorkflowRunOutcome, status: 200 | 201): Response {
  if (outcome.ok) {
    const body: WorkflowRunCommandResponse = outcome;
    return c.json(body, status);
  }
  switch (outcome.code) {
    case "VALIDATION_FAILED":
      return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
    case "TRANSITION_REJECTED":
      return apiError(c, outcome.code, { reason: outcome.reason });
    default:
      return apiError(c, outcome.code);
  }
}

/** `POST /api/v1/workflow-runs` with `{ workflowId, workflowVersion, scope, name, ownerUserId?, people? }`: `201`, also for a replay. */
workflowRunsApi.post(
  WORKFLOW_RUNS_PATH,
  withModule("workflows", async (c) => outcomeResponse(c, await startWorkflowRun(c.env.DB, await commandOf(c)), 201)),
);

/** A command on a run; the path also names a step or a proof where its route has one. */
const runCommand = (
  run: (d1: D1Database, command: WorkflowRunCommand & { stepId: string; evidenceId: string }) => Promise<WorkflowRunOutcome>,
): ModuleRouteHandler =>
  withModule("workflows", async (c) => {
    const [runId = "", stepId = "", evidenceId = ""] = [c.req.param("runId"), c.req.param("stepId"), c.req.param("evidenceId")];
    return outcomeResponse(c, await run(c.env.DB, { ...(await commandOf(c)), runId, stepId, evidenceId }), 200);
  });

/** `PATCH /api/v1/workflow-runs/:runId` with `{ name?, ownerUserId?, expectedVersion }`. */
workflowRunsApi.patch(WORKFLOW_RUN_PATH, runCommand(updateWorkflowRun));

/** `POST /api/v1/workflow-runs/:runId/transitions` with `{ action: "pause" | "resume" | "cancel", reason?, expectedVersion }`. */
workflowRunsApi.post(WORKFLOW_RUN_TRANSITIONS_PATH, runCommand(transitionRun));

/** `POST .../steps/:stepId/transitions` with `{ action, reason?, expectedVersion }`; `return`, `fail` and `skip` need the reason. */
workflowRunsApi.post(WORKFLOW_RUN_STEP_TRANSITIONS_PATH, runCommand(transitionStep));

/** `PUT .../steps/:stepId/assignee` with `{ userId, expectedVersion }`. */
workflowRunsApi.put(WORKFLOW_RUN_STEP_ASSIGNEE_PATH, runCommand(changeStepPerson));

/** `PUT .../steps/:stepId/checks` with `{ checkedItemKeys, expectedVersion }`. */
workflowRunsApi.put(WORKFLOW_RUN_STEP_CHECKS_PATH, runCommand(setStepChecks));

/** `POST .../steps/:stepId/evidence` with `{ kind, url | fileRevisionId, label?, expectedVersion }`. */
workflowRunsApi.post(WORKFLOW_RUN_STEP_EVIDENCE_PATH, runCommand(addStepEvidence));

/** `POST .../evidence/:evidenceId/withdraw` with `{ expectedVersion }`. */
workflowRunsApi.post(WORKFLOW_RUN_EVIDENCE_WITHDRAW_PATH, runCommand(withdrawEvidence));
