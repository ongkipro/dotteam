// Shared scheduled-job contract (`api.jobs`, TASK-080, `B03-L1-04`): the four
// bounded maintenance jobs of `worker/scheduled.ts`, one `job_run` row as the
// API returns it, and the `owner`-only `GET /api/v1/jobs` and
// `POST /api/v1/jobs/:jobName/run` responses (AC-INT-02, DEC-030).
import { z } from "zod";

/** Job names in run order; `job_run.job_name` holds exactly these (0006). */
export const JOB_NAMES = [
  "outbox_dispatch",
  "handover_escalation",
  "orphan_upload_cleanup",
  "ephemeral_retention_cleanup",
] as const;
export type JobName = (typeof JOB_NAMES)[number];
export const jobNameSchema = z.enum(JOB_NAMES);

/** `scheduled` for a Cron tick, `manual` for an `owner` run through the API. */
export const JOB_RUN_TRIGGERS = ["scheduled", "manual"] as const;
export type JobRunTrigger = (typeof JOB_RUN_TRIGGERS)[number];
export const JOB_RUN_STATUSES = ["running", "succeeded", "failed"] as const;
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];

/** Rows one job run handles at most (`B03-L1-04`). */
export const JOB_BATCH_LIMIT = 50;
/** An outbox event is retried until this many attempts, then marked `failed`. */
export const OUTBOX_MAX_ATTEMPTS = 5;

const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** One `job_run` row; `errorMessage` is fixed text, never an exception message. */
export const jobRunSchema = z.strictObject({
  id: z.string().min(1),
  jobName: jobNameSchema,
  trigger: z.enum(JOB_RUN_TRIGGERS),
  status: z.enum(JOB_RUN_STATUSES),
  processedCount: z.number().int().min(0),
  errorMessage: z.string().min(1).nullable(),
  startedAt: utcInstantSchema,
  finishedAt: utcInstantSchema.nullable(),
});
export type JobRun = z.infer<typeof jobRunSchema>;

/** One job and its latest run (`null` before the first run). */
export const jobStatusSchema = z.strictObject({
  jobName: jobNameSchema,
  lastRun: jobRunSchema.nullable(),
});
export type JobStatus = z.infer<typeof jobStatusSchema>;

/** `GET /api/v1/jobs` (`owner` only): every job in `JOB_NAMES` order. */
export const jobListResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(jobStatusSchema).length(JOB_NAMES.length),
});
export type JobListResponse = z.infer<typeof jobListResponseSchema>;

/** `POST /api/v1/jobs/:jobName/run` body: none, or an empty JSON object. */
export const runJobRequestSchema = z.strictObject({});

/** `POST /api/v1/jobs/:jobName/run` (`owner` only): the finished run. */
export const jobRunResponseSchema = z.strictObject({
  ok: z.literal(true),
  run: jobRunSchema,
});
export type JobRunResponse = z.infer<typeof jobRunResponseSchema>;
