/**
 * Controlled first-owner bootstrap (TASK-007, docs/spec/08 §Bootstrap).
 *
 * There is no HTTP route for this: it runs from integration tests and from the
 * local-only `bootstrap-owner-cli.mjs` command. It refuses when any `owner`
 * membership exists (any status), and writes the user, credential account,
 * owner membership, bridging `spike_actor` row and `audit_event` in one D1
 * `batch()` (one SQLite transaction). Every insert is guarded inside SQL, so a
 * concurrent bootstrap that commits first leaves this batch writing nothing.
 *
 * The `spike_actor` row exists only because the TASK-005 spike `audit_event`
 * references `spike_actor(id)`; it is a bridge until the Batch 01 anchor
 * replaces the spike tables. Membership and revocation authority is solely the
 * `member` table. The same command also performs owner break-glass recovery
 * (`breakGlassOwner` below, TASK-008).
 *
 * This module keeps runtime imports out (type-only imports are erased), so
 * Node can load it directly through type stripping from the CLI.
 */

export const AUTH_PASSWORD_MIN_LENGTH = 12;
export const AUTH_PASSWORD_MAX_LENGTH = 128;

const EMAIL_MAX_LENGTH = 254;
const NAME_MAX_LENGTH = 100;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed, lowercased address, or `null` when it is not a plausible email. */
export function normalizeAuthEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email) ? email : null;
}

/** Trimmed display name of 1-100 characters, or `null`. */
export function normalizeAuthName(value: string): string | null {
  const name = value.trim();
  return name.length >= 1 && name.length <= NAME_MAX_LENGTH ? name : null;
}

export function isAllowedPasswordLength(password: string): boolean {
  return (
    password.length >= AUTH_PASSWORD_MIN_LENGTH && password.length <= AUTH_PASSWORD_MAX_LENGTH
  );
}

export const OWNER_BOOTSTRAP_AUDIT_ACTION = "identity.owner_bootstrapped";

export interface BootstrapOwnerInput {
  email: string;
  name: string;
  password: string;
}

export interface BootstrapOwnerDeps {
  /** Better Auth password hasher (`ctx.password.hash` or `better-auth/crypto`). */
  hashPassword(password: string): Promise<string>;
}

export type BootstrapOwnerResult =
  | { ok: true; userId: string; memberId: string; auditEventId: string }
  | { ok: false; reason: "OWNER_EXISTS" };

const OWNER_EXISTS_SQL = "SELECT 1 AS found FROM member WHERE role = 'owner' LIMIT 1";

function normalizeInput(input: BootstrapOwnerInput): BootstrapOwnerInput {
  const email = normalizeAuthEmail(input.email);
  const name = normalizeAuthName(input.name);
  if (email === null) {
    throw new RangeError("bootstrap owner email is not a valid address");
  }
  if (name === null) {
    throw new RangeError(`bootstrap owner name must be 1-${NAME_MAX_LENGTH} characters`);
  }
  if (!isAllowedPasswordLength(input.password)) {
    throw new RangeError(
      `bootstrap owner password must be ${AUTH_PASSWORD_MIN_LENGTH}-${AUTH_PASSWORD_MAX_LENGTH} characters`,
    );
  }
  return { email, name, password: input.password };
}

export async function bootstrapOwner(
  d1: D1Database,
  input: BootstrapOwnerInput,
  deps: BootstrapOwnerDeps,
): Promise<BootstrapOwnerResult> {
  const { email, name, password } = normalizeInput(input);

  if (await d1.prepare(OWNER_EXISTS_SQL).first()) {
    return { ok: false, reason: "OWNER_EXISTS" };
  }

  const passwordHash = await deps.hashPassword(password);
  const userId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const auditEventId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const userInserted = "EXISTS (SELECT 1 FROM user WHERE id = ?)";

  const results = await d1.batch([
    d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified)
         SELECT ?, ?, ?, 0
         WHERE NOT EXISTS (SELECT 1 FROM member WHERE role = 'owner')`,
      )
      .bind(userId, name, email),
    d1
      .prepare(
        `INSERT INTO account (id, account_id, provider_id, user_id, password)
         SELECT ?, ?, 'credential', ?, ? WHERE ${userInserted}`,
      )
      .bind(accountId, userId, userId, passwordHash, userId),
    d1
      .prepare(
        `INSERT INTO member (id, user_id, role, status)
         SELECT ?, ?, 'owner', 'active' WHERE ${userInserted}`,
      )
      .bind(memberId, userId, userId),
    d1
      .prepare(
        `INSERT INTO spike_actor (id, display_name, status)
         SELECT ?, ?, 'active' WHERE ${userInserted}`,
      )
      .bind(userId, name, userId),
    d1
      .prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id,
            resource_version, mutation_id, payload_json)
         SELECT ?, ?, 'cli', ?, 'member', ?, 1, ?, ?
         WHERE EXISTS (SELECT 1 FROM member WHERE id = ? AND role = 'owner')`,
      )
      .bind(
        auditEventId,
        userId,
        OWNER_BOOTSTRAP_AUDIT_ACTION,
        memberId,
        mutationId,
        JSON.stringify({ userId, role: "owner" }),
        memberId,
      ),
  ]);

  const changes = results.map((result) => result.meta.changes);
  if (changes.every((count) => count === 0)) {
    return { ok: false, reason: "OWNER_EXISTS" };
  }
  if (!changes.every((count) => count === 1)) {
    throw new Error(`owner bootstrap wrote partial rows: ${changes.join(",")}`);
  }
  return { ok: true, userId, memberId, auditEventId };
}

