import { env } from "cloudflare:workers";
import type { MemberRole, MemberStatus } from "../../src/db/schema";
import { UTC_ISO_FORMAT_SQL_TEXT } from "../../src/db/utc-timestamp";

// Synthetic fixture and four-table snapshot for the guarded-mutation tests
// (TASK-006, moved to `team` by TASK-033, extended for create, child
// statements and composites by TASK-036, root conditions by the TASK-036
// reopen for TASK-039). Pair with resetDomainTables() from
// db-domain-reset.ts.

/** Inserts a synthetic user without any membership row. */
export async function seedUser(id: string): Promise<void> {
  await env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
    .bind(id, `Synthetic ${id}`, `${id}@dotteam.test`)
    .run();
}

/** Inserts a synthetic user and its `member` row; the guard's actor is the user id. */
export async function seedActor(
  id: string,
  status: MemberStatus = "active",
  role: MemberRole = "director",
): Promise<void> {
  await seedUser(id);
  await env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, ?)")
    .bind(`member-${id}`, id, role, status)
    .run();
}

export async function setActorMemberStatus(id: string, status: MemberStatus): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, id).run();
}

export async function setActorMemberRole(id: string, role: MemberRole): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = ? WHERE user_id = ?").bind(role, id).run();
}

export async function seedTeam(id: string, name: string, version = 1): Promise<void> {
  await env.DB.prepare("INSERT INTO team (id, name, name_normalized, version) VALUES (?, ?, ?, ?)")
    .bind(id, name, name.toLowerCase(), version)
    .run();
}

export async function seedProject(id: string, ownerUserId: string, version = 1): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, version) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, `Synthetic ${id}`, `synthetic ${id}`, ownerUserId, ownerUserId, version)
    .run();
}

export async function seedTeamMembership(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)")
    .bind(teamId, userId)
    .run();
}

export async function removeTeamMembership(teamId: string, userId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
    .bind(teamId, userId)
    .run();
}

/** Writes a receipt row directly, as an earlier (or legacy) committed mutation would have. */
export async function insertMutationReceipt(receipt: {
  actorId: string;
  idempotencyKey: string;
  resourceType: string;
  resourceId: string;
  resultJson: string;
  createdAtModifier?: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO mutation_receipt
       (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json, created_at)
     VALUES (?, ?, ?, 'synthetic.operation', 'synthetic-digest', ?, ?, ?, 2, ?, strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?))`,
  )
    .bind(
      crypto.randomUUID(),
      receipt.actorId,
      receipt.idempotencyKey,
      crypto.randomUUID(),
      receipt.resourceType,
      receipt.resourceId,
      receipt.resultJson,
      receipt.createdAtModifier ?? "+0 seconds",
    )
    .run();
}

export interface MutationLedgerCounts {
  mutationReceipts: number;
  auditEvents: number;
  outboxEvents: number;
}

/** Row counts of the three dependent ledger tables. */
export async function readMutationLedgerCounts(): Promise<MutationLedgerCounts> {
  const { mutationReceipts, auditEvents, outboxEvents } = await readGuardedMutationTables("");
  return { mutationReceipts, auditEvents, outboxEvents };
}

/** Sorted `user_id`s of one team's `team_membership` rows. */
export async function readTeamMemberIds(teamId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    "SELECT user_id FROM team_membership WHERE team_id = ? ORDER BY user_id",
  )
    .bind(teamId)
    .all<{ user_id: string }>();
  return rows.results.map((row) => row.user_id);
}

/** Moves every receipt's `created_at` to now shifted by a SQLite modifier such as `'-25 hours'`. */
export async function backdateMutationReceipts(modifier: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE mutation_receipt SET created_at = strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?)`,
  )
    .bind(modifier)
    .run();
}

export interface GuardedMutationTables {
  team: { name: string; version: number; lastMutationId: string | null } | null;
  mutationReceipts: number;
  auditEvents: number;
  outboxEvents: number;
}

/** One consistent read of the target row and the three dependent-table row counts. */
export async function readGuardedMutationTables(teamId: string): Promise<GuardedMutationTables> {
  const [teamRows, receiptRows, auditRows, outboxRows] = await env.DB.batch([
    env.DB.prepare(
      "SELECT name, version, last_mutation_id AS lastMutationId FROM team WHERE id = ?",
    ).bind(teamId),
    env.DB.prepare("SELECT COUNT(*) AS total FROM mutation_receipt"),
    env.DB.prepare("SELECT COUNT(*) AS total FROM audit_event"),
    env.DB.prepare("SELECT COUNT(*) AS total FROM outbox_event"),
  ]);
  const total = (rows: D1Result | undefined): number =>
    (rows?.results[0] as { total: number } | undefined)?.total ?? 0;
  const [team] = (teamRows?.results ?? []) as NonNullable<GuardedMutationTables["team"]>[];
  return {
    team: team ?? null,
    mutationReceipts: total(receiptRows),
    auditEvents: total(auditRows),
    outboxEvents: total(outboxRows),
  };
}
