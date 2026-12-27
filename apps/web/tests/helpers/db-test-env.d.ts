declare namespace Cloudflare {
  interface Env {
    /** Test-only binding from vitest.config.ts: parsed apps/web/drizzle migrations. */
    TEST_D1_MIGRATIONS: import("cloudflare:test").D1Migration[];
    /** Test-only second local D1 from vitest.config.ts for migration upgrade tests. */
    TEST_MIGRATION_DB: D1Database;
    /** Test-only Node side of the CLI and MCP parity tests (cli-host.ts), from vitest.config.ts. */
    CLI_HOST: Fetcher;
  }
}
