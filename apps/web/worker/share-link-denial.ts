import type { Context } from "hono";
import { requestIdOf } from "./api-error";
import type { WorkerEnv } from "./auth";

/**
 * Neutral pages for `/p/*` client publication routes (docs/spec/05,
 * `B04-L2-05`, `B04-L1-08`).
 *
 * Every unknown, malformed, revoked, expired or unavailable token, any other
 * method, path or shape receives the denial: this exact body and status, no
 * token echo, no project, client or asset metadata. An unexpected error on
 * `/p/*` receives the unavailable page instead, also without any metadata;
 * the log line is a fixed label and the request id, never the URL, path or
 * token.
 */

export const SHARE_LINK_DENIAL_STATUS = 404 as const;

export const SHARE_LINK_DENIAL_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, noarchive" />
    <title>Link unavailable</title>
  </head>
  <body>
    <main>
      <h1>This link is unavailable</h1>
      <p>Ask your project contact for a current link.</p>
    </main>
  </body>
</html>
`;

export const SHARE_LINK_UNAVAILABLE_STATUS = 503 as const;

export const SHARE_LINK_UNAVAILABLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, noarchive" />
    <title>Temporarily unavailable</title>
  </head>
  <body>
    <main>
      <h1>This page is temporarily unavailable</h1>
      <p>Try again in a few minutes.</p>
    </main>
  </body>
</html>
`;

/** The only text an unexpected `/p/*` error logs, besides the request id. */
export const PUBLIC_JOURNEY_FAILURE_LOG_LABEL = "public journey unavailable";

/**
 * Logged with the request id when a servable deliverable's R2 object is
 * missing or has another size than its revision; the client gets the denial.
 */
export const PUBLIC_MEDIA_MISSING_LOG_LABEL = "public media object missing";

const HTML_CONTENT_TYPE = "text/html; charset=UTF-8";

/** A fresh neutral `503` page; the `/p/*` middleware adds the unlisted headers. */
export function shareLinkUnavailableResponse(): Response {
  return new Response(SHARE_LINK_UNAVAILABLE_HTML, {
    status: SHARE_LINK_UNAVAILABLE_STATUS,
    headers: { "Content-Type": HTML_CONTENT_TYPE },
  });
}

/** Logs a `/p/*` failure as the fixed label and the request id only, then answers the neutral `503`. */
export function respondPublicJourneyUnavailable(c: Context<WorkerEnv>): Response {
  console.error(PUBLIC_JOURNEY_FAILURE_LOG_LABEL, requestIdOf(c));
  return shareLinkUnavailableResponse();
}
