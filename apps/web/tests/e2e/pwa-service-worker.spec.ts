import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { PRIVATE_CACHE_CONTROL, STATIC_APP_SECURITY_HEADERS } from "../../worker/security-headers";
import { OWNER_PERSONA, signInPersona, useSyntheticClientIp } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-043 on the preview build: web app manifest, the hand-written service
// worker (public/sw.js) and its private-cache boundary, and the offline page.
// The UI gate snapshots go to design/compare/ui-gate/pwa (`gate:pwa`).

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));
const PWA_GATE_GROUP = "pwa";

/** Files public/sw.js precaches, in its order. */
const PRECACHE_URLS = [
  "/offline.html",
  "/offline.css",
  "/brand/dotteam-wordmark.svg",
  "/brand/dotteam-monogram.svg",
  "/manifest.webmanifest",
  "/icons/dotteam-192.png",
  "/icons/dotteam-512.png",
  "/icons/dotteam-maskable-512.png",
] as const;

const ASSET_CACHE_MAX_ENTRIES = 100;

/** A well-formed synthetic share-link token (43 base64url characters) and its page and media paths. */
const PUBLIC_PAGE_PATH = `/p/${"synthetic-token-".padEnd(43, "0")}`;
const PUBLIC_MEDIA_PATH = `${PUBLIC_PAGE_PATH}/assets/syntheticAssetId001`;

// DEC-031 (7) gate widths; heights as in app-boot.spec.ts.
const GATE_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
] as const;

/** Private and unlisted route classes the service worker must never answer or store. */
function isPrivatePath(pathname: string): boolean {
  return /^\/(?:api|files|p|\.well-known)(?:\/|$)|^\/mcp/.test(pathname);
}

/** `index-<hash>` from the entry script of the served `index.html`. */
async function entryChunkName(page: Page): Promise<string> {
  const html = await (await page.request.get("/")).text();
  const match = /<script type="module" crossorigin src="\/assets\/(index-[A-Za-z0-9_-]+)\.js">/.exec(html);
  expect(match, "entry script in the served index.html").not.toBeNull();
  return match![1]!;
}

/** Waits until a service worker controls the page; returns its script URL. */
async function waitForControl(page: Page): Promise<string> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  return page.evaluate(() => navigator.serviceWorker.controller!.scriptURL);
}

/** Every Cache API cache of the origin with its stored request URLs. */
function readCaches(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const result: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      result[name] = (await cache.keys()).map((request) => request.url);
    }
    return result;
  });
}

/** Requests a service worker of `context` sent itself (Chromium reports them on the context). */
function recordServiceWorkerRequests(context: BrowserContext): string[] {
  const urls: string[] = [];
  context.on("request", (request: Request) => {
    if (request.serviceWorker()) urls.push(request.url());
  });
  return urls;
}

/** SHA-256 (first 16 hex digits) over `<url>\n<bytes>\n` of each precached file. */
async function precacheRevision(): Promise<string> {
  const hash = createHash("sha256");
  for (const url of PRECACHE_URLS) {
    hash.update(`${url}\n`);
    hash.update(await readFile(path.join(PUBLIC_DIR, url)));
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 16);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, PWA_GATE_GROUP), { recursive: true, force: true });
});

test("public/sw.js precaches exactly the offline files and names its caches after their content", async () => {
  const source = await readFile(path.join(PUBLIC_DIR, "sw.js"), "utf8");
  const list = /const PRECACHE_URLS = \[([^\]]*)\];/.exec(source)?.[1] ?? "";
  expect([...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])).toEqual([...PRECACHE_URLS]);
  const revision = /const PRECACHE_REVISION = "([0-9a-f]{16})";/.exec(source)?.[1];
  expect(revision, `set PRECACHE_REVISION in public/sw.js to "${await precacheRevision()}"`).toBe(
    await precacheRevision(),
  );
  // No write path, sync or push: the worker answers GET only.
  expect(source).not.toMatch(/addEventListener\("(?:sync|periodicsync|push|message)"/);
  expect(source).toContain('if (request.method !== "GET") return;');
});

