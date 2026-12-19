import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Integration setup file (vitest.config.ts): applies apps/web/drizzle to the
// local test D1. Idempotent: applied names are recorded in `d1_migrations`.
await applyD1Migrations(env.DB, env.TEST_D1_MIGRATIONS);
