import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  formCsrfMiddleware,
  requestPasswordReset,
  sessionMiddleware,
} from "better-auth/api";
import { createDb } from "../../db/client";
import { MEMBER_ROLES, type MemberRole } from "../../db/schema";
import {
  isAllowedPasswordLength,
  normalizeAuthEmail,
  normalizeAuthName,
} from "./bootstrap-owner";
import {
  acceptInvitation,
  authorizeInvitationGrant,
  createInvitation,
  revokeInvitation,
} from "./invitation";
import { findMembership, isActiveMembership, type Membership } from "./membership";
import {
  RECOVERY_AUDIT_ACTIONS,
  createRecoveryHandOff,
  recordRecoveryAudit,
  recoveryHandOffUrl,
} from "./recovery";

/**
 * DotTeam identity endpoints mounted below `/api/auth` (TASK-008). Serving
 * them through Better Auth's router means every call passes the same
 * `auth.handler(request)` pipeline as sign-in: D1 rate limiting, the router
 * origin check for cookie requests, the session membership gate in
 * `hooks.before` (cookie-session endpoints; token-only acceptance is exempt),
 * and `formCsrfMiddleware` for cookie-less browser requests (DEC-029).
 */
export const IDENTITY_PATHS = {
  createInvitation: "/invitation/create",
  revokeInvitation: "/invitation/revoke",
  acceptInvitation: "/invitation/accept",
  issueRecovery: "/recovery/issue",
} as const;

/** Better Auth's reset-token redemption endpoint, guarded by this plugin's hooks. */
export const RESET_PASSWORD_PATH = "/reset-password" as const;

/** SPA path that reads the invitation token from the URL fragment (Batch 01 screen). */
export const INVITATION_PAGE_PATH = "/invite" as const;

export const INVALID_INVITATION_CODE = "INVALID_INVITATION" as const;
const INVALID_INVITATION_MESSAGE =
  "This invitation link is not valid. Ask the workspace owner for a new one.";

/** Recipient link; the token is in the fragment so it never reaches server logs. */
export function invitationHandOffUrl(origin: string, token: string): string {
  return `${origin}${INVITATION_PAGE_PATH}#token=${encodeURIComponent(token)}`;
}

const MAX_ID_LENGTH = 128;
const MAX_TOKEN_INPUT_LENGTH = 256;

function bodyRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function validationError(message: string): APIError {
  return new APIError("BAD_REQUEST", { code: "VALIDATION_FAILED", message });
}

function boundedString(value: unknown, maxLength: number): string | null {
  return typeof value === "string" && value.length >= 1 && value.length <= maxLength
    ? value
    : null;
}

function isMemberRole(value: unknown): value is MemberRole {
  return typeof value === "string" && (MEMBER_ROLES as readonly string[]).includes(value);
}

function forbidden(code = "FORBIDDEN", message = "Owner authority is required"): APIError {
  return new APIError("FORBIDDEN", { code, message });
}

export interface IdentityPluginOptions {
  d1: D1Database;
  /** Serving origin (`BETTER_AUTH_URL`), used to build hand-off links. */
  origin: string;
}

/**
 * Builds the plugin plus the `emailAndPassword` callbacks that share its
 * recovery hand-off slot. Create once per Better Auth instance.
 */
