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
import { expectApiError } from "../helpers/api-envelope";
import staticHeadersSource from "../../public/_headers?raw";
import webAppManifestSource from "../../public/manifest.webmanifest?raw";
import serviceWorkerSource from "../../public/sw.js?raw";
import indexHtmlSource from "../../index.html?raw";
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
  await expectApiError(response, 404, "NOT_FOUND");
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
  "/p/synthetic-token-a/assets/asset-1",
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
  // PWA files (TASK-043): served by the asset layer with `_headers`.
  "/sw.js",
  "/manifest.webmanifest",
  "/offline.html",
  "/offline.css",
  "/icons/dotteam-192.png",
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
    "answers MCP route %s with private JSON 404 on a host that is not the app's",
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
  // The shape of a real token (43 base64url characters), which reaches the TASK-102 D1 lookup.
  const WELL_FORMED_TOKEN = "synthetic-token-".padEnd(43, "0");
  const UNKNOWN_SHARE_PATHS = [
    "/p",
    `/p/${WELL_FORMED_TOKEN}`,
    `/p/${WELL_FORMED_TOKEN}/assets/syntheticAssetId001`,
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

    expect([...rules.keys()]).toEqual(["/*", "/sw.js"]);
    expect(rules.get("/*")).toEqual(STATIC_APP_SECURITY_HEADERS);
    expect(STATIC_APP_SECURITY_HEADERS["Content-Security-Policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(STATIC_APP_SECURITY_HEADERS["Content-Security-Policy"]).toContain(
      "script-src 'self';",
    );
  });

  it("revalidates /sw.js on every update check and leaves other files to the platform default", () => {
    const rules = parseStaticHeaderRules(staticHeadersSource);

    // `/*` sets no Cache-Control, so `/sw.js` is the only rule that sets it
    // (a second matching rule would append, not replace). Hashed `/assets/*`
    // keep the default revalidation: a missing hashed file is answered with
    // the SPA index.html, which must never be pinned as immutable.
    expect(rules.get("/sw.js")).toEqual({ "Cache-Control": "no-cache" });
    expect(Object.keys(rules.get("/*") ?? {})).not.toContain("Cache-Control");
    expect(rules.has("/assets/*")).toBe(false);
  });

  it("links the web app manifest, white theme-color and icons from index.html", () => {
    expect(indexHtmlSource).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(indexHtmlSource).toContain('<meta name="theme-color" content="#FFFFFF" />');
    expect(indexHtmlSource).toContain('<link rel="icon" type="image/png" sizes="192x192" href="/icons/dotteam-192.png" />');
    expect(indexHtmlSource).toContain('<link rel="apple-touch-icon" href="/icons/dotteam-192.png" />');
    // No inline style or script: the static CSP stays enforceable.
    expect(indexHtmlSource).not.toMatch(/\sstyle=|<style\b/);
    expect(indexHtmlSource.match(/<script\b[^>]*>/g)).toEqual([
      '<script type="module" src="/src/app/main.tsx">',
    ]);
  });

  it("declares the installable DotTeam app in manifest.webmanifest", () => {
    const manifest = JSON.parse(webAppManifestSource) as {
      name: string;
      start_url: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: { src: string; sizes: string; type: string; purpose: string }[];
    };

    expect(manifest).toMatchObject({
      name: "DotTeam",
      start_url: "/app",
      display: "standalone",
      theme_color: "#FFFFFF",
      background_color: "#FFFFFF",
    });
    expect(manifest.icons.map(({ src, sizes, type, purpose }) => `${src} ${sizes} ${type} ${purpose}`)).toEqual([
      "/icons/dotteam-192.png 192x192 image/png any",
      "/icons/dotteam-512.png 512x512 image/png any",
      "/icons/dotteam-maskable-512.png 512x512 image/png maskable",
    ]);
  });

  it("keeps every private route class and non-GET request out of the service worker", () => {
    const passThrough = /function isPassThroughPath\(pathname\) \{([\s\S]*?)\n\}/.exec(serviceWorkerSource)?.[1];
    expect(passThrough).toBeDefined();
    for (const prefix of ["/api", "/files", "/p", "/.well-known"]) {
      expect(passThrough).toContain(`pathname === "${prefix}" ||`);
      expect(passThrough).toContain(`pathname.startsWith("${prefix}/")`);
    }
    expect(passThrough).toContain('pathname.startsWith("/mcp")');
    // The fetch handler returns before answering a non-GET or private request.
    expect(serviceWorkerSource).toContain('if (request.method !== "GET") return;');
    expect(serviceWorkerSource).toContain(
      "if (url.origin !== self.location.origin || isPassThroughPath(url.pathname)) return;",
    );
    // Only build files are stored on fetch; navigations are never put in a cache.
    expect(serviceWorkerSource.match(/cache\.put\(/g)).toHaveLength(2);
    // Neither store keeps a redirected, cross-origin, private or no-store answer
    // (runtime proof: pwa-service-worker.spec.ts), and the plain copy of a
    // redirected precache answer drops the encoded body's headers.
    const storable = /function isStorableAsset\(response\) \{([\s\S]*?)\n\}/.exec(serviceWorkerSource)?.[1];
    expect(storable).toContain("!response.redirected &&");
    expect(storable).toContain("!isPrivateResponse(response) &&");
    const precache = /async function precache\(cache, url\) \{([\s\S]*?)\n\}/.exec(serviceWorkerSource)?.[1];
    expect(precache).toContain('response.type !== "basic" || isPrivateResponse(response)');
    expect(precache).toContain('headers.delete("Content-Encoding");');
    expect(precache).toContain('headers.delete("Content-Length");');
    expect(serviceWorkerSource).not.toMatch(/addEventListener\("(?:sync|periodicsync|push)"/);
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
