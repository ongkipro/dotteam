import { defineConfig } from "drizzle-kit";

// Generate-only config: migrations are applied to local D1 by Wrangler
// (`migrations_dir: "drizzle"` in wrangler.jsonc) and by the integration test
// setup. No remote driver or credentials are configured (DEC-030).
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
});
