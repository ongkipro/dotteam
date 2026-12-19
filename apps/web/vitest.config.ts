import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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
                bindings: {
                  APP_ENV: "test",
                  // Synthetic test-only auth bindings; never read .dev.vars.
                  BETTER_AUTH_SECRET: "test-only-synthetic-secret-0123456789abcdefghij",
                  BETTER_AUTH_URL: "https://dotteam.test",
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
