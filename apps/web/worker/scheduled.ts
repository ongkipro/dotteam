// Worker Cron entry (`B03-L1-04`, DEC-030): `worker/index.ts` exports
// `scheduled()` and delegates here, so tests and the `owner`-only jobs API run
// the same code through `createScheduledController()` without a hosted Cron
// trigger (no `triggers.crons` in `wrangler.jsonc` during local development).
// Pre-mounted by TASK-078; TASK-080 adds the four bounded jobs to this file.

/**
 * Runs the scheduled maintenance jobs for one Cron tick. No job is registered
 * before TASK-080, so a tick does nothing yet.
 */
export const runScheduled: ExportedHandlerScheduledHandler<Env> = async () => {};
