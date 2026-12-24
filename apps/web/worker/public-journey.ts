import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Public Client Project Journey (`security.public-journey`): TASK-102
// registers `GET /:token` and `GET /:token/assets/:assetId` here, the only
// public routes (`B04-L2-05`).
// Pre-mounted by TASK-097 at `PUBLIC_JOURNEY_BASE_PATH`, outside the session
// gate and ahead of the `/p/*` neutral denial: `worker/index.ts` runs
// `assignRequestId` and `unlistedRouteHeaders()` on every `/p/*` response
// (unlisted headers, a handler-set CSP kept, the fallback CSP otherwise), an
// unexpected error becomes the neutral `503` from `share-link-denial.ts`, and
// any other method, path or shape falls through to the byte-identical neutral
// 404. Handlers never read a session, set a cookie or log the URL, path or
// token.

export const PUBLIC_JOURNEY_BASE_PATH = "/p" as const;

export const publicJourneyApp = new Hono<WorkerEnv>();
