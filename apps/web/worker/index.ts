import { Hono, type MiddlewareHandler } from "hono";
import {
  API_ME_PATH,
  handleAuthRequest,
  handleMe,
  requireActiveMember,
  type WorkerEnv,
} from "./auth";
import {
  API_FILE_PATH,
  API_FILE_REVISIONS_PATH,
  API_FILES_PATH,
  FILE_DOWNLOAD_PATH,
  FILE_REVISION_DOWNLOAD_PATH,
  handleCreateFile,
  handleDownloadLatestRevision,
  handleDownloadPinnedRevision,
  handleReplaceFile,
  handleTombstoneFile,
} from "./files";
import { API_HEALTH_PATH, createHealthPayload } from "./health";
import {
  PRIVATE_ROUTE_HEADERS,
  STATIC_APP_SECURITY_HEADERS,
  UNLISTED_ROUTE_HEADERS,
  setHeaders,
} from "./security-headers";
import {
  SHARE_LINK_DENIAL_HTML,
  SHARE_LINK_DENIAL_STATUS,
} from "./share-link-denial";

const NOT_FOUND_BODY = { ok: false, error: "NOT_FOUND" } as const;

function routeHeaders(
  values: Readonly<Record<string, string>>,
): MiddlewareHandler<WorkerEnv> {
  return async (c, next) => {
    await next();
    setHeaders(c.res.headers, values);
  };
}

const app = new Hono<WorkerEnv>();

// Worker-first route classes; keep in sync with `assets.run_worker_first`.
app.use("/api/*", routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/mcp/*", routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/.well-known/*", routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/files/*", routeHeaders(PRIVATE_ROUTE_HEADERS));
app.use("/p/*", routeHeaders(UNLISTED_ROUTE_HEADERS));

app.get(API_HEALTH_PATH, (c) => c.json(createHealthPayload(), 200));

// Better Auth (TASK-007): sign-in, sign-out, session and reset flows.
app.on(["GET", "POST"], "/api/auth/*", handleAuthRequest);

// Every versioned API route requires a session plus an active D1 membership.
app.use("/api/v1/*", requireActiveMember);
app.get(API_ME_PATH, handleMe);
app.post(API_FILES_PATH, handleCreateFile);
app.post(API_FILE_REVISIONS_PATH, handleReplaceFile);
app.delete(API_FILE_PATH, handleTombstoneFile);

app.all("/api/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Remote MCP endpoint arrives in Batch 05 / TASK-014.
app.all("/mcp/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Includes `/.well-known/oauth-protected-resource`: absent metadata is a 404
// (RFC 9728) until TASK-014 publishes it; never the SPA `index.html`.
app.all("/.well-known/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Private file downloads (TASK-009): same session + active-member gate, then a
// D1 lookup of the allowed revision on every request; never a public R2 URL.
app.use("/files/*", requireActiveMember);
app.get(FILE_DOWNLOAD_PATH, handleDownloadLatestRevision);
app.get(FILE_REVISION_DOWNLOAD_PATH, handleDownloadPinnedRevision);
app.all("/files/*", (c) => c.json(NOT_FOUND_BODY, 404));

app.all("/p/*", (c) => c.html(SHARE_LINK_DENIAL_HTML, SHARE_LINK_DENIAL_STATUS));

app.all("*", async (c) => {
  if (!c.env.ASSETS) {
    return c.text("Not Found", 404, STATIC_APP_SECURITY_HEADERS);
  }
  const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
  const response = new Response(assetResponse.body, assetResponse);
  setHeaders(response.headers, STATIC_APP_SECURITY_HEADERS);
  return response;
});

export default {
  fetch(request, env, ctx) {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
