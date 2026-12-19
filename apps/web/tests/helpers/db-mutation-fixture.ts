import { env } from "cloudflare:workers";
import type { MemberStatus } from "../../src/db/schema";
import { UTC_ISO_FORMAT_SQL_TEXT } from "../../src/db/utc-timestamp";

// Synthetic fixture and four-table snapshot for the guarded-mutation tests
// (TASK-006, moved to `team` by TASK-033). Pair with resetDomainTables() from
// db-domain-reset.ts.

/** Inserts a synthetic user without any membership row. */
export async function seedUser(id: string): Promise<void> {
  await env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
    .bind(id, `Synthetic ${id}`, `${id}@dotteam.test`)
    .run();
}

/** Inserts a synthetic user and its `member` row; the guard's actor is the user id. */
export async function seedActor(id: string, status: MemberStatus = "active"): Promise<void> {
  await seedUser(id);
  await env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, 'director', ?)")
    .bind(`member-${id}`, id, status)
    .run();
}

export async function setActorMemberStatus(id: string, status: MemberStatus): Promise<void> {
  await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?").bind(status, id).run();
}

export async function seedTeam(id: string, name: string, version = 1): Promise<void> {
  await env.DB.prepare("INSERT INTO team (id, name, name_normalized, version) VALUES (?, ?, ?, ?)")
    .bind(id, name, name.toLowerCase(), version)
    .run();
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
