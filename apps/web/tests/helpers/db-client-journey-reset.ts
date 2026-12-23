import { env } from "cloudflare:workers";

// TASK-096 client-journey tables (0007), children before parents because D1
// enforces foreign keys: approvals and withdrawals point at assets and
// publications, links pin publications, assets point at publications and
// `file_revision`. `client_journey.current_publication_id` is deferred, so the
// journey may go before its publications inside one batch. Call before
// `resetCoordinationTables()`, `resetExecutionTables()` and
// `resetDomainTables()`, which delete the files, projects and users these rows
// reference.
export const CLIENT_JOURNEY_TABLES_CHILD_FIRST = [
  "client_external_approval",
  "client_asset_withdrawal",
  "client_publication_withdrawal",
  "share_link",
  "client_publication_asset",
  "client_journey",
  "client_publication",
] as const;

export async function resetClientJourneyTables(): Promise<void> {
  await env.DB.batch(
    CLIENT_JOURNEY_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}
