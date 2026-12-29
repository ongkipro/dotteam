import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule } from "./module-gate";

// Request and scope change routes (TASK-137), mounted at `/api/v1` after the
// member gate. Every handler is wrapped by `withModule("requests", ...)`; none
// calls `use()`. A route that still has `unfinishedRoute` answers the neutral
// `404`; its task replaces that handler here.

export const requestsApi = new Hono<WorkerEnv>();

export const REQUESTS_PATH = "/requests" as const;
export const REQUEST_PATH = "/requests/:requestId" as const;
export const REQUEST_TRANSITIONS_PATH = "/requests/:requestId/transitions" as const;
export const REQUEST_ACCEPT_PATH = "/requests/:requestId/accept" as const;
export const REQUEST_SCOPE_CHANGES_PATH = "/requests/:requestId/scope-changes" as const;
export const SCOPE_CHANGE_DECISION_PATH = "/scope-changes/:scopeChangeId/decision" as const;

requestsApi.get(REQUESTS_PATH, withModule("requests", unfinishedRoute));
requestsApi.post(REQUESTS_PATH, withModule("requests", unfinishedRoute));
requestsApi.get(REQUEST_PATH, withModule("requests", unfinishedRoute));
requestsApi.patch(REQUEST_PATH, withModule("requests", unfinishedRoute));
requestsApi.post(REQUEST_TRANSITIONS_PATH, withModule("requests", unfinishedRoute));
requestsApi.post(REQUEST_ACCEPT_PATH, withModule("requests", unfinishedRoute));
requestsApi.post(REQUEST_SCOPE_CHANGES_PATH, withModule("requests", unfinishedRoute));
requestsApi.post(SCOPE_CHANGE_DECISION_PATH, withModule("requests", unfinishedRoute));
