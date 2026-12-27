import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
// @ts-expect-error TS5097: Vite's native config loader needs the `.ts` extension.
import { cliHost } from "./tests/helpers/cli-host.ts";

export default defineConfig(async () => {
  // Single migration source (apps/web/drizzle), applied to the local test D1 by
  // tests/helpers/db-apply-migrations.ts before each integration test file.
  const d1Migrations = await readD1Migrations(
    fileURLToPath(new URL("./drizzle", import.meta.url)),
  );

  return {
    test: {
      projects: [
        {
          test: {
            name: "unit",
            environment: "node",
            include: ["tests/unit/**/*.test.ts"],
          },
        },
        {
          plugins: [
            cloudflareTest({
              wrangler: {
                configPath: "./wrangler.jsonc",
              },
              miniflare: {
                // Test-only second D1 for the 0003 -> 0004 upgrade test
                // (tests/integration/d1-schema-upgrade.test.ts); `DB` keeps
                // the fully migrated schema.
                d1Databases: { TEST_MIGRATION_DB: "test-migration-db" },
                // Runs the real `dotteam` binary and the official MCP client in
                // Node for cli-mcp-parity*.test.ts; idle for every other file.
                serviceBindings: { CLI_HOST: cliHost },
                bindings: {
                  APP_ENV: "test",
                  // Every Messages feature on; the off path calls the Worker with an empty value.
                  HYBRID_MESSAGES: "rooms,saves,taskLinking,messageSearch",
                  // Synthetic test-only auth bindings; never read .dev.vars.
                  BETTER_AUTH_SECRET: "test-only-synthetic-secret-0123456789abcdefghij",
                  BETTER_AUTH_URL: "https://dotteam.test",
                  GITHUB_WEBHOOK_MASTER_SECRET: "test-only-synthetic-webhook-master-0123456789",
                  TEST_D1_MIGRATIONS: d1Migrations,
                },
              },
            }),
          ],
          test: {
            name: "integration",
            include: ["tests/integration/**/*.test.ts"],
            setupFiles: ["./tests/helpers/db-apply-migrations.ts"],
          },
        },
      ],
    },
  };
});
