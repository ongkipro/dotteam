import { CLIENT_ASSET_ID_PATTERN, PUBLIC_JOURNEY_PATH_PREFIX } from "@dotteam/shared/contracts/client-journey";
import { Hono } from "hono";
import { findPublicMedia, readPublicJourney } from "../src/lib/client-journey/public-journey-read";
import { publicMediaPresentation } from "../src/lib/client-journey/public-media-presentation";
import {
  CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE,
  CLIENT_JOURNEY_STYLE_CSP_SOURCE,
  renderClientJourneyDocument,
} from "../src/lib/client-journey/render";
import { isShareLinkTokenShape } from "../src/lib/client-journey/share-link-token";
import { requestIdOf } from "./api-error";
import type { WorkerEnv } from "./auth";
import { attachmentContentDisposition } from "./files";
import { PUBLIC_ASSET_HEADERS, publicJourneyCsp } from "./security-headers";
import { PUBLIC_MEDIA_MISSING_LOG_LABEL } from "./share-link-denial";

// Public Client Project Journey (`security.public-journey`, TASK-102): the
// only unauthenticated data routes, `GET /p/:token` and
// `GET /p/:token/assets/:assetId` (`B04-L2-05`).
// Mounted at `PUBLIC_JOURNEY_BASE_PATH`, outside the session gate and ahead of
// the `/p/*` neutral denial: `worker/index.ts` runs `assignRequestId` and
// `unlistedRouteHeaders()` on every `/p/*` response (unlisted headers, a
// handler-set CSP kept, the fallback CSP otherwise), and an unexpected error
// becomes the neutral `503` from `share-link-denial.ts`. Whatever a handler
// does not serve goes to `next()`, so one place in `worker/index.ts` answers
// every denial and no two states can differ. Hono dispatches `HEAD` to `GET`
// handlers, hence the method check. `Range` is ignored: a file is always
// answered whole. Handlers never read a session, set a cookie or log the URL,
// path or token.

export const PUBLIC_JOURNEY_BASE_PATH = "/p" as const;

/** CSP of the rendered page: its hashed inline stylesheet and print script, and same-origin images. */
export const PUBLIC_JOURNEY_CSP = publicJourneyCsp({
  styleSources: [CLIENT_JOURNEY_STYLE_CSP_SOURCE],
  scriptSources: [CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE],
});

export const publicJourneyApp = new Hono<WorkerEnv>();

publicJourneyApp.get("/:token", async (c, next) => {
  const token = c.req.param("token");
  if (c.req.method !== "GET" || !isShareLinkTokenShape(token)) {
    return next();
  }
  const now = Date.now();
  const journey = await readPublicJourney(c.env.DB, token, now);
  if (journey === null) {
    return next();
  }
  const document = renderClientJourneyDocument(journey.snapshot, {
    mode: "public",
    assetUrl: (assetId) => `${PUBLIC_JOURNEY_PATH_PREFIX}${token}/assets/${assetId}`,
    now,
    cadenceDays: journey.cadenceDays,
  });
  return c.html(document, 200, { "Content-Security-Policy": PUBLIC_JOURNEY_CSP });
});

publicJourneyApp.get("/:token/assets/:assetId", async (c, next) => {
  const token = c.req.param("token");
  const assetId = c.req.param("assetId");
  if (c.req.method !== "GET" || !isShareLinkTokenShape(token) || !CLIENT_ASSET_ID_PATTERN.test(assetId)) {
    return next();
  }
  const media = await findPublicMedia(c.env.DB, token, assetId, Date.now());
  if (media === null) {
    return next();
  }
  // Before the R2 read: a broken stored title must fail without an open object body.
  const { disposition, fileName } = publicMediaPresentation(media.contentType, media.title);
  const object = await c.env.FILES.get(media.objectKey);
  if (object === null || object.size !== media.byteSize) {
    object?.body.cancel().catch(() => undefined);
    console.error(PUBLIC_MEDIA_MISSING_LOG_LABEL, requestIdOf(c));
    return next();
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      ...PUBLIC_ASSET_HEADERS,
      "Content-Type": media.contentType,
      "Content-Length": String(media.byteSize),
      "Content-Disposition": attachmentContentDisposition(fileName).replace(/^attachment/, disposition),
    },
  });
});
