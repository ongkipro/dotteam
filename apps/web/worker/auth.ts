import type { MeResponse } from "@dotteam/shared/contracts/integrations";
import { isAPIError } from "better-auth/api";
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import { createDb } from "../src/db/client";
import type { MutationTransport } from "../src/db/guarded-mutation-batch";
import {
  authOrigin,
  createAuth,
  MEMBERSHIP_INACTIVE_CODE,
  type BackgroundTaskContext,
} from "../src/lib/auth/create-auth";
import {
  findMembership,
  isActiveMembership,
  type Membership,
} from "../src/lib/auth/membership";
import { authenticatePat, touchPatLastUsed, type PatGrant, type PatTransport } from "../src/lib/auth/pat-auth";
import { hasTokenQueryParam, parsePatAuthorization, patMayCallRoute, readDryRun } from "../src/lib/auth/pat-token";
import { apiError, logFailure } from "./api-error";

interface PrincipalBase {
  user: { id: string; email: string; name: string };
  membership: Membership & { status: "active" };
  /** Transport a write of this request is audited with; decided by the gate, never by a client header. */
  transport: MutationTransport;
}

/** A person in a browser, signed in with a session cookie. */
export interface SessionPrincipal extends PrincipalBase {
  authKind: "session";
  transport: "web";
  sessionId: string;
}

/** A personal access token acting as its member (TASK-123); the grant is a ceiling below the member's own rights. */
export interface PatPrincipal extends PrincipalBase {
  authKind: "pat";
  transport: PatTransport;
  pat: PatGrant;
}

export type AuthenticatedPrincipal = SessionPrincipal | PatPrincipal;

export type WorkerEnv = {
  Bindings: Env;
  Variables: {
    principal: AuthenticatedPrincipal;
    requestId: string;
    /** `true` only for a valid dry run on a `DRY_RUN_ROUTES` route: the handler must write nothing. */
    dryRun: boolean;
  };
};

/** Methods that never change state; every other method needs a same-origin `Origin`. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

function executionCtxOf(c: Context<WorkerEnv>): BackgroundTaskContext | undefined {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

/** Auth and session-bearing APIs are served only on the `BETTER_AUTH_URL` origin. */
function isServingOrigin(c: Context<WorkerEnv>): boolean {
  return new URL(c.req.url).origin === authOrigin(c.env);
}

/**
 * CSRF defense for cookie-authenticated state changes (docs/spec/08): an
 * unsafe method must carry an `Origin` header equal to the `BETTER_AUTH_URL`
 * origin. A missing, opaque (`null`) or foreign `Origin` is refused, on top
 * of the `SameSite=Lax` session cookie.
 */
function hasSameOriginForUnsafeMethod(c: Context<WorkerEnv>): boolean {
  if (SAFE_METHODS.has(c.req.method)) {
    return true;
  }
  return c.req.header("Origin") === authOrigin(c.env);
}

/**
 * `/api/auth/*`: every Better Auth flow goes through `auth.handler(request)`,
 * so rate limiting (`onRequestRateLimit`) and origin/CSRF checks run (DEC-029).
 * A request whose origin differs from `BETTER_AUTH_URL` is not served.
 */
export async function handleAuthRequest(c: Context<WorkerEnv>): Promise<Response> {
  if (!isServingOrigin(c)) {
    return apiError(c, "NOT_FOUND");
  }
  return createAuth(c.env, executionCtxOf(c)).handler(c.req.raw);
}

type GateOutcome =
  | { kind: "allowed"; principal: AuthenticatedPrincipal; refreshedCookies: string[] }
  | { kind: "unauthenticated" }
  | { kind: "origin_mismatch" }
  | { kind: "forbidden" };

function isInactiveMembershipError(error: unknown): boolean {
  return (
    isAPIError(error) &&
    error.statusCode === 403 &&
    (error.body as { code?: unknown } | undefined)?.code === MEMBERSHIP_INACTIVE_CODE
  );
}