test("the served HTML links the manifest, theme-color and icons; the manifest describes the installable app", async ({
  page,
}) => {
  await page.goto("/");
  const head = await page.evaluate(() => ({
    manifest: document.querySelector<HTMLLinkElement>("link[rel='manifest']")?.getAttribute("href"),
    themeColor: document.querySelector<HTMLMetaElement>("meta[name='theme-color']")?.content,
    icons: [...document.querySelectorAll<HTMLLinkElement>("link[rel~='icon'], link[rel='apple-touch-icon']")].map(
      (link) => link.getAttribute("href"),
    ),
  }));
  expect(head).toEqual({
    manifest: "/manifest.webmanifest",
    themeColor: "#FFFFFF",
    icons: ["/brand/dotteam-monogram.svg", "/icons/dotteam-192.png", "/icons/dotteam-192.png"],
  });

  const response = await page.request.get("/manifest.webmanifest");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("application/manifest+json");
  const manifest = (await response.json()) as Record<string, unknown>;
  expect(manifest).toEqual({
    name: "DotTeam",
    short_name: "DotTeam",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    background_color: "#FFFFFF",
    theme_color: "#FFFFFF",
    icons: [
      { src: "/icons/dotteam-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/dotteam-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/dotteam-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  });
});

test("each manifest icon is a white PNG of its size; the maskable mark stays inside the safe zone", async ({
  page,
}) => {
  await page.goto("/");
  const icons = await page.evaluate(async () => {
    const measure = async (src: string) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
      // Largest distance of a non-white pixel from the center, as a share of the edge.
      let farthest = 0;
      let inked = 0;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4;
          if (data[offset]! < 250 || data[offset + 1]! < 250 || data[offset + 2]! < 250) {
            inked += 1;
            farthest = Math.max(farthest, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) / width);
          }
        }
      }
      const corner = [...data.slice(0, 4)];
      return { src, width, height, corner, inked, farthest };
    };
    return Promise.all(
      ["/icons/dotteam-192.png", "/icons/dotteam-512.png", "/icons/dotteam-maskable-512.png"].map(measure),
    );
  });
  const [small, large, maskable] = icons;
  expect([small!.width, small!.height, large!.width, large!.height]).toEqual([192, 192, 512, 512]);
  expect([maskable!.width, maskable!.height]).toEqual([512, 512]);
  for (const icon of icons) {
    expect(icon.corner, icon.src).toEqual([255, 255, 255, 255]);
    expect(icon.inked, icon.src).toBeGreaterThan(0);
  }
  // W3C maskable safe zone: a centered circle with a radius of 40 % of the edge.
  expect(maskable!.farthest).toBeLessThanOrEqual(0.4);
});

test("static responses: sw.js no-cache, manifest, offline page and hashed assets carry the static headers; private routes stay no-store", async ({
  page,
}) => {
  const entry = await entryChunkName(page);
  const expectStaticHeaders = (headers: Record<string, string>, url: string) => {
    for (const [name, value] of Object.entries(STATIC_APP_SECURITY_HEADERS)) {
      expect(headers[name.toLowerCase()], `${name} on ${url}`).toBe(value);
    }
  };

  const sw = await page.request.get("/sw.js");
  expect(sw.status()).toBe(200);
  expect(sw.headers()["cache-control"]).toBe("no-cache");
  expect(sw.headers()["content-type"]).toContain("javascript");
  expectStaticHeaders(sw.headers(), "/sw.js");

  for (const url of ["/manifest.webmanifest", "/offline.css", "/icons/dotteam-512.png", `/assets/${entry}.js`]) {
    const response = await page.request.get(url);
    expect(response.status(), url).toBe(200);
    expectStaticHeaders(response.headers(), url);
    expect(response.headers()["cache-control"], url).not.toMatch(/no-store|private/);
  }

  // The asset layer serves offline.html at /offline (`html_handling`).
  const offline = await page.request.get("/offline.html");
  expect(offline.status()).toBe(200);
  expect(offline.url()).toMatch(/\/offline$/);
  expect(offline.headers()["content-type"]).toContain("text/html");
  expectStaticHeaders(offline.headers(), "/offline.html");
  expect(await offline.text()).toContain("You're offline");

  const health = await page.request.get("/api/health");
  expect(health.headers()["cache-control"]).toBe(PRIVATE_CACHE_CONTROL);
});

