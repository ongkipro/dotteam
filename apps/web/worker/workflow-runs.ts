import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule } from "./module-gate";

// Workflow run routes (TASK-137), mounted at `/api/v1` after the member gate.
// Every handler is wrapped by `withModule("workflows", ...)`; none calls
// `use()`. A route that still has `unfinishedRoute` answers the neutral `404`;
// its task replaces that handler here.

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
workflowRunsApi.post(WORKFLOW_RUNS_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.get(WORKFLOW_RUN_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.patch(WORKFLOW_RUN_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.get(WORKFLOW_RUN_EVENTS_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.post(WORKFLOW_RUN_TRANSITIONS_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.post(WORKFLOW_RUN_STEP_TRANSITIONS_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.put(WORKFLOW_RUN_STEP_ASSIGNEE_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.put(WORKFLOW_RUN_STEP_CHECKS_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.post(WORKFLOW_RUN_STEP_EVIDENCE_PATH, withModule("workflows", unfinishedRoute));
workflowRunsApi.post(WORKFLOW_RUN_EVIDENCE_WITHDRAW_PATH, withModule("workflows", unfinishedRoute));
