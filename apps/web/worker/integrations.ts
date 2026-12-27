import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Integrations routes (`api.integrations`): tokens and GitHub mappings.
// `worker/index.ts` mounts this sub-app at `/api/v1` after the member gate, so
// every path is relative to `/api/v1` and closed to tokens until
// `PAT_SCOPE_ROUTES` lists it. Pre-mounted without a route by TASK-123;
// TASK-124 adds the handlers.

export const integrationsApi = new Hono<WorkerEnv>();
