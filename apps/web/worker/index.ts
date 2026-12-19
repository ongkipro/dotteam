import { Hono, type MiddlewareHandler } from "hono";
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

type WorkerEnv = { Bindings: Env };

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

app.all("/api/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Remote MCP endpoint arrives in Batch 05 / TASK-014.
app.all("/mcp/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Includes `/.well-known/oauth-protected-resource`: absent metadata is a 404
// (RFC 9728) until TASK-014 publishes it; never the SPA `index.html`.
app.all("/.well-known/*", (c) => c.json(NOT_FOUND_BODY, 404));

// Authorization-aware private file streaming arrives in TASK-009.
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
