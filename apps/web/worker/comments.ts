import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Comment routes (`api.comments`): TASK-062 task and update comments with
// mentions.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/tasks/:taskId/comments`). Register
// routes at module top level; `app.route` copies them when `worker/index.ts`
// loads. An unmatched path falls through to the TASK-035 `/api/*` 404
// envelope.
export const commentsApi = new Hono<WorkerEnv>();
