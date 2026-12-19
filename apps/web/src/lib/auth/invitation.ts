import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { InvitableRole } from "../../db/invitation-schema";
import { INVITABLE_ROLES } from "../../db/invitation-schema";
import type { MemberRole } from "../../db/schema";
import { UTC_ISO_NOW_SQL_TEXT } from "../../db/utc-timestamp";
import {
  generateInvitationToken,
  hashInvitationToken,
  isInvitationTokenShape,
} from "./invitation-token";

/**
 * Invitation lifecycle on D1 (TASK-008, docs/spec/08 §Authentication,
 * invitation and offboarding contract, DEC-020, DEC-032).
 *
 * - Only an active `owner` may create or revoke invitations (DEC-020: user and
 *   invitation administration is owner-exclusive); `owner` itself is not
 *   invitable.
 * - Every write is one D1 `batch()` (one SQLite transaction) whose statements
 *   re-check the authority and state in SQL, so a concurrent change that
 *   commits first turns this batch into a no-op instead of a partial write.
 * - Audit rows are `INSERT … SELECT … FROM invitation WHERE id = ? AND
 *   last_mutation_id = ?`: they exist only when this batch changed the row.
 * - The granted role is read from the stored invitation, never from the
 *   acceptance payload.
 */

/** DEC-032: invitations expire after 7 days. */
export const INVITATION_TTL_DAYS = 7;
const INVITATION_TTL_MODIFIER = `+${INVITATION_TTL_DAYS} days`;

export const INVITATION_AUDIT_ACTIONS = {
  created: "identity.invitation_created",
  revoked: "identity.invitation_revoked",
  accepted: "identity.invitation_accepted",
} as const;

const NOW = UTC_ISO_NOW_SQL_TEXT;

const ACTIVE_OWNER_SQL = (userIdSql: string) =>
  `EXISTS (SELECT 1 FROM member WHERE member.user_id = ${userIdSql} AND member.role = 'owner' AND member.status = 'active')`;

/** A pending invitation that has not expired, addressed by `invitation` alias columns. */
const OPEN_INVITATION_SQL = `invitation.status = 'pending' AND invitation.expires_at > ${NOW}`;

export function isInvitableRole(role: MemberRole): role is InvitableRole {
  return (INVITABLE_ROLES as readonly string[]).includes(role);
}

export type InvitationGrantDecision =
  | { ok: true; role: InvitableRole }
  | { ok: false; reason: "FORBIDDEN" | "ROLE_NOT_GRANTABLE" };

/**
 * Who may invite whom (DEC-020): only an active `owner`, and only for a role
 * below `owner`. `Director`, `CTO` and `Staff` cannot invite anyone.
 */
export function authorizeInvitationGrant(
  inviter: { role: MemberRole; status: string } | null,
  requestedRole: MemberRole,
): InvitationGrantDecision {
  if (!inviter || inviter.status !== "active" || inviter.role !== "owner") {
    return { ok: false, reason: "FORBIDDEN" };
  }
  if (!isInvitableRole(requestedRole)) {
    return { ok: false, reason: "ROLE_NOT_GRANTABLE" };
  }
  return { ok: true, role: requestedRole };
}

export interface CreateInvitationInput {
  inviterUserId: string;
  /** Already normalized (trimmed, lowercased). */
  email: string;
  role: InvitableRole;
  transport: MutationTransport;
}

export type CreateInvitationResult =
  | { ok: true; invitationId: string; token: string; expiresAt: string }
  | { ok: false; reason: "FORBIDDEN" | "EMAIL_ALREADY_REGISTERED" | "INVITATION_PENDING" };

