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
 * `member` table.
 *
 * This module keeps runtime imports out (type-only imports are erased), so
 * Node can load it directly through type stripping from the CLI.
 */

export const AUTH_PASSWORD_MIN_LENGTH = 12;
export const AUTH_PASSWORD_MAX_LENGTH = 128;

const EMAIL_MAX_LENGTH = 254;
const NAME_MAX_LENGTH = 100;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw new RangeError("bootstrap owner email is not a valid address");
  }
  if (name.length < 1 || name.length > NAME_MAX_LENGTH) {
    throw new RangeError(`bootstrap owner name must be 1-${NAME_MAX_LENGTH} characters`);
  }
  if (
    input.password.length < AUTH_PASSWORD_MIN_LENGTH ||
    input.password.length > AUTH_PASSWORD_MAX_LENGTH
  ) {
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
