import {
  JOB_NAMES,
  jobNameSchema,
  runJobRequestSchema,
  type JobListResponse,
  type JobRunResponse,
} from "@dotteam/shared/contracts/jobs";
import { epochMsToInstant } from "@dotteam/shared";
import { Hono, type Context } from "hono";
import { createDb } from "../src/db/client";
import { runJob } from "../src/lib/jobs/job-registry";
import { readLatestJobRuns } from "../src/lib/jobs/job-run";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Scheduled-job routes (`api.jobs`, TASK-080, `B03-L1-04`): the `owner` reads
// each job's latest run and runs one job now; every other caller gets 403
// before any other check, whatever the job name.
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route. An unmatched path falls
// through to the TASK-035 `/api/*` 404 envelope.

export const jobsApi = new Hono<WorkerEnv>();

export const JOBS_PATH = "/jobs" as const;
export const JOB_RUN_PATH = "/jobs/:jobName/run" as const;

/** The caller is the active `owner` now (re-read from D1 on every request). */
async function isActiveOwner(c: Context<WorkerEnv>): Promise<boolean> {
  const scope = await loadActorScope(createDb(c.env.DB), c.get("principal").user.id);
  return scope?.role === "owner";
}

/** `GET /api/v1/jobs`: every job with its latest run (`owner` only). */
export async function handleListJobs(c: Context<WorkerEnv>): Promise<Response> {
  if (!(await isActiveOwner(c))) {
    return apiError(c, "FORBIDDEN");
  }
  const latest = await readLatestJobRuns(c.env.DB, JOB_NAMES);
  const body: JobListResponse = {
    ok: true,
    items: JOB_NAMES.map((jobName) => ({ jobName, lastRun: latest.get(jobName) ?? null })),
  };
  return c.json(body, 200);
}

/** Empty body or `{}`; anything else is 422. */
function isEmptyRunBody(bodyText: string): boolean {
  if (bodyText.trim().length === 0) {
    return true;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return false;
  }
  return runJobRequestSchema.safeParse(parsed).success;
}

/**
 * `POST /api/v1/jobs/:jobName/run` (`owner` only): runs one bounded job now
 * and answers with its finished `job_run`. Every job is idempotent, so a
 * repeated call needs no `Idempotency-Key`; the run row is only written while
 * the caller is still the active `owner` in that statement.
 */
export async function handleRunJob(c: Context<WorkerEnv>): Promise<Response> {
  if (!(await isActiveOwner(c))) {
    return apiError(c, "FORBIDDEN");
  }
  const jobName = jobNameSchema.safeParse(c.req.param("jobName"));
  if (!jobName.success) {
    return apiError(c, "NOT_FOUND");
  }
  if (!isEmptyRunBody(await c.req.text())) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: { body: ["Send no body or an empty JSON object."] } });
  }
  const userId = c.get("principal").user.id;
  const run = await runJob(
    { d1: c.env.DB, bucket: c.env.FILES, now: epochMsToInstant(Date.now()) },
    jobName.data,
    { trigger: "manual", userId },
  );
  if (run === null) {
    return apiError(c, "FORBIDDEN");
  }
  const body: JobRunResponse = { ok: true, run };
  return c.json(body, 200);
}

jobsApi.get(JOBS_PATH, handleListJobs);
jobsApi.post(JOB_RUN_PATH, handleRunJob);