async function resolvePrincipal(c: Context<WorkerEnv>): Promise<GateOutcome> {
  const auth = createAuth(c.env, executionCtxOf(c));
  // The `hooks.before` membership gate in createAuth runs first, so an
  // inactive member is refused before the session is read or refreshed.
  const session = await auth.api
    .getSession({
      headers: c.req.raw.headers,
      query: { disableCookieCache: true },
      returnHeaders: true,
    })
    .catch((error: unknown) => {
      if (isInactiveMembershipError(error)) {
        return null;
      }
      throw error;
    });
  if (!session) {
    return { kind: "forbidden" };
  }
  const { headers, response } = session;
  if (!response) {
    return { kind: "unauthenticated" };
  }
  const membership = await findMembership(createDb(c.env.DB), response.user.id);
  if (!isActiveMembership(membership)) {
    return { kind: "forbidden" };
  }
  return {
    kind: "allowed",
    principal: {
      authKind: "session",
      transport: "web",
      user: {
        id: response.user.id,
        email: response.user.email,
        name: response.user.name,
      },
      sessionId: response.session.id,
      membership,
    },
    refreshedCookies: headers.getSetCookie(),
  };
}

/**
 * The token of an `Authorization` header. A malformed credential is refused
 * without a D1 read. A token needs no `Origin`, because a browser never sends
 * it on its own, but a foreign one that is present is refused.
 */
async function resolveTokenPrincipal(
  c: Context<WorkerEnv>,
  authorization: string,
  transport: PatTransport,
): Promise<GateOutcome> {
  const token = parsePatAuthorization(authorization);
  if (token === null) {
    return { kind: "unauthenticated" };
  }
  const origin = c.req.header("Origin");
  if (origin !== undefined && origin !== authOrigin(c.env)) {
    return { kind: "origin_mismatch" };
  }
  const authenticated = await authenticatePat(c.env.DB, token, transport);
  if (authenticated.kind !== "allowed") {
    return { kind: authenticated.kind === "wrong_transport" ? "forbidden" : "unauthenticated" };
  }
  const { user, membership, grant } = authenticated;
  return {
    kind: "allowed",
    principal: { authKind: "pat", transport, user, membership, pat: grant },
    refreshedCookies: [],
  };
}

/** The answer to a request that did not pass a gate. */
function gateRefusal(c: Context<WorkerEnv>, kind: Exclude<GateOutcome["kind"], "allowed">): Response {
  switch (kind) {
    case "unauthenticated":
      return apiError(c, "AUTH_REQUIRED");
    case "origin_mismatch":
      return apiError(c, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
    case "forbidden":
      return apiError(c, "FORBIDDEN");
  }
}

/**
 * `METHOD /path` of the handler Hono matched for this request, or `null` when
 * only middleware and catch-alls match. Read from the router, so an encoded or
 * odd path cannot be judged as another route than the one that runs. The
 * method is the request's own: Hono serves `HEAD` with the `GET` handler, and
 * `HEAD` is in no route list.
 */
function matchedRouteOf(c: Context<WorkerEnv>): string | null {
  const route = matchedRoutes(c).find(({ method }) => method !== "ALL");
  return route === undefined ? null : `${c.req.method} ${route.path}`;
}

/**
 * The checks after a caller is known (TASK-123): the strict dry-run flag for
 * a session and a token alike, then a token's scope against the exact route
 * (deny by default). Returns the refusal, or `null` to go on.
 */
function requestRefusal(c: Context<WorkerEnv>, principal: AuthenticatedPrincipal): Response | null {
  const route = matchedRouteOf(c);
  const dryRun = readDryRun(new URL(c.req.url).searchParams, c.req.raw.headers, route);
  if (dryRun.kind === "refused") {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: { [dryRun.field]: ["Send exactly 1, once, on a route that has a dry run."] },
      reason: dryRun.reason,
    });
  }
  if (principal.authKind === "pat" && !patMayCallRoute(principal.pat.scopes, route)) {
    return apiError(c, "FORBIDDEN");
  }
  c.set("dryRun", dryRun.kind === "dry_run");
  return null;
}