test("production build registers /sw.js?build=<entry chunk>; it precaches only the offline files", async ({
  page,
}) => {
  const entry = await entryChunkName(page);
  await page.goto("/");
  const scriptUrl = await waitForControl(page);
  expect(new URL(scriptUrl).pathname + new URL(scriptUrl).search).toBe(`/sw.js?build=${entry}`);

  const registration = await page.evaluate(async () => {
    const found = await navigator.serviceWorker.getRegistration("/");
    return { scope: found?.scope, updateViaCache: found?.updateViaCache };
  });
  expect(new URL(registration.scope!).pathname).toBe("/");
  expect(registration.updateViaCache).toBe("none");

  const revision = await precacheRevision();
  const stored = await readCaches(page);
  const staticCache = `dotteam-static-${revision}-${entry}`;
  expect(Object.keys(stored).filter((name) => name.startsWith("dotteam-static-"))).toEqual([staticCache]);
  expect(stored[staticCache]!.map((url) => new URL(url).pathname).sort()).toEqual([...PRECACHE_URLS].sort());
});

test("an offline navigation shows the offline page, never a stored app page; Retry loads the live page", async ({
  page,
  context,
}, testInfo) => {
  await useSyntheticClientIp(context);
  await signInPersona(context, OWNER_PERSONA);
  await page.goto("/app/work");
  await waitForControl(page);
  await page.reload();
  await expect(page.locator("main[data-route-id]").first()).toBeVisible();
  await page.waitForLoadState("networkidle");

  await context.setOffline(true);
  const response = await page.goto("/app/work");
  expect(response?.fromServiceWorker()).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/app/work");
  await expect(page.getByRole("heading", { level: 1, name: "You're offline" })).toBeVisible();
  await expect(page.locator("[data-offline-fallback]")).toBeVisible();
  // No app chrome, no session text, no route content: nothing that looks live or saved.
  await expect(page.locator("main[data-route-id]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(OWNER_PERSONA.name);
  await expect(page.locator("body")).not.toContainText("Signed in as");
  const retry = page.getByRole("link", { name: "Retry" });
  await expect(retry).toBeVisible();

  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await expect(page.getByRole("img", { name: "dotteam." })).toBeVisible();
    const layout = await page.evaluate(() => ({
      background: getComputedStyle(document.body).backgroundColor,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      retryHeight: document.querySelector(".offline-retry")!.getBoundingClientRect().height,
      // The Retry outline is a control: the A1a control boundary, not the hairline (docs/spec/03).
      retryBorder: ["Top", "Right", "Bottom", "Left"].map(
        (side) => getComputedStyle(document.querySelector(".offline-retry")!)[`border${side}Color` as "borderTopColor"],
      ),
      wordmarkLoaded: (document.querySelector(".offline-wordmark") as HTMLImageElement).naturalWidth > 0,
    }));
    expect(layout.background).toBe("rgb(255, 255, 255)");
    expect(layout.overflowX).toBe(0);
    expect(layout.wordmarkLoaded).toBe(true);
    expect(layout.retryHeight).toBe(viewport.width < 768 ? 44 : 36);
    expect(layout.retryBorder).toEqual(Array(4).fill("rgb(124, 140, 163)"));
    await saveUiGateSnapshot(page, PWA_GATE_GROUP, "offline");
    await page.screenshot({ path: testInfo.outputPath(`offline-${viewport.width}.png`), fullPage: true });
  }

  // Still offline: Retry tries the network again and lands on the offline page.
  await retry.click();
  await expect(page.getByRole("heading", { level: 1, name: "You're offline" })).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("link", { name: "Retry" }).click();
  await expect(page.locator("[data-offline-fallback]")).toHaveCount(0);
  await expect(page.locator("main[data-route-id]").first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/app/work");
});

test("after a signed-in visit no Cache API entry holds a private URL or a page; only precache and /assets/*", async ({
  page,
  context,
}) => {
  const serviceWorkerRequests = recordServiceWorkerRequests(context);
  const pageApiResponses: { url: string; fromServiceWorker: boolean }[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/")) {
      pageApiResponses.push({ url: response.url(), fromServiceWorker: response.fromServiceWorker() });
    }
  });

  await useSyntheticClientIp(context);
  await signInPersona(context, OWNER_PERSONA);
  await page.goto("/app");
  await waitForControl(page);
  for (const pathname of ["/app", "/app/projects", "/app/settings/members", "/app/settings/teams", "/app/work"]) {
    await page.goto(pathname);
    await expect(page.locator("main[data-route-id]").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
  }
  // Direct navigations to private route classes reach the network untouched.
  for (const pathname of [
    "/api/health",
    "/files/synthetic-file",
    "/p/synthetic-token",
    PUBLIC_PAGE_PATH,
    PUBLIC_MEDIA_PATH,
    "/mcp",
    "/.well-known/synthetic",
  ]) {
    const response = await page.goto(pathname);
    expect(response?.fromServiceWorker(), pathname).toBe(false);
  }
  await page.goto("/app/work");
  await waitForControl(page);
  // A private download, a non-GET request and an unlisted page fetched by the controlled page.
  await page.evaluate(async () => {
    await fetch("/files/synthetic-file/revisions/synthetic-revision");
    await fetch("/api/health", { method: "POST" });
    await fetch("/p/synthetic-token");
  });

  expect(pageApiResponses.length, "the controlled pages called the API").toBeGreaterThan(0);
  expect(pageApiResponses.filter((response) => response.fromServiceWorker)).toEqual([]);
  // The worker's own requests are reported (its precache), and none is private.
  expect(serviceWorkerRequests.map((url) => new URL(url).pathname)).toContain("/offline.html");
  expect(serviceWorkerRequests.filter((url) => isPrivatePath(new URL(url).pathname))).toEqual([]);

  const stored = await readCaches(page);
  const urls = Object.values(stored).flat();
  expect(urls.length).toBeGreaterThan(PRECACHE_URLS.length);
  const unexpected = urls.filter((url) => {
    const { pathname, origin } = new URL(url);
    if (origin !== new URL(page.url()).origin) return true;
    return !pathname.startsWith("/assets/") && !(PRECACHE_URLS as readonly string[]).includes(pathname);
  });
  expect(unexpected).toEqual([]);
  expect(urls.filter((url) => isPrivatePath(new URL(url).pathname))).toEqual([]);
});

test("a served client page and its media pass the service worker by and are never stored", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await waitForControl(page);
  const serviceWorkerRequests = recordServiceWorkerRequests(context);
  // Successful answers without `no-store`, so only the path rule of
  // public/sw.js can keep them out of the caches.
  const icon = await readFile(path.join(PUBLIC_DIR, "icons/dotteam-192.png"));
  await context.route("**/p/**", (route) =>
    new URL(route.request().url()).pathname === PUBLIC_MEDIA_PATH
      ? route.fulfill({ status: 200, contentType: "image/png", headers: { "cache-control": "public" }, body: icon })
      : route.fulfill({
          status: 200,
          contentType: "text/html",
          headers: { "cache-control": "public" },
          body: `<!doctype html><title>Synthetic journey</title><img alt="Synthetic" src="${PUBLIC_MEDIA_PATH}">`,
        }),
  );
  const answers: { pathname: string; status: number; fromServiceWorker: boolean }[] = [];
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith("/p/")) {
      answers.push({ pathname, status: response.status(), fromServiceWorker: response.fromServiceWorker() });
    }
  });

  await page.goto(PUBLIC_PAGE_PATH);
  await waitForControl(page);
  await page.waitForLoadState("networkidle");

  expect(answers).toEqual([
    { pathname: PUBLIC_PAGE_PATH, status: 200, fromServiceWorker: false },
    { pathname: PUBLIC_MEDIA_PATH, status: 200, fromServiceWorker: false },
  ]);
  expect(serviceWorkerRequests.filter((url) => isPrivatePath(new URL(url).pathname))).toEqual([]);
  const urls = Object.values(await readCaches(page)).flat();
  expect(urls.length).toBeGreaterThan(0);
  expect(urls.filter((url) => isPrivatePath(new URL(url).pathname))).toEqual([]);

  // Offline, the browser reports the network failure: nothing answers with a stored client page.
  await context.unroute("**/p/**");
  await context.setOffline(true);
  await expect(page.goto(PUBLIC_PAGE_PATH)).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
});

