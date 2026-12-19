/**
 * Response header policy for the Worker and the static app shell (TASK-004).
 *
 * Static asset hits skip Worker middleware, so `public/_headers` repeats
 * `STATIC_APP_SECURITY_HEADERS` for the asset layer; the integration routing
 * test keeps both copies identical.
 */

export const PRIVATE_CACHE_CONTROL = "private, no-store" as const;

/**
 * CSP for the React shell. `style-src 'unsafe-inline'` is required by the
 * inline `style` attribute in `index.html`; scripts stay `'self'` only.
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

/** Unlisted client publication routes: `/p/*` (docs/spec/05). */
export const UNLISTED_ROUTE_HEADERS = {
  ...PRIVATE_ROUTE_HEADERS,
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, noarchive",
} as const;

export function setHeaders(
  headers: Headers,
  values: Readonly<Record<string, string>>,
): void {
  for (const [name, value] of Object.entries(values)) {
    headers.set(name, value);
  }
}