/** Records the use of a token; telemetry, so a failure is logged and never fails the request. */
async function recordTokenUse(c: Context<WorkerEnv>, principal: AuthenticatedPrincipal): Promise<void> {
  if (principal.authKind !== "pat") {
    return;
  }
  try {
    await touchPatLastUsed(c.env.DB, principal.pat.tokenId);
  } catch (error) {
    logFailure(c, "token last use not recorded", error);
  }
}

/**
 * Protected `/api/*` gate. A token in the URL is refused, also beside a valid
 * cookie. A request with an `Authorization` header is judged by that token
 * alone and never falls back to its cookie (TASK-123). Every other request
 * loads the session from D1 (cookie cache bypassed)
 * and re-reads the D1 membership on every request, so a committed suspension
 * or removal denies the very next request carrying the same cookie (DEC-004).
 * Unsafe methods without a same-origin `Origin` are refused with `403` before
 * the session is read, so no handler (D1 write or R2 put) runs for them.
 * Fails closed with `503` when D1 cannot answer.
 */
export const requireActiveMember: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  let outcome: GateOutcome;
  try {
    if (!isServingOrigin(c)) {
      return apiError(c, "NOT_FOUND");
    }
    if (hasTokenQueryParam(new URL(c.req.url).searchParams)) {
      return apiError(c, "AUTH_REQUIRED");
    }
    const authorization = c.req.header("Authorization");
    if (authorization !== undefined) {
      outcome = await resolveTokenPrincipal(c, authorization, "cli");
    } else if (!hasSameOriginForUnsafeMethod(c)) {
      return apiError(c, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
    } else {
      outcome = await resolvePrincipal(c);
    }
  } catch (error) {
    logFailure(c, "auth gate failed closed", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
  if (outcome.kind !== "allowed") {
    return gateRefusal(c, outcome.kind);
  }

  c.set("principal", outcome.principal);
  const refusal = requestRefusal(c, outcome.principal);
  if (refusal === null) {
    if (!c.get("dryRun")) {
      await recordTokenUse(c, outcome.principal);
    }
    await next();
  }
  const response = refusal ?? c.res;
  for (const cookie of outcome.refreshedCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  return refusal ?? undefined;
};

/**
 * `/mcp/*` gate (TASK-123): a personal access token with an MCP transport
 * scope and nothing else. The cookie is never read. The same origin and
 * URL-token rules as `/api/v1/*` apply; scopes are checked by each tool.
 */
export const requireMcpToken: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  let outcome: GateOutcome;
  try {
    if (!isServingOrigin(c)) {
      return apiError(c, "NOT_FOUND");
    }
    const authorization = c.req.header("Authorization");
    if (hasTokenQueryParam(new URL(c.req.url).searchParams) || authorization === undefined) {
      return apiError(c, "AUTH_REQUIRED");
    }
    outcome = await resolveTokenPrincipal(c, authorization, "mcp");
  } catch (error) {
    logFailure(c, "mcp gate failed closed", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
  if (outcome.kind !== "allowed") {
    return gateRefusal(c, outcome.kind);
  }
  c.set("principal", outcome.principal);
  c.set("dryRun", false);
  await recordTokenUse(c, outcome.principal);
  await next();
};

export const API_ME_PATH = "/api/v1/me" as const;

/** The caller's identity and current membership; a token caller also gets its own scopes and expiry. */
export function handleMe(c: Context<WorkerEnv>): Response {
  const principal = c.get("principal");
  const { user, membership } = principal;
  const body: MeResponse = {
    ok: true,
    user,
    membership: { role: membership.role, status: membership.status },
    ...(principal.authKind === "pat"
      ? { pat: { scopes: [...principal.pat.scopes], expiresAt: principal.pat.expiresAt } }
      : {}),
  };
  return c.json(body, 200);
}
