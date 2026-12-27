import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// GitHub webhook receiver. `worker/index.ts` mounts this sub-app at
// `GITHUB_WEBHOOK_BASE_PATH`, OUTSIDE the member gate: a delivery has no
// session and no token, so its handler itself must verify the signature
// (`src/lib/integrations/github-signature.ts`) before any write. Pre-mounted
// without a route by TASK-123; TASK-128 adds the handler. An unmatched path
// gets the neutral `/api/*` 404.

/** Mount base of `GITHUB_WEBHOOK_PATH_PREFIX`; the mapping id is the next segment. */
export const GITHUB_WEBHOOK_BASE_PATH = "/api/webhooks/github" as const;

export const githubWebhookApp = new Hono<WorkerEnv>();
