/// <reference types="vite/client" />
import { exports } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { assignRequestId } from "../../worker/api-error";
import type { WorkerEnv } from "../../worker/auth";
import { PUBLIC_JOURNEY_BASE_PATH } from "../../worker/public-journey";
import {
  PUBLIC_ASSET_HEADERS,
  UNLISTED_ROUTE_BASE_HEADERS,
  UNLISTED_ROUTE_HEADERS,
  WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
  publicJourneyCsp,
  unlistedRouteHeaders,
} from "../../worker/security-headers";
import {
  PUBLIC_JOURNEY_FAILURE_LOG_LABEL,
  SHARE_LINK_DENIAL_HTML,
  SHARE_LINK_DENIAL_STATUS,
  SHARE_LINK_UNAVAILABLE_HTML,
  SHARE_LINK_UNAVAILABLE_STATUS,
  respondPublicJourneyUnavailable,
  shareLinkUnavailableResponse,
} from "../../worker/share-link-denial";
import { expectApiError } from "../helpers/api-envelope";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  resetAuthTables,
  signIn,
} from "../helpers/auth-fixtures";
import workerIndexSource from "../../worker/index.ts?raw";

// TASK-097 Worker mounts and `/p/*` plumbing (`B04-L1-08`, `B04-L2-05`): the
// two Batch 04 API sub-apps sit at `/api/v1` behind the session gate; the
// public journey sub-app sits at `/p` outside it and ahead of the neutral
// denial; every `/p/*` response carries the unlisted headers and a fresh
// server request id; a handler-set CSP survives, the fallback CSP fills in
// otherwise; and an unexpected `/p/*` error is the neutral `503` that logs a
// fixed label and the request id only.

const MODULES = [
  ["clientJourney", "/api/v1/projects/no-route/client/a/b/c"],
  ["clientSharing", "/api/v1/projects/no-route/share-links/a/b/c"],
] as const;

const TOKEN_43 = `${"Ab9_-".repeat(8)}xyz`;
const CLIENT_REQUEST_ID = "01234567-89ab-cdef-0123-456789abcdef";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let cookie: string;

beforeAll(async () => {
  await resetAuthTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const response = await signIn(
    { email: TEST_OWNER.email, password: TEST_OWNER.password },
    { ip: "203.0.113.97" },
  );
  expect(response.status).toBe(200);
  cookie = cookieHeaderFrom(response);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function apiRequest(path: string, method: "GET" | "POST", withSession: boolean): Promise<Response> {
  const headers = new Headers();
  if (withSession) {
    headers.set("Cookie", cookie);
  }
  if (method === "POST") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method,
    headers,
    body: method === "POST" ? "{}" : undefined,
  });
}

function expectUnlistedHeaders(response: Response, csp: string = WORKER_RESPONSE_CONTENT_SECURITY_POLICY): void {
  for (const [name, value] of Object.entries(UNLISTED_ROUTE_BASE_HEADERS)) {
    expect(response.headers.get(name), name).toBe(value);
  }
  expect(response.headers.get("content-security-policy")).toBe(csp);
  expect(response.headers.get("etag")).toBeNull();
  expect(response.headers.get("last-modified")).toBeNull();
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("x-request-id")).toMatch(UUID);
  expect(response.headers.get("x-request-id")).not.toBe(CLIENT_REQUEST_ID);
}

