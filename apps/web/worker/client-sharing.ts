import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Client sharing routes (`api.client-sharing`): TASK-101 registers the share
// link, revocation, archive, unarchive and publication-cadence routes under
// `/projects/:projectId` here.
// Pre-mounted by TASK-097 so the Batch 04 API lanes edit only their module:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path is
// relative to `/api/v1`. An unmatched path falls through to the TASK-035
// `/api/*` 404 envelope.

export const clientSharingApi = new Hono<WorkerEnv>();