export async function createInvitation(
  d1: D1Database,
  input: CreateInvitationInput,
): Promise<CreateInvitationResult> {
  const token = generateInvitationToken();
  const tokenHash = await hashInvitationToken(token);
  const invitationId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const auditEventId = crypto.randomUUID();

  const [inserted, audited] = await d1.batch<{ expires_at: string }>([
    d1
      .prepare(
        `INSERT INTO invitation
           (id, token_hash, email, role, status, invited_by_user_id, expires_at, last_mutation_id)
         SELECT ?1, ?2, ?3, ?4, 'pending', ?5, strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?6), ?7
         WHERE ${ACTIVE_OWNER_SQL("?5")}
           AND NOT EXISTS (SELECT 1 FROM user WHERE user.email = ?3)
           AND NOT EXISTS (SELECT 1 FROM invitation WHERE invitation.email = ?3 AND ${OPEN_INVITATION_SQL})
         RETURNING expires_at`,
      )
      .bind(
        invitationId,
        tokenHash,
        input.email,
        input.role,
        input.inviterUserId,
        INVITATION_TTL_MODIFIER,
        mutationId,
      ),
    d1
      .prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id,
            resource_version, mutation_id, payload_json)
         SELECT ?1, ?2, ?3, ?4, 'invitation', invitation.id, 1, ?5,
                json_object('invitationId', invitation.id, 'role', invitation.role,
                            'expiresAt', invitation.expires_at)
         FROM invitation WHERE invitation.id = ?6 AND invitation.last_mutation_id = ?5`,
      )
      .bind(
        auditEventId,
        input.inviterUserId,
        input.transport,
        INVITATION_AUDIT_ACTIONS.created,
        mutationId,
        invitationId,
      ),
  ]);

  const expiresAt = inserted?.results[0]?.expires_at;
  if (inserted?.meta.changes === 1 && audited?.meta.changes === 1 && expiresAt) {
    return { ok: true, invitationId, token, expiresAt };
  }
  if (inserted?.meta.changes !== 0 || audited?.meta.changes !== 0) {
    throw new Error("invitation create wrote partial rows");
  }
  return { ok: false, reason: await classifyCreateRefusal(d1, input) };
}

async function classifyCreateRefusal(
  d1: D1Database,
  input: CreateInvitationInput,
): Promise<"FORBIDDEN" | "EMAIL_ALREADY_REGISTERED" | "INVITATION_PENDING"> {
  const row = await d1
    .prepare(
      `SELECT
         ${ACTIVE_OWNER_SQL("?1")} AS inviter_is_owner,
         EXISTS (SELECT 1 FROM user WHERE user.email = ?2) AS email_registered`,
    )
    .bind(input.inviterUserId, input.email)
    .first<{ inviter_is_owner: number; email_registered: number }>();
  if (!row?.inviter_is_owner) {
    return "FORBIDDEN";
  }
  return row.email_registered ? "EMAIL_ALREADY_REGISTERED" : "INVITATION_PENDING";
}

export interface RevokeInvitationInput {
  actorUserId: string;
  invitationId: string;
  transport: MutationTransport;
}

export type RevokeInvitationResult =
  | { ok: true }
  | { ok: false; reason: "FORBIDDEN" | "NOT_FOUND" | "NOT_PENDING" };

export async function revokeInvitation(
  d1: D1Database,
  input: RevokeInvitationInput,
): Promise<RevokeInvitationResult> {
  const mutationId = crypto.randomUUID();
  const auditEventId = crypto.randomUUID();

  const [updated, audited] = await d1.batch([
    d1
      .prepare(
        `UPDATE invitation
         SET status = 'revoked', revoked_at = ${NOW}, revoked_by_user_id = ?1,
             last_mutation_id = ?2, updated_at = ${NOW}
         WHERE id = ?3 AND status = 'pending' AND ${ACTIVE_OWNER_SQL("?1")}`,
      )
      .bind(input.actorUserId, mutationId, input.invitationId),
    d1
      .prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id,
            resource_version, mutation_id, payload_json)
         SELECT ?1, ?2, ?3, ?4, 'invitation', invitation.id, 2, ?5,
                json_object('invitationId', invitation.id)
         FROM invitation WHERE invitation.id = ?6 AND invitation.last_mutation_id = ?5`,
      )
      .bind(
        auditEventId,
        input.actorUserId,
        input.transport,
        INVITATION_AUDIT_ACTIONS.revoked,
        mutationId,
        input.invitationId,
      ),
  ]);

  if (updated?.meta.changes === 1 && audited?.meta.changes === 1) {
    return { ok: true };
  }
  if (updated?.meta.changes !== 0 || audited?.meta.changes !== 0) {
    throw new Error("invitation revoke wrote partial rows");
  }
  const row = await d1
    .prepare(
      `SELECT ${ACTIVE_OWNER_SQL("?1")} AS actor_is_owner,
              (SELECT status FROM invitation WHERE id = ?2) AS status`,
    )
    .bind(input.actorUserId, input.invitationId)
    .first<{ actor_is_owner: number; status: string | null }>();
  if (!row?.actor_is_owner) {
    return { ok: false, reason: "FORBIDDEN" };
  }
  return { ok: false, reason: row.status === null ? "NOT_FOUND" : "NOT_PENDING" };
}

export interface AcceptInvitationInput {
  token: string;
  name: string;
  password: string;
}

export interface AcceptInvitationDeps {
  /** Better Auth password hasher (`ctx.context.password.hash`). */
  hashPassword(password: string): Promise<string>;
}

/**
 * `INVALID_INVITATION` covers unknown, expired, revoked and already used
 * tokens, a revoked inviter and an address that already has an account, so
 * the caller cannot tell them apart.
 */
export type AcceptInvitationResult =
  | { ok: true; userId: string; memberId: string; role: InvitableRole }
  | { ok: false; reason: "INVALID_INVITATION" };

const INVALID_INVITATION = { ok: false, reason: "INVALID_INVITATION" } as const;

