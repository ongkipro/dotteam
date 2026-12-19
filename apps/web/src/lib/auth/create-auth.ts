import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { createDb } from "../../db/client";
import { account, session, user, verification } from "../../db/schema";
import {
  AUTH_PASSWORD_MAX_LENGTH,
  AUTH_PASSWORD_MIN_LENGTH,
} from "./bootstrap-owner";
import { createIdentityPlugin, IDENTITY_PATHS } from "./identity-plugin";
import {
  findMembership,
  findMembershipBySessionToken,
  isActiveMembership,
} from "./membership";
import {
  createD1RateLimitStorage,
  createRateLimitKeyNormalizer,
} from "./rate-limit-storage";

export const AUTH_BASE_PATH = "/api/auth" as const;

/** Reset-token lifetime for the owner-issued recovery URL (DEC-032: 60 minutes). */
export const RESET_PASSWORD_TOKEN_TTL_SECONDS = 60 * 60;

/**
 * Better Auth paths not served over HTTP. Recovery is owner-issued only
 * (DEC-032): the self-service reset request is closed, and the owner endpoint
 * `/recovery/issue` runs the same Better Auth reset flow in process.
 */
export const DISABLED_AUTH_PATHS: readonly string[] = ["/request-password-reset"];

/**
 * Better Auth route patterns refused with 404 in `hooks.before`, for routes
 * `disabledPaths` cannot reach (it matches exact pathnames only). The
 * `GET /reset-password/:token` callback would answer as a token-validity
 * oracle and redirect the plaintext token into a query string; DotTeam hands
 * the token over only in the `/reset-password#token=…` fragment.
 */
export const DISABLED_AUTH_ROUTE_PATTERNS: ReadonlySet<string> = new Set([
  "/reset-password/:token",
]);
const BETTER_AUTH_SECRET_MIN_LENGTH = 32;
/** The `BETTER_AUTH_SECRET` value shipped in `apps/web/.dev.vars.example`. */
const BETTER_AUTH_SECRET_EXAMPLE_PLACEHOLDER =
  "replace-with-local-random-secret-of-32-plus-characters";

/**
 * Better Auth endpoint paths a suspended, removed or membership-less user may
 * still call with a session cookie: none of them reads or extends the session
 * (sign-in cannot create one for an inactive member; sign-out deletes it;
 * reset-password and invitation acceptance are token-authenticated and check
 * the target membership themselves). Every other endpoint is denied for such
 * a cookie (`MEMBERSHIP_INACTIVE`).
 */
export const MEMBERSHIP_EXEMPT_AUTH_PATHS: ReadonlySet<string> = new Set([
  "/sign-in/email",
  "/sign-out",
  "/reset-password",
  IDENTITY_PATHS.acceptInvitation,
  "/ok",
  "/error",
]);

export const MEMBERSHIP_INACTIVE_CODE = "MEMBERSHIP_INACTIVE" as const;

export type AuthEnv = Pick<Env, "DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">;

/** The part of the Worker execution context Better Auth background work needs. */
export interface BackgroundTaskContext {
  waitUntil(promise: Promise<unknown>): void;
}

/** Serving origin from `BETTER_AUTH_URL`; throws (fail closed) when unusable. */
export function authOrigin(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
  let url: URL;
  try {
    url = new URL(env.BETTER_AUTH_URL);
  } catch {
    throw new Error("BETTER_AUTH_URL must be an absolute http(s) origin");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("BETTER_AUTH_URL must be an absolute http(s) origin");
  }
  return url.origin;
}

function requireSecret(secret: string | undefined): string {
  const trimmed = secret?.trim() ?? "";
  if (trimmed.length < BETTER_AUTH_SECRET_MIN_LENGTH) {
    throw new Error(
      `BETTER_AUTH_SECRET must be at least ${BETTER_AUTH_SECRET_MIN_LENGTH} characters`,
    );
  }
  if (trimmed === BETTER_AUTH_SECRET_EXAMPLE_PLACEHOLDER) {
    throw new Error("BETTER_AUTH_SECRET still holds the .dev.vars.example placeholder");
  }
  return trimmed;
}

