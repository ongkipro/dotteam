import { Hono } from "hono";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute } from "./module-gate";

// Export route (TASK-137), mounted at `/api/v1` after the member gate. The one
// export belongs to no module and takes no `Idempotency-Key`. A route that
// still has `unfinishedRoute` answers the neutral `404`; its task replaces that
// handler here.

export const exportsApi = new Hono<WorkerEnv>();

export const EXPORTS_PATH = "/exports" as const;

exportsApi.post(EXPORTS_PATH, unfinishedRoute);
