import {
  JOB_NAMES,
  JOB_RUN_STATUSES,
  JOB_RUN_TRIGGERS,
  jobListResponseSchema,
  jobRunResponseSchema,
} from "@dotteam/shared/contracts/jobs";
import { epochMsToInstant } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  JOB_NAMES as SCHEMA_JOB_NAMES,
  JOB_RUN_STATUSES as SCHEMA_JOB_RUN_STATUSES,
  JOB_RUN_TRIGGERS as SCHEMA_JOB_RUN_TRIGGERS,
} from "../../src/db/schema";
import { runJob as runJobDirectly } from "../../src/lib/jobs/job-registry";
import { expectApiError } from "../helpers/api-envelope";
import { bootstrapSignedInOwner, createSignedInMember, type TestMember } from "../helpers/files-fixtures";
import { insertJobsTeam, jobsApi, readJobsOutboxState, readJobsRuns, resetJobsState } from "../helpers/jobs-fixture";

// TASK-080 `api.jobs`: `GET /api/v1/jobs` and `POST /api/v1/jobs/:jobName/run`
// are `owner`-only (403 for every other member, before any other check); a
// manual run writes a `manual` `job_run` naming the owner. The last case runs
// the dispatcher over outbox events written by a real guarded project create.

const TEAM = "jobs-api-team";

let owner: TestMember;
let director: TestMember;
let staff: TestMember;

beforeAll(async () => {
  await resetJobsState();
  owner = await bootstrapSignedInOwner();
  director = await createSignedInMember("director", "jobs-director@example.test");
  staff = await createSignedInMember("staff", "jobs-staff@example.test");
  await insertJobsTeam(TEAM, [director.userId, staff.userId]);
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM job_run").run();
  await env.DB.prepare("UPDATE member SET status = 'active' WHERE user_id = ?").bind(director.userId).run();
});

function runJob(member: TestMember, jobName: string, body = "{}"): Promise<Response> {
  return jobsApi(member.cookie, `/api/v1/jobs/${jobName}/run`, { method: "POST", body });
}

describe("jobs contract", () => {
  it("matches the job_run schema enums", () => {
    expect(JOB_NAMES).toEqual(SCHEMA_JOB_NAMES);
    expect(JOB_RUN_TRIGGERS).toEqual(SCHEMA_JOB_RUN_TRIGGERS);
    expect(JOB_RUN_STATUSES).toEqual(SCHEMA_JOB_RUN_STATUSES);
  });
});

describe("owner-only jobs API", () => {
  it.each([
    ["director", () => director],
    ["staff", () => staff],
  ])("refuses a %s with 403 on every jobs route", async (_label, member) => {
    await expectApiError(await jobsApi(member().cookie, "/api/v1/jobs"), 403, "FORBIDDEN");
    await expectApiError(await runJob(member(), "outbox_dispatch"), 403, "FORBIDDEN");
    await expectApiError(await runJob(member(), "no_such_job"), 403, "FORBIDDEN");
    await expectApiError(await runJob(member(), "outbox_dispatch", '{"x":1}'), 403, "FORBIDDEN");
    expect(await readJobsRuns()).toEqual([]);
  });

  it("records and runs nothing when a manual trigger is not the active owner in the job_run statement", async () => {
    const context = { d1: env.DB, bucket: env.FILES, now: epochMsToInstant(Date.now()) };
    for (const userId of [director.userId, staff.userId]) {
      expect(await runJobDirectly(context, "ephemeral_retention_cleanup", { trigger: "manual", userId })).toBeNull();
    }
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(owner.userId).run();
    try {
      expect(
        await runJobDirectly(context, "ephemeral_retention_cleanup", { trigger: "manual", userId: owner.userId }),
      ).toBeNull();
    } finally {
      await env.DB.prepare("UPDATE member SET status = 'active' WHERE user_id = ?").bind(owner.userId).run();
    }
    expect(await readJobsRuns()).toEqual([]);
  });

  it("lists every job with no run yet", async () => {
    const response = await jobsApi(owner.cookie, "/api/v1/jobs");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const body = jobListResponseSchema.parse(await response.json());
    expect(body.items).toEqual(JOB_NAMES.map((jobName) => ({ jobName, lastRun: null })));
  });

  it.each(JOB_NAMES)("runs %s manually and lists it as the latest run", async (jobName) => {
    const response = await runJob(owner, jobName);
    expect(response.status).toBe(200);
    const { run } = jobRunResponseSchema.parse(await response.json());
    expect(run).toEqual(
      expect.objectContaining({ jobName, trigger: "manual", status: "succeeded", processedCount: 0, errorMessage: null }),
    );
    expect(await readJobsRuns(jobName)).toEqual([
      expect.objectContaining({ trigger: "manual", triggeredByUserId: owner.userId }),
    ]);
    const list = jobListResponseSchema.parse(await (await jobsApi(owner.cookie, "/api/v1/jobs")).json());
    expect(list.items.find((item) => item.jobName === jobName)?.lastRun).toEqual(run);
  });

  it("answers an unknown job with 404 and a non-empty body with 422", async () => {
    await expectApiError(await runJob(owner, "no_such_job"), 404, "NOT_FOUND");
    const bodyError = { fieldErrors: { body: ["Send no body or an empty JSON object."] } };
    await expectApiError(await runJob(owner, "outbox_dispatch", '{"x":1}'), 422, "VALIDATION_FAILED", bodyError);
    await expectApiError(await runJob(owner, "outbox_dispatch", "not json"), 422, "VALIDATION_FAILED", bodyError);
    expect((await runJob(owner, "outbox_dispatch", "")).status).toBe(200);
  });

  it("re-checks a guarded project create's actor: dispatched while active, skipped once suspended", async () => {
    const create = (name: string, key: string) =>
      jobsApi(director.cookie, "/api/v1/projects", {
        method: "POST",
        body: JSON.stringify({ name, teamIds: [TEAM], ownerUserId: director.userId }),
        headers: { "Idempotency-Key": key },
      });
    expect((await create("Jobs API project one", "jobs-api-create-1")).status).toBe(201);
    const first = await env.DB.prepare("SELECT id FROM outbox_event WHERE status = 'pending'").first<{ id: string }>();
    expect((await runJob(owner, "outbox_dispatch")).status).toBe(200);
    expect((await readJobsOutboxState(first?.id ?? "")).receipts).toEqual([
      { consumerName: "in_app", outcome: "dispatched" },
    ]);

    expect((await create("Jobs API project two", "jobs-api-create-2")).status).toBe(201);
    const second = await env.DB.prepare("SELECT id FROM outbox_event WHERE status = 'pending'").first<{ id: string }>();
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(director.userId).run();
    const response = await runJob(owner, "outbox_dispatch");
    const { run } = jobRunResponseSchema.parse(await response.json());
    expect(run.processedCount).toBe(1);
    expect(await readJobsOutboxState(second?.id ?? "")).toEqual(
      expect.objectContaining({ status: "dispatched", receipts: [{ consumerName: "in_app", outcome: "skipped_unauthorized" }] }),
    );
  });
});
