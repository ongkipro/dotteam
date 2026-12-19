import { isAPIError } from "better-auth/api";
import type { Context, MiddlewareHandler } from "hono";
import { createDb } from "../src/db/client";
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

export interface AuthenticatedPrincipal {
  user: { id: string; email: string; name: string };
  sessionId: string;
  membership: Membership & { status: "active" };
}

export type WorkerEnv = {
  Bindings: Env;
  Variables: { principal: AuthenticatedPrincipal };
};

const AUTH_REQUIRED_BODY = { ok: false, error: "AUTH_REQUIRED" } as const;
const FORBIDDEN_BODY = { ok: false, error: "FORBIDDEN" } as const;
const NOT_FOUND_BODY = { ok: false, error: "NOT_FOUND" } as const;
const TEMPORARILY_UNAVAILABLE_BODY = {
  ok: false,
  error: "TEMPORARILY_UNAVAILABLE",
} as const;

/** Methods that never change state; every other method needs a same-origin `Origin`. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

const ORIGIN_MISMATCH_BODY = {
  ok: false,
  error: "FORBIDDEN",
  reason: "ORIGIN_MISMATCH",
} as const;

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
    return c.json(NOT_FOUND_BODY, 404);
  }
  return createAuth(c.env, executionCtxOf(c)).handler(c.req.raw);
}

type GateOutcome =
  | { kind: "allowed"; principal: AuthenticatedPrincipal; refreshedCookies: string[] }
  | { kind: "unauthenticated" }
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
 * Protected `/api/*` gate: loads the session from D1 (cookie cache bypassed)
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
      return c.json(NOT_FOUND_BODY, 404);
    }
    if (!hasSameOriginForUnsafeMethod(c)) {
      return c.json(ORIGIN_MISMATCH_BODY, 403);
    }
    outcome = await resolvePrincipal(c);
  } catch (error) {
    console.error(
      "auth gate failed closed",
      error instanceof Error ? error.message : "unknown error",
    );
    return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
  }
  if (outcome.kind === "unauthenticated") {
    return c.json(AUTH_REQUIRED_BODY, 401);
  }
  if (outcome.kind === "forbidden") {
    return c.json(FORBIDDEN_BODY, 403);
  }

  c.set("principal", outcome.principal);
  await next();
  for (const cookie of outcome.refreshedCookies) {
    c.res.headers.append("Set-Cookie", cookie);
  }
};

export const API_ME_PATH = "/api/v1/me" as const;

/** Sample protected endpoint: the caller's identity and current membership. */
export function handleMe(c: Context<WorkerEnv>): Response {
  const { user, membership } = c.get("principal");
  return c.json(
    {
      ok: true,
      user,
      membership: { role: membership.role, status: membership.status },
    },
    200,
  );
}
