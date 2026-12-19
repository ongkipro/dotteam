declare namespace Cloudflare {
  interface Env {
    /** Test-only binding from vitest.config.ts: parsed apps/web/drizzle migrations. */
    TEST_D1_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}