/**
 * Better Auth instance for one request, built from the Worker `env` (never a
 * module-level singleton). Email + password only, public sign-up disabled, no
 * organization plugin (DEC-032); sessions live only in D1 and the cookie cache
 * is off, so every session read hits the database.
 */
export function createAuth(env: AuthEnv, executionCtx?: BackgroundTaskContext) {
  const origin = authOrigin(env);
  const db = createDb(env.DB);
  const identity = createIdentityPlugin({ d1: env.DB, origin });
  let routePaths: readonly string[] = [];

  const auth = betterAuth({
    appName: "DotTeam",
    baseURL: origin,
    basePath: AUTH_BASE_PATH,
    secret: requireSecret(env.BETTER_AUTH_SECRET),
    trustedOrigins: [origin],
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: { user, session, account, verification },
    }),
    telemetry: { enabled: false },
    disabledPaths: [...DISABLED_AUTH_PATHS],
    plugins: [identity.plugin],
    // Reset tokens are stored as SHA-256 digests, never in plaintext (DEC-032).
    verification: { storeIdentifier: "hashed" },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: AUTH_PASSWORD_MIN_LENGTH,
      maxPasswordLength: AUTH_PASSWORD_MAX_LENGTH,
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: identity.sendResetPassword,
      onPasswordReset: identity.onPasswordReset,
    },
    session: {
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customStorage: createD1RateLimitStorage(
        env.DB,
        createRateLimitKeyNormalizer(() => routePaths),
      ),
      // Keys are paths below AUTH_BASE_PATH.
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/reset-password": { window: 60, max: 3 },
        "/reset-password/*": { window: 60, max: 3 },
        [IDENTITY_PATHS.acceptInvitation]: { window: 60, max: 5 },
        [IDENTITY_PATHS.issueRecovery]: { window: 60, max: 5 },
        [IDENTITY_PATHS.createInvitation]: { window: 60, max: 10 },
        [IDENTITY_PATHS.revokeInvitation]: { window: 60, max: 10 },
      },
    },
    advanced: {
      // Explicit: Better Auth skips the origin check by default under NODE_ENV=test.
      disableCSRFCheck: false,
      disableOriginCheck: false,
      ipAddress: {
        // Set by the Cloudflare edge; forwarded browser headers are not trusted.
        ipAddressHeaders: ["cf-connecting-ip"],
        disableIpTracking: false,
      },
      ...(executionCtx
        ? {
            backgroundTasks: {
              handler: (promise: Promise<unknown>) => executionCtx.waitUntil(promise),
            },
          }
        : {}),
    },
    hooks: {
      // Runs before every endpoint (HTTP and `auth.api`), so a session cookie
      // of an inactive member is refused before Better Auth reads, refreshes
      // or acts on the session (next-request revocation, DEC-004).
      before: createAuthMiddleware(async (ctx) => {
        if (DISABLED_AUTH_ROUTE_PATTERNS.has(ctx.path)) {
          throw new APIError("NOT_FOUND", { message: "Not Found" });
        }
        if (MEMBERSHIP_EXEMPT_AUTH_PATHS.has(ctx.path)) {
          return;
        }
        const token = await ctx.getSignedCookie(
          ctx.context.authCookies.sessionToken.name,
          ctx.context.secret,
        );
        if (!token) {
          return;
        }
        const sessionMembership = await findMembershipBySessionToken(db, token);
        if (sessionMembership && !isActiveMembership(sessionMembership.membership)) {
          throw new APIError("FORBIDDEN", {
            code: MEMBERSHIP_INACTIVE_CODE,
            message: "Membership is not active",
          });
        }
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // Only an active member may obtain a session.
          before: async (newSession) => {
            const membership = await findMembership(db, newSession.userId);
            return isActiveMembership(membership);
          },
        },
      },
    },
  });
  // Server-only endpoints (`auth.api` without an HTTP route) carry no path.
  routePaths = Object.values(auth.api).flatMap((endpoint) => {
    const path: unknown = endpoint.path;
    return typeof path === "string" ? [path] : [];
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
