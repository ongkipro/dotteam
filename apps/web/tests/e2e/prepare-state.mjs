// Fresh local state for one Playwright run (TASK-032). The Playwright
// `webServer` runs it after `vite build` and before `vite preview --mode e2e`:
//
//   1. deletes the run's state directory (`.wrangler/e2e-state`, or the shard's
//      own: helpers/e2e-instance.ts, also the `persistState` path of the `e2e`
//      mode in vite.config.ts), so every run starts from an empty local D1/R2;
//   2. deletes any `dist/<worker>/.dev.vars` the build emitted, so the preview
//      Worker takes BETTER_AUTH_SECRET and BETTER_AUTH_URL only from the process
//      env set by playwright.config.ts (never from apps/web/.dev.vars);
//   3. applies the `drizzle/` migrations with `wrangler d1 migrations apply`;
//   4. bootstraps one synthetic `example.test` owner;
//   5. seeds the synthetic workspace (TASK-041) and its daily-execution data
//      (TASK-066: tasks, blockers, evidence, comments, updates, a check-in and
//      unread inbox items, dated from today in WIB) and its Batch 03
//      coordination data (TASK-085: lifecycles, baselines, milestones, health,
//      KPIs, dependencies, handovers, assigned comments) and its Batch 04
//      client journeys (TASK-107) through
//      `src/lib/dev-seed/seed-synthetic-cli.mjs` as that owner and the
//      personas, with the synthetic persona password from
//      `helpers/seed-credentials.ts` passed in `DOTTEAM_SEED_PASSWORD`
//      (`helpers/seed-personas.ts` gives the personas to the suites). The CLI
//      runs in Node, so the seeded evidence is URL evidence only; a suite that
//      needs a file uploads it through the running Worker.
//
// Local only: no Cloudflare login, no remote bindings. The owner credentials
// are synthetic test values passed in by playwright.config.ts.
import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { hashPassword } from "better-auth/crypto";
import { getPlatformProxy } from "wrangler";
import { bootstrapOwner } from "../../src/lib/auth/bootstrap-owner.ts";
import { E2E_STATE_PATH } from "./helpers/e2e-instance.ts";
import { E2E_SEED_PASSWORD } from "./helpers/seed-credentials.ts";

const webRoot = fileURLToPath(new URL("../../", import.meta.url));
const stateDir = join(webRoot, E2E_STATE_PATH);
const distDir = join(webRoot, "dist");
const wranglerConfig = join(webRoot, "wrangler.jsonc");
const wranglerBin = join(webRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const seedCli = join(webRoot, "src", "lib", "dev-seed", "seed-synthetic-cli.mjs");

const ownerEmail = process.env.DOTTEAM_E2E_OWNER_EMAIL;
const ownerName = process.env.DOTTEAM_E2E_OWNER_NAME;
const ownerPassword = process.env.DOTTEAM_E2E_OWNER_PASSWORD;
if (!ownerEmail?.endsWith("@example.test") || !ownerName || !ownerPassword) {
  console.error(
    "prepare-state: set DOTTEAM_E2E_OWNER_EMAIL (@example.test), DOTTEAM_E2E_OWNER_NAME and DOTTEAM_E2E_OWNER_PASSWORD",
  );
  process.exit(2);
}

rmSync(stateDir, { recursive: true, force: true });

if (existsSync(distDir)) {
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      rmSync(join(distDir, entry.name, ".dev.vars"), { force: true });
    }
  }
}

const migrate = spawnSync(
  process.execPath,
  [wranglerBin, "d1", "migrations", "apply", "DB", "--local", "--persist-to", stateDir],
  { cwd: webRoot, stdio: ["ignore", "inherit", "inherit"] },
);
if (migrate.status !== 0) {
  console.error("prepare-state: wrangler d1 migrations apply failed");
  process.exit(migrate.status ?? 1);
}

const proxy = await getPlatformProxy({
  configPath: wranglerConfig,
  // Same layout as `persistState: { path: E2E_STATE_PATH }` (`<path>/v3`).
  persist: { path: join(stateDir, "v3") },
  remoteBindings: false,
  // A non-empty list replaces the default `.dev.vars` lookup; the file does not
  // exist, so no local secret file is read.
  envFiles: [join(stateDir, ".env.absent")],
});

let ownerReady = false;
try {
  const result = await bootstrapOwner(
    proxy.env.DB,
    { email: ownerEmail, name: ownerName, password: ownerPassword },
    { hashPassword },
  );
  if (!result.ok) {
    console.error("prepare-state: owner bootstrap refused on a fresh state");
    process.exitCode = 1;
  } else {
    ownerReady = true;
    console.log(`prepare-state: fresh e2e state with owner ${ownerEmail}`);
  }
} finally {
  await proxy.dispose();
}

if (ownerReady) {
  const seed = spawnSync(process.execPath, [seedCli, "--persist-to", stateDir], {
    cwd: webRoot,
    env: { ...process.env, DOTTEAM_SEED_PASSWORD: E2E_SEED_PASSWORD },
    // Its one stdout line holds the client share URLs (TASK-107): never pass it on to a run log.
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (seed.status !== 0) {
    console.error("prepare-state: synthetic workspace seed failed");
    process.exitCode = seed.status ?? 1;
  } else {
    console.log("prepare-state: synthetic workspace seeded");
  }
}
