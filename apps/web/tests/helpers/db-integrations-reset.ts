import { env } from "cloudflare:workers";

// TASK-122 integration tables (0008), children before parents because D1
// enforces foreign keys: receipts point at mappings, provenance at
// `task_evidence` and `task`, mappings at `project`, tokens at `user`. Call
// before `resetExecutionTables()` and `resetDomainTables()`, which delete the
// rows these tables reference.
export const INTEGRATION_TABLES_CHILD_FIRST = [
  "task_evidence_provenance",
  "integration_receipt",
  "github_repo_mapping",
  "personal_access_token",
] as const;

export async function resetIntegrationTables(): Promise<void> {
  await env.DB.batch(
    INTEGRATION_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
