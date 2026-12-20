// Post-sign-in return path (`next`) for the `/app` session boundary
// (`ui.session`). Only a same-origin path inside `/app` is ever followed;
// anything else falls back to `/app`, so `next` cannot become an open redirect.

export const APP_HOME_PATH = "/app" as const;
export const SIGN_IN_PATH = "/sign-in" as const;

/** Longest `next` value considered; a longer one is ignored, not truncated. */
const NEXT_PATH_MAX_LENGTH = 2048;

const SAME_ORIGIN_PROBE_BASE = "https://same-origin.invalid";

// URL parsing strips ASCII tab, LF and CR anywhere in the input (WHATWG URL),
// so `/\t/evil.example` would resolve to `//evil.example`; reject every ASCII
// control character before parsing (same rule as `assertSameOriginPath`).
// eslint-disable-next-line no-control-regex
const ASCII_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

/**
 * The normalized `pathname + search` of `value` when it is a same-origin path
 * under `/app`, else `null`. Rejects absolute and protocol-relative URLs,
 * backslashes, control characters and any path that leaves `/app` after
 * dot-segment resolution. The fragment is always dropped: it may carry a
 * hand-off token, which must never reach a query string.
 */
export function safeNextPath(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > NEXT_PATH_MAX_LENGTH ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    ASCII_CONTROL_PATTERN.test(value)
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value, SAME_ORIGIN_PROBE_BASE);
  } catch {
    return null;
  }
  if (url.origin !== SAME_ORIGIN_PROBE_BASE) {
    return null;
  }
  const { pathname } = url;
  if (pathname !== APP_HOME_PATH && !pathname.startsWith(`${APP_HOME_PATH}/`)) {
    return null;
  }
  return `${pathname}${url.search}`;
}

/** `/sign-in?next=<path>` for a boundary redirect; plain `/sign-in` without a usable path. */
export function signInHref(next: string | null): string {
  const safe = safeNextPath(next);
  return safe === null
    ? SIGN_IN_PATH
    : `${SIGN_IN_PATH}?${new URLSearchParams({ next: safe }).toString()}`;
}
