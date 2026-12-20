// Synthetic test-only password of the TASK-041 seed personas in the e2e state
// (never a real or `.dev.vars` value). No imports: `prepare-state.mjs` loads
// this file directly through Node type stripping and passes the value to the
// seed CLI in `DOTTEAM_SEED_PASSWORD`; `seed-personas.ts` signs the personas
// in with it.
export const E2E_SEED_PASSWORD = "e2e-only-seed-persona-password-0001";
