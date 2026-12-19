import { env } from "cloudflare:workers";
import { UTC_ISO_FORMAT_SQL_TEXT } from "../../src/db/utc-timestamp";

// Synthetic fixture and four-table snapshot for the guarded-mutation tests
// (TASK-006). Pair with resetSpikeTables() from db-spike-reset.ts.

export type SpikeActorStatus = "active" | "suspended" | "removed";

export async function seedSpikeActor(id: string, status: SpikeActorStatus = "active"): Promise<void> {
  await env.DB.prepare("INSERT INTO spike_actor (id, display_name, status) VALUES (?, ?, ?)")
    .bind(id, `Synthetic ${id}`, status)
    .run();
}

export async function setSpikeActorStatus(id: string, status: SpikeActorStatus): Promise<void> {
  await env.DB.prepare("UPDATE spike_actor SET status = ? WHERE id = ?").bind(status, id).run();
}

export async function seedSpikeTask(id: string, title: string, version = 1): Promise<void> {
  await env.DB.prepare("INSERT INTO spike_task (id, title, version) VALUES (?, ?, ?)")
    .bind(id, title, version)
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
  task: { title: string; version: number; lastMutationId: string | null } | null;
  mutationReceipts: number;
  auditEvents: number;
  outboxEvents: number;
}

/** One consistent read of the target row and the three dependent-table row counts. */
export async function readGuardedMutationTables(taskId: string): Promise<GuardedMutationTables> {
  const [taskRows, receiptRows, auditRows, outboxRows] = await env.DB.batch([
    env.DB.prepare(
      "SELECT title, version, last_mutation_id AS lastMutationId FROM spike_task WHERE id = ?",
    ).bind(taskId),
    env.DB.prepare("SELECT COUNT(*) AS total FROM mutation_receipt"),
    env.DB.prepare("SELECT COUNT(*) AS total FROM audit_event"),
    env.DB.prepare("SELECT COUNT(*) AS total FROM outbox_event"),
  ]);
  const total = (rows: D1Result | undefined): number =>
    (rows?.results[0] as { total: number } | undefined)?.total ?? 0;
  const [task] = (taskRows?.results ?? []) as NonNullable<GuardedMutationTables["task"]>[];
  return {
    task: task ?? null,
    mutationReceipts: total(receiptRows),
    auditEvents: total(auditRows),
    outboxEvents: total(outboxRows),
  };
}