describe("Batch 04 API module sub-apps", () => {
  it.each(MODULES)("%s answers an unknown path with the 404 envelope for an active member", async (_name, path) => {
    await expectApiError(await apiRequest(path, "GET", true), 404, "NOT_FOUND");
    await expectApiError(await apiRequest(path, "POST", true), 404, "NOT_FOUND");
  });

  it.each(MODULES)("%s is behind the session gate", async (_name, path) => {
    await expectApiError(await apiRequest(path, "GET", false), 401, "AUTH_REQUIRED");
  });

  it("mounts both API sub-apps at /api/v1 after the /api/v1/* gate", () => {
    const gate = workerIndexSource.indexOf('app.use("/api/v1/*", requireActiveMember);');
    expect(gate).toBeGreaterThan(-1);
    for (const name of ["clientJourneyApi", "clientSharingApi"]) {
      const mount = workerIndexSource.indexOf(`app.route(API_V1_BASE_PATH, ${name});`);
      expect(mount, name).toBeGreaterThan(gate);
    }
  });

  it("mounts publicJourneyApp at /p outside the session gate, after the /p/* headers and before the neutral denial", () => {
    expect(PUBLIC_JOURNEY_BASE_PATH).toBe("/p");
    const headers = workerIndexSource.indexOf('app.use("/p/*", assignRequestId, unlistedRouteHeaders(shareLinkUnavailableResponse));');
    const mount = workerIndexSource.indexOf("app.route(PUBLIC_JOURNEY_BASE_PATH, publicJourneyApp);");
    const denial = workerIndexSource.indexOf('app.all("/p/*", (c) => c.html(SHARE_LINK_DENIAL_HTML, SHARE_LINK_DENIAL_STATUS));');
    expect(headers).toBeGreaterThan(-1);
    expect(mount).toBeGreaterThan(headers);
    expect(denial).toBeGreaterThan(mount);
    // No session middleware reaches `/p`.
    expect(workerIndexSource).not.toMatch(/app\.use\("\/p[^"]*",[^)]*(requireSession|requireActiveMember)/);
  });
});

describe("/p/* neutral denial through the Worker", () => {
  const SHAPES: readonly [string, string][] = [
    ["GET", "/p"],
    ["GET", "/p/"],
    ["GET", "/p/x"],
    ["GET", `/p/${TOKEN_43}`],
    ["GET", `/p/${TOKEN_43}/`],
    ["GET", `/p/${TOKEN_43}/assets/asset-1`],
    ["GET", `/p/${TOKEN_43}/assets/asset-1/extra`],
    ["GET", `/p/${TOKEN_43}x`],
    ["GET", `/p/${TOKEN_43.slice(1)}%2F`],
    ["GET", `/p/${TOKEN_43}?download=1`],
    ["POST", `/p/${TOKEN_43}`],
    ["PUT", `/p/${TOKEN_43}`],
    ["DELETE", `/p/${TOKEN_43}`],
    ["PATCH", `/p/${TOKEN_43}/assets/asset-1`],
    ["OPTIONS", `/p/${TOKEN_43}`],
  ];

  it.each(SHAPES)("%s %s answers the byte-identical neutral 404 with the unlisted headers", async (method, path) => {
    const response = await exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
      method,
      headers: {
        Cookie: cookie,
        Origin: AUTH_ORIGIN,
        "X-Request-Id": CLIENT_REQUEST_ID,
      },
      body: method === "POST" || method === "PUT" || method === "PATCH" ? "{}" : undefined,
    });

    expect(response.status).toBe(SHARE_LINK_DENIAL_STATUS);
    expect(response.headers.get("content-type")).toBe("text/html; charset=UTF-8");
    expectUnlistedHeaders(response);
    const body = await response.text();
    expect(body).toBe(SHARE_LINK_DENIAL_HTML);
    expect(body).not.toContain(TOKEN_43);
  });

  it("gives each /p/* response its own request id", async () => {
    const ids = await Promise.all(
      [0, 1, 2].map(async () => (await exports.default.fetch(`${AUTH_ORIGIN}/p/${TOKEN_43}`)).headers.get("x-request-id")),
    );
    expect(new Set(ids).size).toBe(3);
  });

  it("keeps the fallback-CSP header set for a handler that sets no CSP", () => {
    expect(UNLISTED_ROUTE_HEADERS).toEqual({
      ...UNLISTED_ROUTE_BASE_HEADERS,
      "Content-Security-Policy": WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
    });
    expect(UNLISTED_ROUTE_BASE_HEADERS).not.toHaveProperty("Content-Security-Policy");
  });
});

/** The `worker/index.ts` `/p/*` composition, with stub handlers in place of TASK-102 routes. */
function stubPublicJourneyWorker(): Hono<WorkerEnv> {
  const stub = new Hono<WorkerEnv>();
  stub.get("/with-csp", (c) => {
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'sha256-stub'");
    c.header("ETag", '"stub"');
    c.header("Last-Modified", "Thu, 01 Jan 2026 00:00:00 GMT");
    c.header("Cache-Control", "public, max-age=600");
    c.header("Referrer-Policy", "unsafe-url");
    return c.html("<p>stub</p>");
  });
  stub.get("/without-csp", (c) => c.text("stub"));
  stub.get("/fails/:token", (c) => {
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'sha256-stub'");
    c.header("Content-Disposition", `attachment; filename="${c.req.param("token")}.pdf"`);
    throw new Error(`storage failed for ${c.req.param("token")} at ${c.req.path}`);
  });
  // Fails after its response exists: Hono would merge that response's headers into the error response.
  stub.get(
    "/fails-late/:token",
    async (_c, next) => {
      await next();
      throw new Error("storage failed after the response");
    },
    (c) =>
      c.body("partial", 200, {
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": `attachment; filename="${c.req.param("token")}.pdf"`,
        "X-Leak": c.req.param("token"),
      }),
  );
  // Same, with the headers set on the response object itself before the throw.
  stub.get("/fails-res/:token", (c) => {
    c.res.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    c.res.headers.set("Content-Disposition", `attachment; filename="${c.req.param("token")}.pdf"`);
    c.res.headers.set("X-Leak", c.req.param("token"));
    throw new Error("storage failed after setting response headers");
  });
  const app = new Hono<WorkerEnv>();
  app.use("/p/*", assignRequestId, unlistedRouteHeaders(shareLinkUnavailableResponse));
  app.route(PUBLIC_JOURNEY_BASE_PATH, stub);
  app.all("/p/*", (c) => c.html(SHARE_LINK_DENIAL_HTML, SHARE_LINK_DENIAL_STATUS));
  app.onError((_error, c) => respondPublicJourneyUnavailable(c));
  return app;
}