/**
 * Owner break-glass recovery (TASK-008, DEC-032, docs/spec/08 §Recovery).
 *
 * The owner cannot receive an owner-issued recovery link (nobody ranks above
 * the owner, and `/recovery/issue` refuses self-issue), so lost owner access
 * is recovered through this controlled local bootstrap command
 * (`bootstrap-owner-cli.mjs --break-glass`). It sets a new password on the
 * owner's credential account, ends every owner session and writes a reasoned
 * `audit_event`, all in one D1 `batch()`. There is no HTTP route for this.
 */

export const OWNER_BREAK_GLASS_AUDIT_ACTION = "identity.owner_break_glass";
const REASON_MAX_LENGTH = 500;

export interface BreakGlassOwnerInput {
  email: string;
  password: string;
  /** Mandatory, non-empty audit reason. */
  reason: string;
}

export interface BreakGlassOwnerDeps {
  /** Better Auth password hasher (`better-auth/crypto` `hashPassword`). */
  hashPassword(password: string): Promise<string>;
}

export type BreakGlassOwnerResult =
  | { ok: true; userId: string; sessionsEnded: number; auditEventId: string }
  | { ok: false; reason: "OWNER_NOT_FOUND" };

const OWNER_BY_EMAIL_SQL = `SELECT user.id AS id FROM member
  JOIN user ON user.id = member.user_id
  WHERE member.role = 'owner' AND user.email = ?1 LIMIT 1`;

export async function breakGlassOwner(
  d1: D1Database,
  input: BreakGlassOwnerInput,
  deps: BreakGlassOwnerDeps,
): Promise<BreakGlassOwnerResult> {
  const email = normalizeAuthEmail(input.email);
  if (email === null) {
    throw new RangeError("break-glass owner email is not a valid address");
  }
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > REASON_MAX_LENGTH) {
    throw new RangeError(`break-glass reason must be 1-${REASON_MAX_LENGTH} characters`);
  }
  if (!isAllowedPasswordLength(input.password)) {
    throw new RangeError("break-glass password must be 12-128 characters");
  }

  const owner = await d1.prepare(OWNER_BY_EMAIL_SQL).bind(email).first<{ id: string }>();
  if (!owner) {
    return { ok: false, reason: "OWNER_NOT_FOUND" };
  }

  const passwordHash = await deps.hashPassword(input.password);
  const auditEventId = crypto.randomUUID();
  const mutationId = crypto.randomUUID();
  const isOwner =
    "EXISTS (SELECT 1 FROM member WHERE member.user_id = ?1 AND member.role = 'owner')";

  const [updated, sessions, audited] = await d1.batch([
    d1
      .prepare(
        `UPDATE account SET password = ?2, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE user_id = ?1 AND provider_id = 'credential' AND ${isOwner}`,
      )
      .bind(owner.id, passwordHash),
    d1
      .prepare(`DELETE FROM session WHERE user_id = ?1 AND ${isOwner}`)
      .bind(owner.id),
    // The salted hash is unique, so its presence proves this batch's update.
    d1
      .prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id,
            resource_version, mutation_id, payload_json)
         SELECT ?2, ?1, 'cli', ?3, 'user', ?1, 1, ?4,
                json_object('userId', ?1, 'reason', ?5)
         WHERE EXISTS (SELECT 1 FROM account
                       WHERE user_id = ?1 AND provider_id = 'credential' AND password = ?6)`,
      )
      .bind(owner.id, auditEventId, OWNER_BREAK_GLASS_AUDIT_ACTION, mutationId, reason, passwordHash),
  ]);

  if (updated?.meta.changes !== 1 || audited?.meta.changes !== 1) {
    throw new Error("owner break-glass did not update exactly one credential account");
  }
  return {
    ok: true,
    userId: owner.id,
    sessionsEnded: sessions?.meta.changes ?? 0,
    auditEventId,
  };
}