/**
 * Conditions under which an invitation may still activate a membership:
 * pending, unexpired, issued by an owner who is still active, and addressed
 * to an email without an account.
 */
const ACCEPTABLE_INVITATION_SQL = `${OPEN_INVITATION_SQL}
  AND ${ACTIVE_OWNER_SQL("invitation.invited_by_user_id")}
  AND NOT EXISTS (SELECT 1 FROM user WHERE user.email = invitation.email)`;

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

/**
 * Creates the user, credential account, active membership, bridging
 * `spike_actor` row and audit event, and marks the invitation accepted, in
 * one D1 batch. Two concurrent acceptances of the same token serialize in D1;
 * the second finds the invitation no longer pending and writes nothing.
 */
export async function acceptInvitation(
  d1: D1Database,
  input: AcceptInvitationInput,
  deps: AcceptInvitationDeps,
): Promise<AcceptInvitationResult> {
  if (!isInvitationTokenShape(input.token)) {
    return INVALID_INVITATION;
  }
  const tokenHash = await hashInvitationToken(input.token);
  const candidate = await d1
    .prepare(`SELECT id FROM invitation WHERE token_hash = ?1 AND ${ACCEPTABLE_INVITATION_SQL}`)
    .bind(tokenHash)
    .first<{ id: string }>();
  if (!candidate) {
    return INVALID_INVITATION;
  }

  const passwordHash = await deps.hashPassword(input.password);
  const invitationId = candidate.id;
  const userId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const auditEventId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const acceptedInThisBatch =
    "EXISTS (SELECT 1 FROM invitation WHERE invitation.id = ?2 AND invitation.last_mutation_id = ?3)";

  let results: D1Result<{ role: InvitableRole }>[];
  try {
    results = await d1.batch<{ role: InvitableRole }>([
      d1
        .prepare(
          `INSERT INTO user (id, name, email, email_verified)
           SELECT ?1, ?2, invitation.email, 0 FROM invitation
           WHERE invitation.id = ?3 AND invitation.token_hash = ?4 AND ${ACCEPTABLE_INVITATION_SQL}`,
        )
        .bind(userId, input.name, invitationId, tokenHash),
      d1
        .prepare(
          `UPDATE invitation
           SET status = 'accepted', accepted_at = ${NOW}, accepted_user_id = ?1,
               last_mutation_id = ?3, updated_at = ${NOW}
           WHERE id = ?2 AND status = 'pending'
             AND EXISTS (SELECT 1 FROM user WHERE user.id = ?1 AND user.email = invitation.email)`,
        )
        .bind(userId, invitationId, mutationId),
      d1
        .prepare(
          `INSERT INTO account (id, account_id, provider_id, user_id, password)
           SELECT ?4, ?1, 'credential', ?1, ?5 WHERE ${acceptedInThisBatch}`,
        )
        .bind(userId, invitationId, mutationId, accountId, passwordHash),
      d1
        .prepare(
          `INSERT INTO member (id, user_id, role, status)
           SELECT ?4, ?1, invitation.role, 'active' FROM invitation
           WHERE invitation.id = ?2 AND invitation.last_mutation_id = ?3
           RETURNING role`,
        )
        .bind(userId, invitationId, mutationId, memberId),
      d1
        .prepare(
          `INSERT INTO spike_actor (id, display_name, status)
           SELECT ?1, ?4, 'active' WHERE ${acceptedInThisBatch}`,
        )
        .bind(userId, invitationId, mutationId, input.name),
      d1
        .prepare(
          `INSERT INTO audit_event
             (id, actor_id, transport, action, resource_type, resource_id,
              resource_version, mutation_id, payload_json)
           SELECT ?4, ?1, 'web', ?5, 'invitation', invitation.id, 2, ?3,
                  json_object('invitationId', invitation.id, 'userId', ?1,
                              'memberId', ?6, 'role', invitation.role)
           FROM invitation WHERE invitation.id = ?2 AND invitation.last_mutation_id = ?3`,
        )
        .bind(
          userId,
          invitationId,
          mutationId,
          auditEventId,
          INVITATION_AUDIT_ACTIONS.accepted,
          memberId,
        ),
    ]);
  } catch (error) {
    // A concurrent writer took the email between the guard and the insert;
    // the whole batch rolled back.
    if (isUniqueConstraintError(error)) {
      return INVALID_INVITATION;
    }
    throw error;
  }

  const changes = results.map((result) => result.meta.changes);
  if (changes.every((count) => count === 0)) {
    return INVALID_INVITATION;
  }
  const role = results[3]?.results[0]?.role;
  if (!changes.every((count) => count === 1) || !role) {
    throw new Error(`invitation accept wrote partial rows: ${changes.join(",")}`);
  }
  return { ok: true, userId, memberId, role };
}