/** A request that sends its own `X-Request-Id`, which no `/p/*` response may echo. */
function stubRequest(path: string, method: "GET" | "POST" = "GET"): Promise<Response> {
  return Promise.resolve(
    stubPublicJourneyWorker().request(path, { method, headers: { "X-Request-Id": CLIENT_REQUEST_ID } }),
  );
}

describe("/p/* header middleware on stub handlers", () => {
  it("keeps a handler-set CSP and still enforces the unlisted base headers", async () => {
    const response = await stubRequest("/p/with-csp");

    expect(response.status).toBe(200);
    expectUnlistedHeaders(response, "default-src 'none'; style-src 'sha256-stub'");
    expect(await response.text()).toBe("<p>stub</p>");
  });

  it("adds the fallback CSP when the handler set none", async () => {
    const response = await stubRequest("/p/without-csp");

    expect(response.status).toBe(200);
    expectUnlistedHeaders(response);
  });

  it("answers an unmatched stub path with the neutral denial", async () => {
    const response = await stubRequest(`/p/${TOKEN_43}`, "POST");

    expect(response.status).toBe(SHARE_LINK_DENIAL_STATUS);
    expectUnlistedHeaders(response);
    expect(await response.text()).toBe(SHARE_LINK_DENIAL_HTML);
  });

  it.each([
    ["before", `/p/fails/${TOKEN_43}`],
    ["after", `/p/fails-late/${TOKEN_43}`],
    ["with headers already set on", `/p/fails-res/${TOKEN_43}`],
  ])("turns an error thrown %s the response into the neutral 503 that logs the label and request id only", async (_when, path) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await stubRequest(path);

    expect(response.status).toBe(SHARE_LINK_UNAVAILABLE_STATUS);
    expect(response.headers.get("content-type")).toBe("text/html; charset=UTF-8");
    expectUnlistedHeaders(response);
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(response.headers.get("x-leak")).toBeNull();
    const body = await response.text();
    expect(body).toBe(SHARE_LINK_UNAVAILABLE_HTML);
    expect(body).not.toContain(TOKEN_43);
    expect(body).not.toContain("storage failed");

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toEqual([PUBLIC_JOURNEY_FAILURE_LOG_LABEL, response.headers.get("x-request-id")]);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(TOKEN_43);
    expect(logged).not.toContain("/p/");
    expect(logged).not.toContain("storage failed");
  });

  it("routes /p/* errors in the Worker to the public 503 before the private envelope", () => {
    const onError = workerIndexSource.indexOf("app.onError(");
    const publicBranch = workerIndexSource.indexOf("return respondPublicJourneyUnavailable(c);", onError);
    const privateBranch = workerIndexSource.indexOf("if (isPrivateRoutePath(c.req.path))", onError);
    expect(onError).toBeGreaterThan(-1);
    expect(publicBranch).toBeGreaterThan(onError);
    expect(privateBranch).toBeGreaterThan(publicBranch);
  });
});

describe("public journey CSP builder and asset headers", () => {
  const STYLE = `'sha256-${"A".repeat(43)}='`;
  const SCRIPT = `'sha256-${"b".repeat(43)}='`;

  it("allows only the hashed style and script, same-origin images and no framing", () => {
    expect(publicJourneyCsp({ styleSources: [STYLE], scriptSources: [SCRIPT] })).toBe(
      `default-src 'none'; style-src ${STYLE}; script-src ${SCRIPT}; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
  });

  it("renders script-src 'none' without a script hash (preview mode)", () => {
    expect(publicJourneyCsp({ styleSources: [STYLE], scriptSources: [] })).toContain("script-src 'none';");
  });

  it.each([
    ["no style source", { styleSources: [], scriptSources: [SCRIPT] }],
    ["unsafe-inline", { styleSources: ["'unsafe-inline'"], scriptSources: [] }],
    ["a host source", { styleSources: [STYLE], scriptSources: ["https://cdn.example"] }],
    ["a source with a separator", { styleSources: [`${STYLE}; script-src *`], scriptSources: [] }],
  ])("refuses %s", (_label, sources) => {
    expect(() => publicJourneyCsp(sources)).toThrow(TypeError);
  });

  it("sandboxes public media and keeps it same-origin", () => {
    expect(PUBLIC_ASSET_HEADERS).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
  });
});
