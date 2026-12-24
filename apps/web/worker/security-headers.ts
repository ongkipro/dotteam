import type { MiddlewareHandler } from "hono";

/**
 * Response header policy for the Worker and the static app shell (TASK-004;
 * TASK-097 splits the `/p/*` CSP out of the unlisted base set).
 *
 * Static asset hits skip Worker middleware, so `public/_headers` repeats
 * `STATIC_APP_SECURITY_HEADERS` for the asset layer; the integration routing
 * test keeps both copies identical.
 */

export const PRIVATE_CACHE_CONTROL = "private, no-store" as const;

/**
 * CSP for the React shell; scripts stay `'self'` only. `style-src` keeps
 * `'unsafe-inline'` because the built app inserts `<style>` elements at run
 * time. Measured (TASK-043, tests/e2e/pwa-csp.spec.ts): sonner injects its
 * stylesheet when the module loads, on every page. By their source, Radix
 * modal overlays (react-remove-scroll) inject a scroll-lock rule with a
 * computed width, which no hash can allow. With it, the built app reports
 * zero CSP violations.
 */
export const STATIC_APP_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** CSP for Worker-generated JSON and HTML: nothing loads, nothing frames it. */
export const WORKER_RESPONSE_CONTENT_SECURITY_POLICY =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const STATIC_APP_SECURITY_HEADERS = {
  "Content-Security-Policy": STATIC_APP_CONTENT_SECURITY_POLICY,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
} as const;

/** Private Worker routes: `/api/*`, `/mcp/*`, `/.well-known/*`, `/files/*`. */
export const PRIVATE_ROUTE_HEADERS = {
  "Cache-Control": PRIVATE_CACHE_CONTROL,
  "Content-Security-Policy": WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
} as const;

/**
 * Unlisted client publication routes `/p/*` (docs/spec/05, `B04-L1-08`):
 * the base set every response gets, without the CSP, which each handler may
 * set itself (`PUBLIC_JOURNEY_CSP`, `PUBLIC_ASSET_HEADERS`).
 */
export const UNLISTED_ROUTE_BASE_HEADERS = {
  "Cache-Control": PRIVATE_CACHE_CONTROL,
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, noarchive",
} as const;

/** What a `/p/*` response carries when its handler set no CSP: the base set plus the Worker fallback CSP. */
export const UNLISTED_ROUTE_HEADERS = {
  ...UNLISTED_ROUTE_BASE_HEADERS,
  "Content-Security-Policy": WORKER_RESPONSE_CONTENT_SECURITY_POLICY,
} as const;

/** Validators a `/p/*` response must never carry: nothing for a cache to revalidate against. */
const UNLISTED_ROUTE_STRIPPED_HEADERS = ["ETag", "Last-Modified"] as const;

/**
 * `/p/*` header middleware (`app.use("/p/*", assignRequestId, …)`): after
 * the handler it sets `UNLISTED_ROUTE_BASE_HEADERS`, drops `ETag` and
 * `Last-Modified`, and keeps a handler-set CSP, adding
 * `WORKER_RESPONSE_CONTENT_SECURITY_POLICY` only when the handler set none.
 * After an error it serves `unavailable()` (the neutral `503` page of
 * `share-link-denial.ts`) as a fresh response, so no header a failing
 * handler had set (a CSP, a `Content-Disposition`) survives; the error
 * handler logs it. This module stays free of Worker bindings, since the
 * browser suites import it.
 */
export function unlistedRouteHeaders(unavailable: () => Response): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.error !== undefined) {
      c.res = undefined;
      c.res = unavailable();
    }
    const headers = c.res.headers;
    setHeaders(headers, UNLISTED_ROUTE_BASE_HEADERS);
    for (const name of UNLISTED_ROUTE_STRIPPED_HEADERS) {
      headers.delete(name);
    }
    if (!headers.has("Content-Security-Policy")) {
      headers.set("Content-Security-Policy", WORKER_RESPONSE_CONTENT_SECURITY_POLICY);
    }
  };
}

/** A CSP hash source: `'sha256-<44-character base64>'`. */
const CSP_SHA256_SOURCE = /^'sha256-[A-Za-z0-9+/]{43}='$/;

export interface PublicJourneyCspSources {
  /** Hash sources of the inline stylesheet(s); at least one. */
  styleSources: readonly string[];
  /** Hash sources of the inline print script; none renders `script-src 'none'` (preview mode). */
  scriptSources: readonly string[];
}

/**
 * `PUBLIC_JOURNEY_CSP` of the server-rendered client page (`B04-L1-04`):
 * nothing loads but the hash-allowed inline stylesheet and print script and
 * same-origin images (Worker-mediated media); no base URI, no form target,
 * no framing. Every source must be a `'sha256-…'` hash source, so no
 * `'unsafe-inline'` or host can be passed in.
 */
export function publicJourneyCsp(sources: PublicJourneyCspSources): string {
  const all = [...sources.styleSources, ...sources.scriptSources];
  if (sources.styleSources.length === 0 || !all.every((source) => CSP_SHA256_SOURCE.test(source))) {
    throw new TypeError("publicJourneyCsp needs 'sha256-…' hash sources and at least one style source");
  }
  const scriptSrc = sources.scriptSources.length === 0 ? "'none'" : sources.scriptSources.join(" ");
  return `default-src 'none'; style-src ${sources.styleSources.join(" ")}; script-src ${scriptSrc}; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

/**
 * Headers of a public media response `GET /p/:token/assets/:assetId`
 * (`B04-L1-07`); the handler adds `Content-Type` and the `inline` or
 * `attachment` `Content-Disposition`.
 */
export const PUBLIC_ASSET_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; sandbox",
} as const;

export function setHeaders(
  headers: Headers,
  values: Readonly<Record<string, string>>,
): void {
  for (const [name, value] of Object.entries(values)) {
    headers.set(name, value);
  }
}
