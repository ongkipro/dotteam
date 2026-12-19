import { env } from "cloudflare:workers";

// The Workers Vitest plugin shares one local D1 across tests in a file, so
// tests that count rows start from empty mutation-ledger, domain and identity
// tables. Children before parents because D1 enforces foreign keys.
const DOMAIN_TABLES_CHILD_FIRST = [
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "project_team",
  "team_membership",
  "project",
  "team",
  "member",
  "session",
  "account",
  "user",
] as const;

export async function resetDomainTables(): Promise<void> {
  await env.DB.batch(
    DOMAIN_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