test("hashed /assets/* are cache-first, keep at most 100 entries and evict the oldest", async ({ page }) => {
  const entry = await entryChunkName(page);
  await page.goto("/");
  await waitForControl(page);
  await page.reload();
  await page.waitForLoadState("networkidle");

  const storedAssets = async () => {
    const stored = await readCaches(page);
    const names = Object.keys(stored).filter((name) => name.startsWith("dotteam-assets-"));
    expect(names).toHaveLength(1);
    return stored[names[0]!]!.map((url) => {
      const { pathname, search } = new URL(url);
      return pathname + search;
    });
  };
  const fetchAll = (urls: string[]) =>
    page.evaluate(async (list) => {
      for (const url of list) {
        await (await fetch(url)).text();
      }
    }, urls);

  const entryUrl = `/assets/${entry}.js`;
  const servedFromWorker = page.waitForResponse((response) => new URL(response.url()).pathname === entryUrl);
  await fetchAll([entryUrl]);
  expect((await servedFromWorker).fromServiceWorker()).toBe(true);
  await expect.poll(storedAssets).toContain(entryUrl);

  // A missing hashed file gets the SPA index.html from the asset layer: never
  // stored. Stores run after each answer (`waitUntil`) in order, so once the
  // marker fetched after it is stored, the missing file would be too.
  const missing = await page.evaluate(() =>
    fetch("/assets/synthetic-missing-file.js").then((response) => response.headers.get("content-type")),
  );
  expect(missing).toContain("text/html");
  await fetchAll([`${entryUrl}?n=marker`]);
  await expect.poll(storedAssets).toContain(`${entryUrl}?n=marker`);
  expect(await storedAssets()).not.toContain("/assets/synthetic-missing-file.js");

  const variants = Array.from({ length: ASSET_CACHE_MAX_ENTRIES + 5 }, (_, index) => `${entryUrl}?n=${index}`);
  await fetchAll(variants);
  await expect.poll(storedAssets).toEqual(variants.slice(-ASSET_CACHE_MAX_ENTRIES));
});

