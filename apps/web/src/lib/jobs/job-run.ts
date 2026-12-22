import type { JobName, JobRun } from "@dotteam/shared/contracts/jobs";
import type { Instant } from "@dotteam/shared";
import { UTC_ISO_NOW_SQL_TEXT } from "../../db/utc-timestamp";

// TASK-080 job run ledger (`B03-L1-04`): every scheduled or `owner`-triggered
// run of a bounded job writes one `job_run` row, `running` at start and
// `succeeded` or `failed` at the end, with the rows it handled.

/** What a job reads and writes during one run. */
export interface JobContext {
  readonly d1: D1Database;
  readonly bucket: R2Bucket;
  /**
   * The Cron tick's `scheduledTime`, or the request time of a manual run.
   * Only `handover_escalation` evaluates at it (its working-hour clock); the
   * outbox dispatch and both cleanup jobs take cutoffs and stamps from the D1
   * clock (`strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ...)`).
   */
  readonly now: Instant;
}

/** Rows a run handled, and rows it left for the next run after an error. */
export interface JobOutcome {
  readonly processedCount: number;
  readonly failedCount: number;
}

export type JobRunner = (context: JobContext) => Promise<JobOutcome>;

/** Who started a run: a Cron tick, or the active `owner` `userId`. */
export type JobTrigger = { trigger: "scheduled" } | { trigger: "manual"; userId: string };

/**
 * Fixed `job_run.error_message` texts: a run never stores an exception
 * message (it can carry SQL or binding detail); the Worker log has it.
 */
export const JOB_ABORTED_MESSAGE = "The job stopped on an unexpected error; see the Worker log.";
export function jobItemsFailedMessage(failedCount: number): string {
  return `${failedCount} item(s) failed; see the Worker log.`;
}

const JOB_RUN_COLUMNS = `"id", "job_name" AS "jobName", "trigger", "status", "processed_count" AS "processedCount",
  "error_message" AS "errorMessage", "started_at" AS "startedAt", "finished_at" AS "finishedAt"`;

/**
 * Opens a `running` row. A manual run is only recorded while `userId` is
 * the active `owner` in the same statement; `null` means nothing was written.
 */
async function openJobRun(d1: D1Database, jobName: JobName, trigger: JobTrigger): Promise<string | null> {
  const runId = crypto.randomUUID();
  const result =
    trigger.trigger === "scheduled"
      ? await d1
          .prepare(`INSERT INTO "job_run" ("id", "job_name", "trigger") VALUES (?, ?, 'scheduled')`)
          .bind(runId, jobName)
          .run()
      : await d1
          .prepare(
            `INSERT INTO "job_run" ("id", "job_name", "trigger", "triggered_by_user_id")
             SELECT ?, ?, 'manual', "user_id" FROM "member"
             WHERE "user_id" = ? AND "status" = 'active' AND "role" = 'owner'`,
          )
          .bind(runId, jobName, trigger.userId)
          .run();
  return result.meta.changes === 1 ? runId : null;
}

async function closeJobRun(
  d1: D1Database,
  runId: string,
  outcome: JobOutcome,
  errorMessage: string | null,
): Promise<JobRun> {
  const row = await d1
    .prepare(
      `UPDATE "job_run"
       SET "status" = ?, "processed_count" = ?, "error_message" = ?,
           "finished_at" = max("started_at", ${UTC_ISO_NOW_SQL_TEXT})
       WHERE "id" = ? AND "status" = 'running'
       RETURNING ${JOB_RUN_COLUMNS}`,
    )
    .bind(errorMessage === null ? "succeeded" : "failed", outcome.processedCount, errorMessage, runId)
    .first<JobRun>();
  if (row === null) {
    throw new Error("job_run row missing at close");
  }
  return row;
}

/**
 * Runs one job inside its `job_run` record. An error thrown by the job is
 * logged and stored as the fixed `JOB_ABORTED_MESSAGE`; it never escapes, so
 * one failing job does not stop the next one of the same tick. Returns
 * `null` when a manual trigger is no longer the active `owner`.
 */
export async function runRecordedJob(
  context: JobContext,
  jobName: JobName,
  runner: JobRunner,
  trigger: JobTrigger,
): Promise<JobRun | null> {
  const runId = await openJobRun(context.d1, jobName, trigger);
  if (runId === null) {
    return null;
  }
  let outcome: JobOutcome;
  try {
    outcome = await runner(context);
  } catch (error) {
    console.error(`job ${jobName} aborted`, error instanceof Error ? error.message : "unknown error");
    return closeJobRun(context.d1, runId, { processedCount: 0, failedCount: 0 }, JOB_ABORTED_MESSAGE);
  }
  return closeJobRun(
    context.d1,
    runId,
    outcome,
    outcome.failedCount > 0 ? jobItemsFailedMessage(outcome.failedCount) : null,
  );
}

/** The latest run of each job (by `started_at`, then insertion order). */
export async function readLatestJobRuns(d1: D1Database, jobNames: readonly JobName[]): Promise<Map<JobName, JobRun>> {
  const statements = jobNames.map((jobName) =>
    d1
      .prepare(
        `SELECT ${JOB_RUN_COLUMNS} FROM "job_run" WHERE "job_name" = ?
         ORDER BY "started_at" DESC, "rowid" DESC LIMIT 1`,
      )
      .bind(jobName),
  );
  const results = await d1.batch<JobRun>(statements);
  const latest = new Map<JobName, JobRun>();
  results.forEach((result, index) => {
    const [row] = result.results;
    const jobName = jobNames[index];
    if (row !== undefined && jobName !== undefined) {
      latest.set(jobName, row);
    }
  });
  return latest;
}
