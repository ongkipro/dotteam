/* global self, caches, fetch, URL, Request, Response, Headers */
// DotTeam service worker (TASK-043). Hand-written, no dependency. It only makes
// the app shell faster and gives a failed navigation an honest offline page; it
// never stores a page, an API answer or a file, and it has no offline writes,
// background sync or push.
//
// Registered by src/app/pwa/register-service-worker.ts as `/sw.js?build=<id>`;
// `_headers` serves this file with `Cache-Control: no-cache`.
//
// - install: precaches the unhashed files the offline page and the manifest
//   need (PRECACHE_URLS), bypassing the HTTP cache;
// - activate: deletes every other `dotteam-` cache, then takes over open pages;
// - GET navigation: network first; only when the network fails, /offline.html;
// - GET /assets/*: content-hashed build files, cache first, at most
//   ASSET_CACHE_MAX_ENTRIES (the oldest entry is evicted first);
// - GET of a precached URL: cache first;
// - everything else, including PASS_THROUGH paths and every non-GET request,
//   is not answered here and goes to the network untouched.

/**
 * SHA-256 (first 16 hex digits) of the precached files, so a changed offline
 * page, icon or manifest gets a new cache even without a new app build.
 * tests/e2e/pwa-service-worker.spec.ts recomputes it and prints the new value.
 */
const PRECACHE_REVISION = "37f60fd8e8fe5035";

/** Build id from the registration URL (the hashed entry chunk name). */
const BUILD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const requestedBuild = new URL(self.location.href).searchParams.get("build") ?? "";
const BUILD_ID = BUILD_ID_PATTERN.test(requestedBuild) ? requestedBuild : "unversioned";

const CACHE_PREFIX = "dotteam-";
const VERSION = `${PRECACHE_REVISION}-${BUILD_ID}`;
const STATIC_CACHE = `${CACHE_PREFIX}static-${VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${VERSION}`;
const ASSET_CACHE_MAX_ENTRIES = 100;

const OFFLINE_URL = "/offline.html";
const PRECACHE_URLS = [
  "/offline.html",
  "/offline.css",
  "/brand/dotteam-wordmark.svg",
  "/brand/dotteam-monogram.svg",
  "/manifest.webmanifest",
  "/icons/dotteam-192.png",
  "/icons/dotteam-512.png",
  "/icons/dotteam-maskable-512.png",
];
const PRECACHE_PATHS = new Set(PRECACHE_URLS);

/** Private and unlisted route classes: never answered or stored here. */
function isPassThroughPath(pathname) {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/files" ||
    pathname.startsWith("/files/") ||
    pathname === "/p" ||
    pathname.startsWith("/p/") ||
    pathname.startsWith("/mcp") ||
    pathname === "/.well-known" ||
    pathname.startsWith("/.well-known/")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.all(PRECACHE_URLS.map((url) => precache(cache, url)));
      await self.skipWaiting();
    })(),
  );
});

/**
 * Stores `url` fresh from the network (bypassing the HTTP cache); only a
 * complete same-origin answer that is not private or no-store. The asset
 * layer redirects `/offline.html` to `/offline` (`html_handling`), and a
 * browser refuses a redirected response as a navigation answer, so a
 * redirected response is stored as a plain copy under the requested URL.
 * The copy's body is already decoded, so the original `Content-Encoding` and
 * `Content-Length` (of the encoded body) are dropped.
 */
async function precache(cache, url) {
  const response = await fetch(new Request(url, { cache: "reload" }));
  if (response.status !== 200 || response.type !== "basic" || isPrivateResponse(response)) {
    throw new Error(`precache ${url} answered ${response.status} ${response.type}`);
  }
  let stored = response;
  if (response.redirected) {
    const headers = new Headers(response.headers);
    headers.delete("Content-Encoding");
    headers.delete("Content-Length");
    stored = new Response(await response.blob(), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  await cache.put(url, stored);
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const current = new Set([STATIC_CACHE, ASSET_CACHE]);
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && !current.has(name))
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isPassThroughPath(url.pathname)) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirstAsset(event, request));
  } else if (PRECACHE_PATHS.has(url.pathname) && url.search === "") {
    event.respondWith(cacheFirstPrecached(request));
  }
});

/** The live page from the network; on a network failure only the offline page, never a stored page. */
async function networkFirstNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    const offline = await caches.match(OFFLINE_URL, { cacheName: STATIC_CACHE });
    return offline ?? Response.error();
  }
}

async function cacheFirstPrecached(request) {
  const cached = await caches.match(request, { cacheName: STATIC_CACHE });
  return cached ?? fetch(request);
}

async function cacheFirstAsset(event, request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isStorableAsset(response)) {
    const copy = response.clone();
    event.waitUntil(
      (async () => {
        await cache.put(request, copy);
        await evictOldestAssets(cache);
      })(),
    );
  }
  return response;
}

/**
 * Only a complete same-origin build file answered at the requested URL: not
 * an error, a partial, opaque or redirected answer, a private response or the
 * SPA `index.html` fallback the asset layer returns for a missing `/assets/*`
 * file.
 */
function isStorableAsset(response) {
  const contentType = response.headers.get("Content-Type") ?? "";
  return (
    response.status === 200 &&
    response.type === "basic" &&
    !response.redirected &&
    !isPrivateResponse(response) &&
    !contentType.toLowerCase().startsWith("text/html")
  );
}

/** `Cache-Control` forbids keeping the answer (`private` or `no-store`). */
function isPrivateResponse(response) {
  const cacheControl = response.headers.get("Cache-Control") ?? "";
  return /\b(?:no-store|private)\b/i.test(cacheControl);
}

async function evictOldestAssets(cache) {
  const keys = await cache.keys();
  const excess = keys.length - ASSET_CACHE_MAX_ENTRIES;
  for (let index = 0; index < excess; index += 1) {
    await cache.delete(keys[index]);
  }
}
