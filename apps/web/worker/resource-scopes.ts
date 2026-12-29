import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute } from "./module-gate";

// Scope and people lists of the pickers (TASK-137), mounted at `/api/v1` after
// the member gate. They belong to no module. A route that still has
// `unfinishedRoute` answers the neutral `404`; its task replaces that handler
// here.

export const resourceScopesApi = new Hono<WorkerEnv>();

export const RESOURCE_SCOPES_PATH = "/resource-scopes" as const;
export const RESOURCE_SCOPE_PEOPLE_PATH = "/resource-scopes/people" as const;

resourceScopesApi.get(RESOURCE_SCOPES_PATH, unfinishedRoute);
resourceScopesApi.get(RESOURCE_SCOPE_PEOPLE_PATH, unfinishedRoute);
