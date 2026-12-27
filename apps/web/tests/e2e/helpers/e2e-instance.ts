import process from "node:process";

// Port, origin and local D1/R2 state directory of one Playwright run
// (REPAIR-E2E-SHARDS). All three follow from `DOTTEAM_E2E_SHARD`, so two runs
// that serve at the same time never share a state. This is their only source:
// playwright.config.ts, vite.config.ts (`e2e` mode), prepare-state.mjs, the
// helpers that open the local D1, run-shards.mjs and
// scripts/benchmark-client-journey.mjs import it. Plain Node loads this file
// too, so it imports built-in modules only.

/** Most shards `run-shards.mjs` starts side by side, on ports 4181 to 4188. */
export const MAX_SHARDS = 8;

/** Shard number (1 to 8) that `run-shards.mjs` sets; 0 is a plain `playwright test`. */
export const E2E_SHARD = Number(process.env.DOTTEAM_E2E_SHARD ?? 0);
if (!Number.isInteger(E2E_SHARD) || E2E_SHARD < 0 || E2E_SHARD > MAX_SHARDS) {
  throw new Error(`DOTTEAM_E2E_SHARD must be a shard number from 1 to ${MAX_SHARDS}`);
}

export const E2E_PORT = E2E_SHARD === 0 ? 4173 : 4180 + E2E_SHARD;

/** Origin of `vite preview`; BETTER_AUTH_URL must equal it (DEC-029). */
export const E2E_ORIGIN = `http://localhost:${E2E_PORT}`;

/** Local D1/R2 state, relative to `apps/web`; `prepare-state.mjs` deletes and recreates it. */
export const E2E_STATE_PATH = E2E_SHARD === 0 ? ".wrangler/e2e-state" : `.wrangler/e2e-state-${E2E_SHARD}`;
