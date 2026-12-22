import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Scheduled-job routes (`api.jobs`): TASK-080 registers the `owner`-only
// `/jobs` and `/jobs/:jobName/run` here.
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route. An unmatched path falls
// through to the TASK-035 `/api/*` 404 envelope.

export const jobsApi = new Hono<WorkerEnv>();
