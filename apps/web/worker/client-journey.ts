import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Client Project Journey routes (`api.client-journey`): TASK-100 registers the
// draft, preview, deliverable-candidate, publish, withdrawal and external
// approval routes under `/projects/:projectId/client` here.
// Pre-mounted by TASK-097 so the Batch 04 API lanes edit only their module:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path is
// relative to `/api/v1`. An unmatched path falls through to the TASK-035
// `/api/*` 404 envelope.

export const clientJourneyApi = new Hono<WorkerEnv>();
