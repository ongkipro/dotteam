/// <reference types="vite/client" />
import { env, exports } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../../worker/index";
import {
  PRIVATE_CACHE_CONTROL,
  STATIC_APP_SECURITY_HEADERS,
  WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
} from "../../worker/security-headers";
import {
  SHARE_LINK_DENIAL_HTML,
  SHARE_LINK_DENIAL_STATUS,
} from "../../worker/share-link-denial";
import staticHeadersSource from "../../public/_headers?raw";
import wranglerConfigSource from "../../wrangler.jsonc?raw";

// Direct browser navigation: the request the SPA fallback would otherwise answer.
const NAVIGATION_HEADERS = {
  Accept: "text/html,application/xhtml+xml",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
};

function navigate(path: string): Promise<Response> {
  return exports.default.fetch(`http://example.com${path}`, {
    headers: NAVIGATION_HEADERS,
  });
}

function expectPrivateWorkerHeaders(response: Response): void {
  expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
  expect(response.headers.get("content-security-policy")).toBe(
    WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
  );
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}

async function expectJsonNotFound(response: Response): Promise<void> {
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
}

// Cloudflare `run_worker_first` route pattern: `*` matches any character run.
function matchesRoutePattern(pattern: string, path: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(path);
}

function runsWorkerFirst(patterns: readonly string[], path: string): boolean {
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
  const negative = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  return (
    positive.some((pattern) => matchesRoutePattern(pattern, path)) &&
    !negative.some((pattern) => matchesRoutePattern(pattern, path))
  );
}

function parseStaticHeaderRules(source: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | undefined;
  for (const line of source.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) {
      continue;
    }
    if (!/^\s/.test(line)) {
      current = {};
      rules.set(line.trim(), current);
      continue;
    }
    const separator = line.indexOf(":");
    if (current && separator > 0) {
      current[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
  }
  return rules;
}

const WORKER_FIRST_PATHS = [
  "/api",
  "/api/health",
  "/api/x",
  "/mcp",
  "/mcp/session",
  "/.well-known",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
  "/.well-known/unknown-thing",
  "/files",
  "/files/file-1/revisions/rev-1",
  "/p",
  "/p/synthetic-token-a",
  "/p/synthetic-token-a/files/rev-1",
] as const;

const ASSET_FIRST_PATHS = [
  "/",
  "/index.html",
  "/dashboard",
  "/assets/index.js",
  "/apix",
  "/mcpx",
  "/profile",
  "/filesystem",
] as const;

describe("assets.run_worker_first in wrangler.jsonc", () => {
  const config = JSON.parse(wranglerConfigSource) as {
    assets: { run_worker_first: string[]; not_found_handling: string };
  };
  const patterns = config.assets.run_worker_first;

  it.each(WORKER_FIRST_PATHS)("routes %s to Worker code before assets", (path) => {
    expect(runsWorkerFirst(patterns, path)).toBe(true);
  });

  it.each(ASSET_FIRST_PATHS)("leaves %s to the static asset layer", (path) => {
    expect(runsWorkerFirst(patterns, path)).toBe(false);
  });

  it("keeps the SPA fallback for every other path", () => {
    expect(config.assets.not_found_handling).toBe("single-page-application");
  });
});

describe("Worker-first route handlers on direct navigation", () => {
  it("serves GET /api/health as private JSON", async () => {
    const response = await navigate("/api/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expectPrivateWorkerHeaders(response);
    expect(await response.json()).toMatchObject({ ok: true, service: "dotteam" });
  });

  it.each(["/api", "/api/unknown"])("answers %s with private JSON 404", async (path) => {
    const response = await navigate(path);

    expectPrivateWorkerHeaders(response);
    await expectJsonNotFound(response);
  });

  it.each(["/mcp", "/mcp/session"])(
    "answers MCP route %s with private JSON 404 until Batch 05",
    async (path) => {
      const response = await navigate(path);

      expectPrivateWorkerHeaders(response);
      await expectJsonNotFound(response);
    },
  );

  it.each([
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server",
    "/.well-known/unknown-thing",
    "/.well-known",
  ])("answers %s with JSON 404, never index.html", async (path) => {
    const response = await navigate(path);

    expectPrivateWorkerHeaders(response);
    expect(response.headers.get("content-type")).not.toContain("text/html");
    await expectJsonNotFound(response);
  });

  it.each(["/files", "/files/file-1/revisions/rev-1"])(
    "answers protected file route %s with private JSON 404",
    async (path) => {
      const response = await navigate(path);

      expectPrivateWorkerHeaders(response);
      await expectJsonNotFound(response);
    },
  );
});

describe("Unlisted client publication routes /p/*", () => {
  const UNKNOWN_SHARE_PATHS = [
    "/p",
    "/p/synthetic-token-a",
    "/p/synthetic-token-b",
    "/p/synthetic-token-a/files/rev-1",
  ];

  it.each(UNKNOWN_SHARE_PATHS)(
    "answers %s with unlisted privacy headers",
    async (path) => {
      const response = await navigate(path);

      expect(response.status).toBe(SHARE_LINK_DENIAL_STATUS);
      expect(response.headers.get("content-type")).toContain("text/html");
      expectPrivateWorkerHeaders(response);
      expect(response.headers.get("x-robots-tag")).toBe("noindex, noarchive");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    },
  );

  it("returns the same neutral denial for every unknown token", async () => {
    const bodies = await Promise.all(
      UNKNOWN_SHARE_PATHS.map(async (path) => {
        const response = await navigate(path);
        return { status: response.status, body: await response.text() };
      }),
    );

    for (const { status, body } of bodies) {
      expect(status).toBe(SHARE_LINK_DENIAL_STATUS);
      expect(body).toBe(SHARE_LINK_DENIAL_HTML);
      expect(body).not.toContain("synthetic-token");
    }
  });
});

describe("Static app response headers", () => {
  it("declares the static security headers for every asset in public/_headers", () => {
    const rules = parseStaticHeaderRules(staticHeadersSource);

    expect([...rules.keys()]).toEqual(["/*"]);
    expect(rules.get("/*")).toEqual(STATIC_APP_SECURITY_HEADERS);
    expect(STATIC_APP_SECURITY_HEADERS["Content-Security-Policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(STATIC_APP_SECURITY_HEADERS["Content-Security-Policy"]).toContain(
      "script-src 'self';",
    );
  });

  it("adds the static security headers when the Worker falls back to ASSETS", async () => {
    const assetRequests: string[] = [];
    const assets = {
      fetch: async (input: RequestInfo | URL) => {
        assetRequests.push(new Request(input).url);
        return new Response("<!doctype html><title>DotTeam</title>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    } as unknown as Fetcher;
    const ctx = createExecutionContext();

    const response = await worker.fetch(
      new Request("http://example.com/dashboard"),
      { ...env, ASSETS: assets },
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(assetRequests).toEqual(["http://example.com/dashboard"]);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<title>DotTeam</title>");
    for (const [name, value] of Object.entries(STATIC_APP_SECURITY_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(response.headers.get("cache-control")).toBeNull();
  });
});
