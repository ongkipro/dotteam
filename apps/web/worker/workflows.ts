import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule } from "./module-gate";

// Workflow template routes (TASK-137), mounted at `/api/v1` after the member
// gate. Every handler is wrapped by `withModule("workflows", ...)`; none calls
// `use()`. A route that still has `unfinishedRoute` answers the neutral `404`;
// its task replaces that handler here.

export const workflowsApi = new Hono<WorkerEnv>();

export const WORKFLOWS_PATH = "/workflows" as const;
export const WORKFLOW_PATH = "/workflows/:workflowId" as const;
export const WORKFLOW_PUBLISH_PATH = "/workflows/:workflowId/publish" as const;
export const WORKFLOW_ARCHIVE_PATH = "/workflows/:workflowId/archive" as const;
export const WORKFLOW_UNARCHIVE_PATH = "/workflows/:workflowId/unarchive" as const;
export const WORKFLOW_VERSION_PATH = "/workflows/:workflowId/versions/:version" as const;

workflowsApi.get(WORKFLOWS_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.post(WORKFLOWS_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.get(WORKFLOW_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.patch(WORKFLOW_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.post(WORKFLOW_PUBLISH_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.post(WORKFLOW_ARCHIVE_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.post(WORKFLOW_UNARCHIVE_PATH, withModule("workflows", unfinishedRoute));
workflowsApi.get(WORKFLOW_VERSION_PATH, withModule("workflows", unfinishedRoute));
