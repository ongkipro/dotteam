import { JOB_NAMES, type JobName, type JobRun } from "@dotteam/shared/contracts/jobs";
import { runEphemeralRetentionCleanup } from "./ephemeral-retention-cleanup";
import { runHandoverEscalation } from "./handover-escalation";
import { runRecordedJob, type JobContext, type JobRunner, type JobTrigger } from "./job-run";
import { runOrphanUploadCleanup } from "./orphan-upload-cleanup";
import { runOutboxDispatch } from "./outbox-dispatch";

// TASK-080 (`B03-L1-04`): the four bounded jobs. A Cron tick runs every job
// in `JOB_NAMES` order; the `owner` API runs one by name. Both go through
// `runRecordedJob`, so each run writes its own `job_run` row.

const JOB_RUNNERS: Readonly<Record<JobName, JobRunner>> = {
  outbox_dispatch: runOutboxDispatch,
  handover_escalation: runHandoverEscalation,
  orphan_upload_cleanup: runOrphanUploadCleanup,
  ephemeral_retention_cleanup: runEphemeralRetentionCleanup,
};

/** Runs one job; `null` when a manual trigger is no longer the active `owner`. */
export function runJob(context: JobContext, jobName: JobName, trigger: JobTrigger): Promise<JobRun | null> {
  return runRecordedJob(context, jobName, JOB_RUNNERS[jobName], trigger);
}

/** One Cron tick: every job in order, each recorded even when another failed. */
export async function runScheduledJobs(context: JobContext): Promise<JobRun[]> {
  const runs: JobRun[] = [];
  for (const jobName of JOB_NAMES) {
    const run = await runJob(context, jobName, { trigger: "scheduled" });
    if (run !== null) {
      runs.push(run);
    }
  }
  return runs;
}
