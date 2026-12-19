import { env } from "cloudflare:workers";

// The Workers Vitest plugin shares one local D1 across tests in a file, so
// tests that count rows start from empty spike tables. Children before parents
// because D1 enforces foreign keys.
const SPIKE_TABLES_CHILD_FIRST = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "spike_task",
  "spike_actor",
] as const;

export async function resetSpikeTables(): Promise<void> {
  await env.DB.batch(
    SPIKE_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