test("an /assets/* answer that is private, no-store or redirected is passed on but never stored", async ({
  page,
  context,
}) => {
  const entryUrl = `/assets/${await entryChunkName(page)}.js`;
  // The worker's own network requests are routed here (Chromium), so each
  // synthetic /assets/ URL gets the answer under test. The redirect leads to
  // the real entry chunk (a storable build file); Playwright does not route
  // the followed request, so its target must exist on the server.
  const body = "export const synthetic = true;\n";
  const script = (cacheControl: string) => ({
    status: 200,
    contentType: "text/javascript",
    headers: { "cache-control": cacheControl },
    body,
  });
  const routed: string[] = [];
  await context.route("**/assets/synthetic-*.js", async (route) => {
    const { pathname } = new URL(route.request().url());
    routed.push(pathname);
    switch (pathname) {
      case "/assets/synthetic-private.js":
        return route.fulfill(script("private, max-age=31536000"));
      case "/assets/synthetic-no-store.js":
        return route.fulfill(script("no-store"));
      case "/assets/synthetic-redirected.js":
        return route.fulfill({ status: 302, headers: { location: entryUrl } });
      case "/assets/synthetic-public.js":
        return route.fulfill(script("public, max-age=31536000"));
      default:
        return route.continue();
    }
  });

  await page.goto("/");
  await waitForControl(page);
  await page.reload();
  await page.waitForLoadState("networkidle");

  const refused = ["/assets/synthetic-private.js", "/assets/synthetic-no-store.js", "/assets/synthetic-redirected.js"];
  const answers = await page.evaluate(async (urls) => {
    const result: { url: string; status: number; redirected: boolean; contentType: string | null; text: string }[] =
      [];
    for (const url of urls) {
      const response = await fetch(url);
      result.push({
        url,
        status: response.status,
        redirected: response.redirected,
        contentType: response.headers.get("content-type"),
        text: await response.text(),
      });
    }
    return result;
  }, refused);
  const entrySource = await (await page.request.get(entryUrl)).text();
  // The page still gets each answer through the worker.
  expect(answers.map(({ url, status, redirected }) => ({ url, status, redirected }))).toEqual(
    refused.map((url) => ({ url, status: 200, redirected: url === "/assets/synthetic-redirected.js" })),
  );
  expect(answers.map(({ text }) => text)).toEqual([body, body, entrySource]);
  expect(answers[2]!.contentType).toContain("javascript");
  expect(routed).toEqual(refused);

  // Stores run after each answer (`waitUntil`) in order, so once the storable
  // marker fetched last is stored, a refused answer would be too.
  const storedAssets = async () =>
    Object.entries(await readCaches(page))
      .filter(([name]) => name.startsWith("dotteam-assets-"))
      .flatMap(([, urls]) => urls.map((url) => new URL(url).pathname));
  await page.evaluate(async () => {
    await (await fetch("/assets/synthetic-public.js")).text();
  });
  await expect.poll(storedAssets).toContain("/assets/synthetic-public.js");
  const stored = await storedAssets();
  for (const url of refused) {
    expect(stored, url).not.toContain(url);
  }
});

