import { sha256Hex } from "@dotteam/shared";
import {
  DRY_RUN_HEADER,
  DRY_RUN_QUERY_PARAM,
  DRY_RUN_ROUTES,
  DRY_RUN_VALUE,
  INTEGRATION_REJECTION_REASONS,
  PAT_DISPLAY_PREFIX_LENGTH,
  PAT_SCOPES,
  PAT_TOKEN_PATTERN,
  PAT_TOKEN_PREFIX,
  patRouteAccess,
  type PatScope,
} from "@dotteam/shared/contracts/integrations";

/**
 * Personal access tokens (TASK-123, `identity.pat`, `B05-L1-04`): `dtp_` plus
 * 256 random bits from Web Crypto as 43 base64url characters. Only the SHA-256
 * hex of the whole token and its first `PAT_DISPLAY_PREFIX_LENGTH` characters
 * are stored; the plaintext exists in the response that creates it and is
 * never stored, logged or audited.
 */

const PAT_RANDOM_BYTES = 32;

export function generatePatToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(PAT_RANDOM_BYTES));
  const body = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${PAT_TOKEN_PREFIX}${body}`;
}

/** `true` when `value` has the shape of a token from {@link generatePatToken}. */
export function isPatTokenShape(value: unknown): value is string {
  return typeof value === "string" && PAT_TOKEN_PATTERN.test(value);
}

/** Lowercase hex SHA-256 of the whole token: the stored `personal_access_token.token_hash`. */
export function hashPatToken(token: string): Promise<string> {
  return sha256Hex(token);
}

/** The stored `token_prefix`: enough to recognize a token in a list, never to use it. */
export function patDisplayPrefix(token: string): string {
  return token.slice(0, PAT_DISPLAY_PREFIX_LENGTH);
}

const BEARER_PREFIX = "Bearer ";

/**
 * The token of an `Authorization` header, or `null` for anything that is not
 * exactly `Bearer dtp_<43 base64url characters>`, so a malformed credential is
 * refused without a D1 read.
 */
export function parsePatAuthorization(header: string): string | null {
  const token = header.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length) : null;
  return isPatTokenShape(token) ? token : null;
}

/** The known scopes of a stored `scopes_json`, in `PAT_SCOPES` order; anything unreadable or unknown opens nothing. */
export function parsePatScopes(scopesJson: string): PatScope[] {
  let stored: unknown;
  try {
    stored = JSON.parse(scopesJson);
  } catch {
    return [];
  }
  return Array.isArray(stored) ? PAT_SCOPES.filter((scope) => stored.includes(scope)) : [];
}

// Request rules of the gates in `worker/auth.ts` (`B05-L1-04`–`06`), without D1.

/** Query parameters that could carry a token; a URL ends up in logs and history, so any of them is refused. */
const TOKEN_QUERY_PARAMS: readonly string[] = ["token", "access_token", "pat"];

export function hasTokenQueryParam(params: URLSearchParams): boolean {
  return [...params.keys()].some((name) => TOKEN_QUERY_PARAMS.includes(name.toLowerCase()));
}

/** `true` when a token with `scopes` may call the `METHOD /path` route pattern; `null` is an unmatched route. */
export function patMayCallRoute(scopes: readonly PatScope[], route: string | null): boolean {
  const access = route === null ? null : patRouteAccess(route);
  return access === "any" || (access !== null && scopes.includes(access));
}

export type DryRunRequest = { kind: "none" } | { kind: "dry_run" } | { kind: "refused"; field: string; reason: string };

/**
 * The strict dry-run flag of a request (`B05-L1-06`): every value given in the
 * query and the header must be exactly `1`, and the route must have a dry run.
 * Anything else is refused, so a flag is never silently ignored: a query name
 * in another letter case (`?dryrun=1`) is the flag misspelled, and a repeated
 * header arrives as one comma-joined value. `field` names the wrong one.
 */
export function readDryRun(params: URLSearchParams, headers: Headers, route: string | null): DryRunRequest {
  const queryFlags = [...params].filter(([name]) => name.toLowerCase() === DRY_RUN_QUERY_PARAM.toLowerCase());
  const headerValue = headers.get(DRY_RUN_HEADER);
  if (queryFlags.length === 0 && headerValue === null) {
    return { kind: "none" };
  }
  const queryExact =
    queryFlags.length <= 1 &&
    queryFlags.every(([name, value]) => name === DRY_RUN_QUERY_PARAM && value === DRY_RUN_VALUE);
  if (!queryExact) {
    return { kind: "refused", field: DRY_RUN_QUERY_PARAM, reason: INTEGRATION_REJECTION_REASONS.dryRunInvalid };
  }
  if (headerValue !== null && headerValue !== DRY_RUN_VALUE) {
    return { kind: "refused", field: DRY_RUN_HEADER, reason: INTEGRATION_REJECTION_REASONS.dryRunInvalid };
  }
  if (route === null || !(DRY_RUN_ROUTES as readonly string[]).includes(route)) {
    const field = queryFlags.length > 0 ? DRY_RUN_QUERY_PARAM : DRY_RUN_HEADER;
    return { kind: "refused", field, reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported };
  }
  return { kind: "dry_run" };
}