export function createIdentityPlugin({ d1, origin }: IdentityPluginOptions) {
  const db = createDb(d1);
  const recoveryHandOff = createRecoveryHandOff();

  /** Authoritative D1 re-read of the caller's membership; only an active owner passes. */
  async function requireActiveOwner(userId: string): Promise<Membership> {
    const membership = await findMembership(db, userId);
    if (!isActiveMembership(membership) || membership.role !== "owner") {
      throw forbidden();
    }
    return membership;
  }

  /**
   * Refuses a reset token whose target is no longer an active member, with
   * Better Auth's own `INVALID_TOKEN` response, before any password hashing or
   * write. The token is neither consumed nor told apart from an unknown one.
   * Requests the endpoint rejects before its token lookup (missing token,
   * out-of-policy password) pass through so their answer stays unchanged.
   */
  const resetPasswordMembershipGuard = createAuthMiddleware(async (ctx) => {
    const body = bodyRecord(ctx.body);
    const query = bodyRecord(ctx.query);
    // Same token precedence as Better Auth's `resetPassword` endpoint.
    const token: unknown = body.token || query.token;
    const newPassword = body.newPassword;
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      typeof newPassword !== "string" ||
      !isAllowedPasswordLength(newPassword)
    ) {
      return;
    }
    const verification = await ctx.context.internalAdapter.findVerificationValue(
      `reset-password:${token}`,
    );
    if (!verification || verification.expiresAt < new Date()) {
      return;
    }
    const membership = await findMembership(db, verification.value);
    if (!isActiveMembership(membership)) {
      throw new APIError("BAD_REQUEST", { code: "INVALID_TOKEN", message: "Invalid token" });
    }
  });

  const plugin = {
    id: "dotteam-identity",
    hooks: {
      before: [
        // Origin/Fetch-Metadata check also for cookie-less redemption, as on
        // `/invitation/accept` (the router checks Origin only with a cookie).
        { matcher: (ctx) => ctx.path === RESET_PASSWORD_PATH, handler: formCsrfMiddleware },
        {
          matcher: (ctx) => ctx.path === RESET_PASSWORD_PATH,
          handler: resetPasswordMembershipGuard,
        },
      ],
    },
    endpoints: {
      createDotteamInvitation: createAuthEndpoint(
        IDENTITY_PATHS.createInvitation,
        {
          method: "POST",
          use: [formCsrfMiddleware, sessionMiddleware],
          metadata: { noStore: true },
        },
        async (ctx) => {
          const inviterUserId = ctx.context.session.user.id;
          const inviter = await requireActiveOwner(inviterUserId);
          const body = bodyRecord(ctx.body);
          const email =
            typeof body.email === "string" ? normalizeAuthEmail(body.email) : null;
          if (email === null) {
            throw validationError("email must be a valid address");
          }
          if (!isMemberRole(body.role)) {
            throw validationError(`role must be one of ${MEMBER_ROLES.join(", ")}`);
          }
          const grant = authorizeInvitationGrant(inviter, body.role);
          if (!grant.ok) {
            throw grant.reason === "FORBIDDEN"
              ? forbidden()
              : forbidden("ROLE_NOT_GRANTABLE", "This role cannot be granted by invitation");
          }

          const created = await createInvitation(d1, {
            inviterUserId,
            email,
            role: grant.role,
            transport: "web",
          });
          if (!created.ok) {
            if (created.reason === "FORBIDDEN") {
              throw forbidden();
            }
            throw new APIError("CONFLICT", {
              code: created.reason,
              message:
                created.reason === "EMAIL_ALREADY_REGISTERED"
                  ? "An account with this email already exists"
                  : "A pending invitation for this email exists; revoke it first",
            });
          }
          return ctx.json({
            invitation: {
              id: created.invitationId,
              email,
              role: grant.role,
              status: "pending",
              expiresAt: created.expiresAt,
            },
            acceptUrl: invitationHandOffUrl(origin, created.token),
          });
        },
      ),

      revokeDotteamInvitation: createAuthEndpoint(
        IDENTITY_PATHS.revokeInvitation,
        { method: "POST", use: [formCsrfMiddleware, sessionMiddleware] },
        async (ctx) => {
          const actorUserId = ctx.context.session.user.id;
          await requireActiveOwner(actorUserId);
          const invitationId = boundedString(bodyRecord(ctx.body).invitationId, MAX_ID_LENGTH);
          if (invitationId === null) {
            throw validationError("invitationId is required");
          }
          const revoked = await revokeInvitation(d1, {
            actorUserId,
            invitationId,
            transport: "web",
          });
          if (!revoked.ok) {
            if (revoked.reason === "FORBIDDEN") {
              throw forbidden();
            }
            if (revoked.reason === "NOT_FOUND") {
              throw new APIError("NOT_FOUND", {
                code: "INVITATION_NOT_FOUND",
                message: "Invitation not found",
              });
            }
            throw new APIError("CONFLICT", {
              code: "INVITATION_NOT_PENDING",
              message: "Only a pending invitation can be revoked",
            });
          }
          return ctx.json({ status: true });
        },
      ),

      acceptDotteamInvitation: createAuthEndpoint(
        IDENTITY_PATHS.acceptInvitation,
        { method: "POST", use: [formCsrfMiddleware] },
        async (ctx) => {
          const body = bodyRecord(ctx.body);
          const token = boundedString(body.token, MAX_TOKEN_INPUT_LENGTH);
          const name = typeof body.name === "string" ? normalizeAuthName(body.name) : null;
          const password = typeof body.password === "string" ? body.password : null;
          if (name === null) {
            throw validationError("name must be 1-100 characters");
          }
          if (password === null || !isAllowedPasswordLength(password)) {
            throw validationError("password must be 12-128 characters");
          }
          // Role, email and inviter come only from the stored invitation;
          // any other body field is ignored.
          const accepted =
            token === null
              ? null
              : await acceptInvitation(
                  d1,
                  { token, name, password },
                  { hashPassword: (value) => ctx.context.password.hash(value) },
                );
          if (!accepted?.ok) {
            throw new APIError("BAD_REQUEST", {
              code: INVALID_INVITATION_CODE,
              message: INVALID_INVITATION_MESSAGE,
            });
          }
          return ctx.json({ status: true });
        },
      ),

      issueDotteamRecovery: createAuthEndpoint(
        IDENTITY_PATHS.issueRecovery,
        {
          method: "POST",
          use: [formCsrfMiddleware, sessionMiddleware],
          metadata: { noStore: true },
        },
        async (ctx) => {
          const actorUserId = ctx.context.session.user.id;
          await requireActiveOwner(actorUserId);
          const targetUserId = boundedString(bodyRecord(ctx.body).userId, MAX_ID_LENGTH);
          if (targetUserId === null) {
            throw validationError("userId is required");
          }
          if (targetUserId === actorUserId) {
            // A stolen owner session must not be able to take over the owner
            // account; the owner uses change-password or the break-glass command.
            throw forbidden(
              "RECOVERY_SELF_ISSUE_FORBIDDEN",
              "Recovery cannot be issued for your own account",
            );
          }
          const target = await findMembership(db, targetUserId);
          if (!target) {
            throw new APIError("NOT_FOUND", {
              code: "MEMBER_NOT_FOUND",
              message: "Member not found",
            });
          }
          if (!isActiveMembership(target)) {
            throw new APIError("CONFLICT", {
              code: "MEMBER_NOT_ACTIVE",
              message: "Recovery can only be issued for an active member",
            });
          }
          const targetUser = await ctx.context.internalAdapter.findUserById(targetUserId);
          if (!targetUser) {
            throw new APIError("NOT_FOUND", {
              code: "MEMBER_NOT_FOUND",
              message: "Member not found",
            });
          }

          // Better Auth's own reset flow creates and stores the hashed,
          // single-use token; `sendResetPassword` hands it back here only.
          recoveryHandOff.arm(targetUserId);
          let token: string | null;
          try {
            await requestPasswordReset({
              body: { email: targetUser.email },
              context: ctx.context,
              asResponse: false,
            } as Parameters<typeof requestPasswordReset>[0]);
          } finally {
            token = recoveryHandOff.take();
          }
          if (token === null) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              code: "RECOVERY_NOT_ISSUED",
              message: "Recovery link could not be issued",
            });
          }
          // If this audit write fails the token is never returned, so it can
          // never be used and expires unused.
          await recordRecoveryAudit(d1, {
            actorUserId,
            targetUserId,
            transport: "web",
            action: RECOVERY_AUDIT_ACTIONS.issued,
          });
          return ctx.json({
            userId: targetUserId,
            resetUrl: recoveryHandOffUrl(origin, token),
            expiresInSeconds: ctx.context.options.emailAndPassword?.resetPasswordTokenExpiresIn,
          });
        },
      ),
    },
  } satisfies BetterAuthPlugin;

  return {
    plugin,
    /** `emailAndPassword.sendResetPassword`: no email; owner hand-off only. */
    sendResetPassword: recoveryHandOff.deliver,
    /** `emailAndPassword.onPasswordReset`: audits every completed recovery. */
    onPasswordReset: async ({ user }: { user: { id: string } }) => {
      await recordRecoveryAudit(d1, {
        actorUserId: user.id,
        targetUserId: user.id,
        transport: "web",
        action: RECOVERY_AUDIT_ACTIONS.used,
      });
    },
  };
}