test("a redirected precache answer is stored as a plain copy without the network body's Content-Encoding and Content-Length", async ({
  page,
}) => {
  // The asset layer redirects /offline.html to /offline and states the body's
  // length (the local server does not compress); the stored copy holds the
  // decoded body, so neither header may stay.
  const network = await page.request.get("/offline.html");
  expect(network.url()).toMatch(/\/offline$/);
  expect(network.headers()["content-length"]).toMatch(/^[0-9]+$/);
  await page.goto("/");
  await waitForControl(page);

  const offline = await page.evaluate(async () => {
    const cached = await caches.match("/offline.html");
    if (!cached) return null;
    const text = await cached.text();
    return {
      redirected: cached.redirected,
      contentEncoding: cached.headers.get("content-encoding"),
      contentLength: cached.headers.get("content-length"),
      contentType: cached.headers.get("content-type"),
      hasHeading: text.includes("You're offline"),
    };
  });
  expect(offline).toEqual({
    redirected: false,
    contentEncoding: null,
    contentLength: null,
    contentType: expect.stringContaining("text/html"),
    hasHeading: true,
  });
});

test("a new build's worker deletes the other dotteam- caches on activation and keeps foreign caches", async ({
  page,
}) => {
  const entry = await entryChunkName(page);
  await page.goto("/");
  await waitForControl(page);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    await caches.open("dotteam-static-stale-build");
    await caches.open("dotteam-assets-stale-build");
    await caches.open("other-origin-tool-cache");
  });
  const before = Object.keys(await readCaches(page)).sort();
  const revision = await precacheRevision();
  expect(before).toEqual(
    [
      `dotteam-assets-${revision}-${entry}`,
      "dotteam-assets-stale-build",
      `dotteam-static-${revision}-${entry}`,
      "dotteam-static-stale-build",
      "other-origin-tool-cache",
    ].sort(),
  );

  const nextBuild = "index-pwaE2eNextBuild";
  await page.evaluate(async (build) => {
    await navigator.serviceWorker.register(`/sw.js?build=${build}`, { scope: "/", updateViaCache: "none" });
  }, nextBuild);
  await page.waitForFunction(
    (build) => navigator.serviceWorker.controller?.scriptURL.endsWith(`/sw.js?build=${build}`) ?? false,
    nextBuild,
  );
  await expect
    .poll(async () => Object.keys(await readCaches(page)).sort())
    .toEqual([`dotteam-static-${revision}-${nextBuild}`, "other-origin-tool-cache"].sort());
});
