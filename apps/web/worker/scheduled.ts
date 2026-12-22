import { epochMsToInstant } from "@dotteam/shared";
import { runScheduledJobs } from "../src/lib/jobs/job-registry";

// Worker Cron entry (`B03-L1-04`, DEC-030): `worker/index.ts` exports
// `scheduled()` and delegates here, so tests and the `owner`-only jobs API run
// the same code through `createScheduledController()` without a hosted Cron
// trigger (no `triggers.crons` in `wrangler.jsonc` during local development).

/**
 * Runs the four bounded jobs of TASK-080 for one Cron tick, each writing its
 * own `job_run` row. Only `handover_escalation` evaluates at the tick's
 * `scheduledTime`; the outbox dispatch and both cleanup jobs use the D1
 * clock. Awaited, so the tick ends once every job has finished.
 */
export const runScheduled: ExportedHandlerScheduledHandler<Env> = async (controller, env) => {
  await runScheduledJobs({ d1: env.DB, bucket: env.FILES, now: epochMsToInstant(controller.scheduledTime) });
};
