import {
  baselineCommandResponseSchema,
  milestoneCommandResponseSchema,
  milestoneListResponseSchema,
  periodKpiCommandResponseSchema,
} from "@dotteam/shared/contracts/milestones";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareVerifyMilestone } from "../../src/lib/milestones/milestone-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  planApi,
  resetPlanRows,
  seedPlanBlocker,
  seedPlanProject,
  seedPlanTask,
  setupPlanApiFixture,
  wibDateOffset,
  type PlanApiFixture,
} from "../helpers/milestone-fixture";

// TASK-081 milestone verification, task links and retainer period KPIs
// (AC-05, DEC-024, `B03-L2-05`): leader-only verify refused 422 on incomplete
// required task or open required/critical blocker (also proved in guarded SQL
// `milestone_tasks_done`); task link bounds & single-milestone exclusivity;
// retainer period KPIs reporting `"Unknown"` for null actuals with no `0-100%` bar.

const FINITE_ID = "ms-vk-finite";
const OTHER_FINITE_ID = "ms-vk-other";
const RETAINER_ID = "ms-vk-retainer";

let fixture: PlanApiFixture;
let m1Id: string;
let m2Id: string;

beforeAll(async () => {
  fixture = await setupPlanApiFixture();
});

beforeEach(async () => {
  await resetPlanRows();
  await seedPlanProject({
    id: FINITE_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery],
    lifecycle: "active",
    reportingMode: "finite",
  });
  await seedPlanProject({
    id: OTHER_FINITE_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery],
    lifecycle: "active",
    reportingMode: "finite",
  });
  await seedPlanProject({
    id: RETAINER_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery],
    lifecycle: "active",
    reportingMode: "retainer",
  });
  const v1 = baselineCommandResponseSchema.parse(
    await (
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "setup-v1",
        body: {
          expectedVersion: 1,
          addMilestones: [
            { name: "Phase 1", criteria: "All required tasks done", weight: 40, targetDate: wibDateOffset(10) },
            { name: "Phase 2", criteria: "Final acceptance", weight: 60, targetDate: wibDateOffset(20) },
          ],
        },
      })
    ).json(),
  );
  m1Id = v1.baseline.milestones[0]!.id;
  m2Id = v1.baseline.milestones[1]!.id;
});

