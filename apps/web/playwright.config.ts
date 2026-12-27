import process from "node:process";
import { defineConfig } from "@playwright/test";
import { E2E_HYBRID_MESSAGES, E2E_SPEC_SELECTION } from "./tests/e2e/helpers/conversation-profile";
import { E2E_ORIGIN, E2E_PORT, E2E_SHARD } from "./tests/e2e/helpers/e2e-instance";

export { E2E_ORIGIN };

/** Synthetic owner that `tests/e2e/prepare-state.mjs` bootstraps before each run. */
export const E2E_OWNER = {
  email: "owner@example.test",
  name: "E2E Owner",
  password: "e2e-only-owner-password-0001",
} as const;

/** Test-only secret (never a real or `.dev.vars` value). */
const E2E_BETTER_AUTH_SECRET = "e2e-only-synthetic-secret-0123456789abcdefghij";
/** Test-only, like the secret above. */
const E2E_GITHUB_WEBHOOK_MASTER_SECRET = "e2e-only-synthetic-webhook-master-0123456789";

const PREPARE_STATE = "node tests/e2e/prepare-state.mjs";
const PREVIEW = `pnpm exec vite preview --mode e2e --port ${E2E_PORT} --strictPort`;

export default defineConfig({
  testDir: "./tests/e2e",
  ...E2E_SPEC_SELECTION,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // One local Worker and one D1 state per run.
  workers: 1,
  reporter: "list",
  use: {
    baseURL: E2E_ORIGIN,
    // System Chrome (`/usr/bin/google-chrome`); no Playwright browser download.
    channel: "chrome",
    trace: "retain-on-failure",
  },
  webServer: {
    // `run-shards.mjs` builds once for all shards. Their previews serve side by
    // side, which Vite's one-preview-per-project lock would refuse.
    command:
      E2E_SHARD === 0
        ? `pnpm exec vite build && ${PREPARE_STATE} && ${PREVIEW}`
        : `${PREPARE_STATE} && ${PREVIEW} --bypass-lock`,
    url: `${E2E_ORIGIN}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      // Bindings come from this process env only (prepare-state.mjs removes
      // any `.dev.vars` the build copied into dist/).
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      BETTER_AUTH_SECRET: E2E_BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: E2E_ORIGIN,
      GITHUB_WEBHOOK_MASTER_SECRET: E2E_GITHUB_WEBHOOK_MASTER_SECRET,
      HYBRID_MESSAGES: E2E_HYBRID_MESSAGES,
      DOTTEAM_E2E_OWNER_EMAIL: E2E_OWNER.email,
      DOTTEAM_E2E_OWNER_NAME: E2E_OWNER.name,
      DOTTEAM_E2E_OWNER_PASSWORD: E2E_OWNER.password,
    },
  },
});
