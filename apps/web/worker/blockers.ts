import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Blocker routes (`api.blockers`): TASK-061 raise, mitigate, resolve and list.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/blockers/:blockerId`). Register routes at
// module top level; `app.route` copies them when `worker/index.ts` loads. An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.
export const blockersApi = new Hono<WorkerEnv>();