describe("Milestone task links and verification (B03-L2-05)", () => {
  it("links/unlinks tasks, blocks cross-project or duplicate-milestone links, and enforces Staff 403 / hidden 404", async () => {
    await seedPlanTask({ id: "t-done", projectId: FINITE_ID, status: "done" });
    await seedPlanTask({ id: "t-opt", projectId: FINITE_ID, status: "in_progress" });
    await seedPlanTask({ id: "t-other-proj", projectId: OTHER_FINITE_ID, status: "done" });

    // Staff cannot link tasks.
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
        method: "PUT",
        idempotencyKey: "staff-link",
        body: { expectedVersion: 1, add: [{ taskId: "t-done", required: true }] },
      }),
      403,
      "FORBIDDEN",
    );

    // Hidden project -> 404.
    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
        method: "PUT",
        idempotencyKey: "hidden-link",
        body: { expectedVersion: 1, add: [{ taskId: "t-done", required: true }] },
      }),
      404,
      "NOT_FOUND",
    );

    // Cross-project task -> 422.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
        method: "PUT",
        idempotencyKey: "other-proj-link",
        body: { expectedVersion: 1, add: [{ taskId: "t-other-proj", required: true }] },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { add: [expect.any(String)] } },
    );

    // Link t-done (required) and t-opt (optional) to M1.
    const linkedRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
      method: "PUT",
      idempotencyKey: "link-m1",
      body: {
        expectedVersion: 1,
        add: [
          { taskId: "t-done", required: true },
          { taskId: "t-opt", required: false },
        ],
      },
    });
    expect(linkedRes.status).toBe(200);
    const linked = milestoneCommandResponseSchema.parse(await linkedRes.json());
    expect(linked.version).toBe(2);
    expect(linked.milestone.tasks.map((t) => [t.taskId, t.required])).toEqual([
      ["t-done", true],
      ["t-opt", false],
    ]);

    // Task already in M1 cannot be linked to M2 -> 422.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m2Id}/tasks`, {
        method: "PUT",
        idempotencyKey: "dup-ms-link",
        body: { expectedVersion: 1, add: [{ taskId: "t-done", required: true }] },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { add: [expect.any(String)] } },
    );

    // Unlink t-opt from M1.
    const unlinkedRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
      method: "PUT",
      idempotencyKey: "unlink-m1",
      body: { expectedVersion: 2, remove: ["t-opt"] },
    });
    expect(unlinkedRes.status).toBe(200);
    expect(milestoneCommandResponseSchema.parse(await unlinkedRes.json()).milestone.tasks.map((t) => t.taskId)).toEqual([
      "t-done",
    ]);
  });

  it("refuses verify 422 on incomplete required task or open required blocker, passes when done/optional/canceled, and blocks Staff", async () => {
    await seedPlanTask({ id: "t-req", projectId: FINITE_ID, status: "in_progress" });
    await seedPlanTask({ id: "t-opt-open", projectId: FINITE_ID, status: "in_progress" });
    await seedPlanTask({ id: "t-canceled", projectId: FINITE_ID, status: "canceled" });

    const linkRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
      method: "PUT",
      idempotencyKey: "link-verify-1",
      body: {
        expectedVersion: 1,
        add: [
          { taskId: "t-req", required: true },
          { taskId: "t-opt-open", required: false },
          { taskId: "t-canceled", required: true },
        ],
      },
    });
    expect(linkRes.status).toBe(200);

    // Staff 403.
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
        method: "POST",
        idempotencyKey: "staff-verify",
        body: { expectedVersion: 2 },
      }),
      403,
      "FORBIDDEN",
    );

    // Required task still in_progress -> 422 MILESTONE_TASKS_INCOMPLETE.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
        method: "POST",
        idempotencyKey: "verify-incomplete",
        body: { expectedVersion: 2 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "MILESTONE_TASKS_INCOMPLETE" },
    );

    // Mark t-req done, but add an open required blocker -> still 422 MILESTONE_TASKS_INCOMPLETE.
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = 't-req'").run();
    await seedPlanBlocker({ id: "b-req", projectId: FINITE_ID, taskId: "t-req", required: true, status: "open" });

    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
        method: "POST",
        idempotencyKey: "verify-blocked",
        body: { expectedVersion: 2 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "MILESTONE_TASKS_INCOMPLETE" },
    );

    // Resolve the required blocker; an optional in_progress task and a canceled required task do not block verify.
    await env.DB.prepare(
      "UPDATE blocker SET status = 'resolved', resolved_at = '2026-12-22T00:00:00Z', resolved_by_user_id = ?, resolution_reason = 'Done' WHERE id = 'b-req'",
    )
      .bind(PLAN_USERS.directorDelivery)
      .run();

    const okRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
      method: "POST",
      idempotencyKey: "verify-ok",
      body: { expectedVersion: 2 },
    });
    expect(okRes.status).toBe(200);
    const verified = milestoneCommandResponseSchema.parse(await okRes.json());
    expect(verified.version).toBe(3);
    expect(verified.milestone.status).toBe("verified");
    expect(verified.milestone.verifiedBy?.id).toBe(PLAN_USERS.directorDelivery);
    expect(verified.milestone.allowedActions).toEqual({ verify: false, editTasks: false });

    // Idempotent replay succeeds.
    const replay = await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
      method: "POST",
      idempotencyKey: "verify-ok",
      body: { expectedVersion: 2 },
    });
    expect(replay.status).toBe(200);
    expect(milestoneCommandResponseSchema.parse(await replay.json()).mutationId).toBe(verified.mutationId);

    // Re-verifying at v3 is refused 422 MILESTONE_NOT_ACTIVE.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/verify`, {
        method: "POST",
        idempotencyKey: "verify-again",
        body: { expectedVersion: 3 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "MILESTONE_NOT_ACTIVE" },
    );
  });

  it("enforces milestone_tasks_done in guarded SQL when a required task regresses between pre-check and commit", async () => {
    await seedPlanTask({ id: "t-race", projectId: FINITE_ID, status: "done" });
    await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/milestones/${m1Id}/tasks`, {
      method: "PUT",
      idempotencyKey: "link-race",
      body: { expectedVersion: 1, add: [{ taskId: "t-race", required: true }] },
    });

    const prepared = await prepareVerifyMilestone(env.DB, {
      actorId: fixture.directorDelivery.userId,
      transport: "web",
      idempotencyKey: "verify-race-sql",
      projectId: FINITE_ID,
      milestoneId: m1Id,
      bodyText: JSON.stringify({ expectedVersion: 2 }),
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;

    await env.DB.prepare("UPDATE task SET status = 'in_progress' WHERE id = 't-race'").run();
    const outcome = await prepared.commit();
    expect(outcome).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "MILESTONE_TASKS_INCOMPLETE" });

    const row = await env.DB.prepare("SELECT status, version FROM milestone WHERE id = ?")
      .bind(m1Id)
      .first<{ status: string; version: number }>();
    expect(row).toEqual({ status: "active", version: 2 });
  });
});

describe("Retainer period KPIs (DEC-024: Unknown actuals, no 0-100% bar)", () => {
  it("creates and updates period KPIs, outputs Unknown for null actuals, never a % bar, and rejects finite projects", async () => {
    // Finite project refuses period KPI -> 422 REPORTING_MODE_MISMATCH.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${FINITE_ID}/period-kpis`, {
        method: "POST",
        idempotencyKey: "kpi-finite",
        body: { name: "Uptime", periodStart: "2026-12-01", periodEnd: "2026-12-31", target: 99.9 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "REPORTING_MODE_MISMATCH" },
    );

    // Staff 403.
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis`, {
        method: "POST",
        idempotencyKey: "kpi-staff",
        body: { name: "Uptime", periodStart: "2026-12-01", periodEnd: "2026-12-31", target: 99.9 },
      }),
      403,
      "FORBIDDEN",
    );

    // Create KPI with omitted/null actual -> `"Unknown"`, never `0`.
    const createRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis`, {
      method: "POST",
      idempotencyKey: "kpi-create-1",
      body: {
        name: "Monthly SLA",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        target: 99.5,
        actual: null,
        unit: "%",
        measurementSource: "Monitoring report",
      },
    });
    expect(createRes.status).toBe(201);
    const created = periodKpiCommandResponseSchema.parse(await createRes.json());
    expect(created.kpi.actual).toBe("Unknown");
    expect(created.kpi.version).toBe(1);

    // Retainer milestones read hides 0-100% bar and returns periodKpis with `"Unknown"`.
    const planRes = await planApi(fixture.staffDelivery, `/api/v1/projects/${RETAINER_ID}/milestones`);
    expect(planRes.status).toBe(200);
    const plan = milestoneListResponseSchema.parse(await planRes.json());
    expect(plan.progress).toEqual({
      reportingMode: "retainer",
      showProgressBar: false,
      periodKpis: [created.kpi],
    });
    expect(plan.milestones).toEqual([]);
    expect(plan.nextMilestone).toBeNull();
    expect(plan.allowedActions).toEqual({ createBaseline: false, managePeriodKpis: false });

    // PATCH updates actual to a number, then back to null -> "Unknown".
    const patch1 = periodKpiCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis/${created.kpi.id}`, {
          method: "PATCH",
          idempotencyKey: "kpi-patch-1",
          body: { expectedVersion: 1, actual: 99.8 },
        })
      ).json(),
    );
    expect(patch1.kpi.actual).toBe(99.8);
    expect(patch1.version).toBe(2);

    const patch2 = periodKpiCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis/${created.kpi.id}`, {
          method: "PATCH",
          idempotencyKey: "kpi-patch-2",
          body: { expectedVersion: 2, actual: null },
        })
      ).json(),
    );
    expect(patch2.kpi.actual).toBe("Unknown");
    expect(patch2.version).toBe(3);

    // Stale expectedVersion -> 409; reversed period -> 422; hidden project -> 404.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis/${created.kpi.id}`, {
        method: "PATCH",
        idempotencyKey: "kpi-stale",
        body: { expectedVersion: 1, actual: 95 },
      }),
      409,
      "VERSION_CONFLICT",
    );
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_ID}/period-kpis/${created.kpi.id}`, {
        method: "PATCH",
        idempotencyKey: "kpi-bad-dates",
        body: { expectedVersion: 3, periodStart: "2027-01-10", periodEnd: "2027-01-01" },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { periodEnd: [expect.any(String)] } },
    );
    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${RETAINER_ID}/period-kpis/${created.kpi.id}`, {
        method: "PATCH",
        idempotencyKey: "kpi-hidden",
        body: { expectedVersion: 3, actual: 99 },
      }),
      404,
      "NOT_FOUND",
    );
  });
});
