import {
  baselineCommandResponseSchema,
  baselineListResponseSchema,
  milestoneCommandResponseSchema,
  milestoneListResponseSchema,
} from "@dotteam/shared/contracts/milestones";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareCreateBaseline } from "../../src/lib/milestones/baseline-commands";
import { expectApiError } from "../helpers/api-envelope";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  countLedgerRows,
  planApi,
  readBaselinesRaw,
  resetPlanRows,
  seedPlanProject,
  setupPlanApiFixture,
  wibDateOffset,
  type PlanApiFixture,
} from "../helpers/milestone-fixture";

// TASK-081 immutable baselines & deterministic weighted progress (AC-05,
// DEC-020, DEC-024, `B03-L2-04`): 20/30/50 (50%) -> v2 +25 (40%, v1
// immutable), exclusions, `requiresOwnerApproval` enforced in JS and guarded
// SQL (`project_owner_approval_satisfied`), Staff 403, hidden 404, replays,
// version conflicts and closed/retainer refusals.

const PROJECT_ID = "ms-proj-finite";
const STRATEGIC_PROJECT_ID = "ms-proj-strategic";
const RETAINER_PROJECT_ID = "ms-proj-retainer";
const CLOSED_PROJECT_ID = "ms-proj-closed";

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupPlanApiFixture();
});

beforeEach(async () => {
  await resetPlanRows();
  await seedPlanProject({
    id: PROJECT_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design],
    lifecycle: "active",
    reportingMode: "finite",
  });
  await seedPlanProject({
    id: STRATEGIC_PROJECT_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.eng],
    lifecycle: "active",
    reportingMode: "finite",
    requiresOwnerApproval: true,
  });
  await seedPlanProject({
    id: RETAINER_PROJECT_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery],
    lifecycle: "active",
    reportingMode: "retainer",
  });
  await seedPlanProject({
    id: CLOSED_PROJECT_ID,
    ownerUserId: PLAN_USERS.directorDelivery,
    teamIds: [PLAN_TEAMS.delivery],
    lifecycle: "completed",
    reportingMode: "finite",
  });
});

function initialThreeMilestones() {
  return [
    { name: "Discovery", criteria: "Brief approved", weight: 20, targetDate: wibDateOffset(10) },
    { name: "Build", criteria: "Core shipped", weight: 30, targetDate: wibDateOffset(20) },
    { name: "Launch", criteria: "Sign-off complete", weight: 50, targetDate: wibDateOffset(30) },
  ];
}

describe("Baselines and deterministic weighted progress (20/30/50 -> v2 +25)", () => {
  it("computes 50% on 20/30/50, then 40% after v2 +25 while v1 stays immutable, and supports v3 exclusion", async () => {
    // Before v1: progress is unknown (`no_baseline`), never 0%.
    const emptyRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/milestones`);
    expect(emptyRes.status).toBe(200);
    const emptyPlan = milestoneListResponseSchema.parse(await emptyRes.json());
    expect(emptyPlan.progress).toEqual({
      reportingMode: "finite",
      showProgressBar: true,
      baselineVersion: null,
      progress: { kind: "unknown", reason: "no_baseline" },
    });
    expect(emptyPlan.nextMilestone).toBeNull();
    expect(emptyPlan.allowedActions).toEqual({ createBaseline: true, managePeriodKpis: false });

    // Create v1 with weights 20, 30, 50.
    const v1Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "baseline-v1",
      body: { expectedVersion: 1, addMilestones: initialThreeMilestones() },
    });
    expect(v1Res.status).toBe(201);
    const v1 = baselineCommandResponseSchema.parse(await v1Res.json());
    expect(v1.version).toBe(2);
    expect(v1.baseline.version).toBe(1);
    expect(v1.baseline.reason).toBeNull();
    expect(v1.baseline.milestones.map((m) => m.weight)).toEqual([20, 30, 50]);
    expect(v1.baseline.progress).toEqual({
      kind: "known",
      percent: 0,
      weightedVerified: 0,
      totalWeight: 100,
    });

    const [m1, m2, m3] = v1.baseline.milestones;
    if (!m1 || !m2 || !m3) throw new Error("expected 3 milestones");

    // Verify M1 (20) and M2 (30) -> 50 / 100 = 50%.
    for (const [idx, m] of [m1, m2].entries()) {
      const verifyRes = await planApi(
        fixture.directorDelivery,
        `/api/v1/projects/${PROJECT_ID}/milestones/${m.id}/verify`,
        { method: "POST", idempotencyKey: `verify-${idx}`, body: { expectedVersion: 1 } },
      );
      expect(verifyRes.status).toBe(200);
      milestoneCommandResponseSchema.parse(await verifyRes.json());
    }

    const midRes = await planApi(fixture.staffDelivery, `/api/v1/projects/${PROJECT_ID}/milestones`);
    expect(midRes.status).toBe(200);
    const mid = milestoneListResponseSchema.parse(await midRes.json());
    expect(mid.progress).toEqual({
      reportingMode: "finite",
      showProgressBar: true,
      baselineVersion: 1,
      progress: { kind: "known", percent: 50, weightedVerified: 50, totalWeight: 100 },
    });
    expect(mid.nextMilestone).toEqual({ id: m3.id, name: "Launch", targetDate: m3.targetDate });
    expect(mid.allowedActions).toEqual({ createBaseline: false, managePeriodKpis: false });
    expect(mid.milestones.every((m) => !m.allowedActions.verify && !m.allowedActions.editTasks)).toBe(true);

    // Revise to v2 adding +25 -> 50 / 125 = 40%; v1 stays immutable.
    const v2Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "baseline-v2",
      body: {
        expectedVersion: 2,
        reason: "Added migration milestone after client review",
        addMilestones: [{ name: "Migration", criteria: "Data migrated", weight: 25, targetDate: wibDateOffset(40) }],
      },
    });
    expect(v2Res.status).toBe(201);
    const v2 = baselineCommandResponseSchema.parse(await v2Res.json());
    expect(v2.version).toBe(3);
    expect(v2.baseline.version).toBe(2);
    expect(v2.baseline.reason).toBe("Added migration milestone after client review");
    expect(v2.baseline.milestones).toHaveLength(4);
    expect(v2.baseline.progress).toEqual({
      kind: "known",
      percent: 40,
      weightedVerified: 50,
      totalWeight: 125,
    });

    const afterV2Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/milestones`);
    const afterV2 = milestoneListResponseSchema.parse(await afterV2Res.json());
    expect(afterV2.progress).toEqual({
      reportingMode: "finite",
      showProgressBar: true,
      baselineVersion: 2,
      progress: { kind: "known", percent: 40, weightedVerified: 50, totalWeight: 125 },
    });

    // GET .../baselines returns v2 then v1; v1 is untouched.
    const listRes = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`);
    expect(listRes.status).toBe(200);
    const listed = baselineListResponseSchema.parse(await listRes.json());
    expect(listed.baselines.map((b) => b.version)).toEqual([2, 1]);
    expect(listed.baselines[1]?.reason).toBeNull();
    expect(listed.baselines[1]?.milestones.map((m) => m.weight)).toEqual([20, 30, 50]);
    expect(listed.baselines[1]?.progress).toEqual({
      kind: "known",
      percent: 50,
      weightedVerified: 50,
      totalWeight: 100,
    });

    // Revise to v3 excluding M3 (active, 50) and M2 (verified, 30) -> both become `excluded`,
    // remaining weights = 20+25 = 45, verified = 20.
    const v3Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "baseline-v3",
      body: {
        expectedVersion: 3,
        reason: "Dropped Launch and Build phases from scope",
        excludeMilestoneIds: [m3.id, m2.id],
      },
    });
    expect(v3Res.status).toBe(201);
    const v3 = baselineCommandResponseSchema.parse(await v3Res.json());
    expect(v3.baseline.version).toBe(3);
    expect(v3.baseline.milestones.map((m) => m.id)).not.toContain(m3.id);
    expect(v3.baseline.milestones.map((m) => m.id)).not.toContain(m2.id);

    const raw = await readBaselinesRaw(PROJECT_ID);
    expect(raw.baselines.map((b) => b.baseline_version)).toEqual([1, 2, 3]);
    expect(raw.entries.filter((e) => e.project_baseline_id === v1.baseline.id).map((e) => e.weight)).toEqual([
      20, 30, 50,
    ]);
    const excludedRow = await env.DB.prepare("SELECT status, verified_at FROM milestone WHERE id = ?")
      .bind(m2.id)
      .first<{ status: string; verified_at: string | null }>();
    expect(excludedRow).toEqual({ status: "excluded", verified_at: null });
  });
});

describe("GET …/milestones order", () => {
  it("lists current-baseline milestones by target date, then id, whatever the insert order", async () => {
    const late = wibDateOffset(30);
    const early = wibDateOffset(10);
    const v1Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "baseline-order-v1",
      body: {
        expectedVersion: 1,
        addMilestones: [
          { name: "Late", weight: 10, targetDate: late },
          { name: "Same day A", weight: 10, targetDate: early },
          { name: "Same day B", weight: 10, targetDate: early },
          { name: "Middle", weight: 10, targetDate: wibDateOffset(20) },
        ],
      },
    });
    expect(v1Res.status).toBe(201);
    const v1 = baselineCommandResponseSchema.parse(await v1Res.json());
    const expected = [...v1.baseline.milestones]
      .sort((a, b) => (a.targetDate === b.targetDate ? (a.id < b.id ? -1 : 1) : a.targetDate < b.targetDate ? -1 : 1))
      .map((m) => m.id);

    const plan = milestoneListResponseSchema.parse(
      await (await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/milestones`)).json(),
    );
    expect(plan.milestones.map((m) => m.id)).toEqual(expected);
    expect(plan.milestones.map((m) => m.targetDate)).toEqual([early, early, wibDateOffset(20), late]);
    // The baseline view uses the same order.
    expect(v1.baseline.milestones.map((m) => m.id)).toEqual(expected);
  });
});

describe("requiresOwnerApproval strategic baseline gate (JS + guarded SQL)", () => {
  it("allows Director to create v1 (and replay it), refuses Director/CTO on v2 with 403, allows owner on v2", async () => {
    const v1Body = { expectedVersion: 1, addMilestones: initialThreeMilestones() };
    const v1Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "strat-v1",
      body: v1Body,
    });
    expect(v1Res.status).toBe(201);
    const v1 = baselineCommandResponseSchema.parse(await v1Res.json());

    // Director's idempotent replay of their own committed v1 still replays 201!
    const v1Replay = await planApi(fixture.directorDelivery, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "strat-v1",
      body: v1Body,
    });
    expect(v1Replay.status).toBe(201);
    expect(baselineCommandResponseSchema.parse(await v1Replay.json()).baseline.id).toBe(v1.baseline.id);

    // allowedActions reflects requiresOwnerApproval for Director/CTO vs owner.
    const dirList = baselineListResponseSchema.parse(
      await (await planApi(fixture.directorDelivery, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`)).json(),
    );
    expect(dirList.requiresOwnerApproval).toBe(true);
    expect(dirList.allowedActions.createBaseline).toBe(false);
    const ownerList = baselineListResponseSchema.parse(
      await (await planApi(fixture.owner, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`)).json(),
    );
    expect(ownerList.allowedActions.createBaseline).toBe(true);

    // Director and CTO get 403 on v2 revision; nothing written.
    const ledgerBefore = await countLedgerRows();
    const v2Body = {
      expectedVersion: 2,
      reason: "Unauthorized scope revision",
      addMilestones: [{ name: "Extra", criteria: "None", weight: 10, targetDate: wibDateOffset(35) }],
    };
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "strat-v2-dir",
        body: v2Body,
      }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await planApi(fixture.ctoEng, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "strat-v2-cto",
        body: v2Body,
      }),
      403,
      "FORBIDDEN",
    );
    expect(await countLedgerRows()).toEqual(ledgerBefore);

    // Owner succeeds on v2 revision.
    const ownerV2 = await planApi(fixture.owner, `/api/v1/projects/${STRATEGIC_PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "strat-v2-owner",
      body: v2Body,
    });
    expect(ownerV2.status).toBe(201);
    expect(baselineCommandResponseSchema.parse(await ownerV2.json()).baseline.version).toBe(2);
  });

  it("enforces requiresOwnerApproval in guarded SQL when toggled between pre-check and commit", async () => {
    // Seed v1 on non-strategic project.
    const v1Res = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "race-v1",
      body: { expectedVersion: 1, addMilestones: initialThreeMilestones() },
    });
    expect(v1Res.status).toBe(201);

    // Pre-check passes while requires_owner_approval = 0.
    const prepared = await prepareCreateBaseline(env.DB, {
      actorId: fixture.directorDelivery.userId,
      transport: "web",
      idempotencyKey: "race-v2-sql",
      projectId: PROJECT_ID,
      bodyText: JSON.stringify({
        expectedVersion: 2,
        reason: "Race test revision",
        addMilestones: [{ name: "Raced", criteria: "", weight: 10, targetDate: wibDateOffset(45) }],
      }),
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;

    // Flip requires_owner_approval = 1 in D1 before commit (keeping version = 2).
    await env.DB.prepare("UPDATE project SET requires_owner_approval = 1 WHERE id = ?").bind(PROJECT_ID).run();
    const ledgerBefore = await countLedgerRows();

    const outcome = await prepared.commit();
    expect(outcome).toEqual({ ok: false, code: "FORBIDDEN" });
    expect((await readBaselinesRaw(PROJECT_ID)).baselines).toHaveLength(1);
    expect(await countLedgerRows()).toEqual(ledgerBefore);
  });
});

describe("Baseline authority, visibility, validation and concurrency", () => {
  it("refuses Staff with 403 and hidden projects with 404 identical to absent ids", async () => {
    const body = { expectedVersion: 1, addMilestones: initialThreeMilestones() };
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "staff-b1",
        body,
      }),
      403,
      "FORBIDDEN",
    );

    const hiddenGet = await planApi(fixture.staffOps, `/api/v1/projects/${PROJECT_ID}/baselines`);
    const absentGet = await planApi(fixture.staffOps, `/api/v1/projects/project-absent/baselines`);
    const hBody = await expectApiError(hiddenGet, 404, "NOT_FOUND");
    const aBody = await expectApiError(absentGet, 404, "NOT_FOUND");
    expect({ ...hBody, requestId: "" }).toEqual({ ...aBody, requestId: "" });

    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${PROJECT_ID}/milestones`),
      404,
      "NOT_FOUND",
    );
    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "hidden-b1",
        body,
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("refuses retainer projects, closed projects, invalid v1/v2 payloads, stale versions and replay conflicts", async () => {
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${RETAINER_PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "retainer-b1",
        body: { expectedVersion: 1, addMilestones: initialThreeMilestones() },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "REPORTING_MODE_MISMATCH" },
    );

    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${CLOSED_PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "closed-b1",
        body: { expectedVersion: 1, addMilestones: initialThreeMilestones() },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );

    // v1 with reason or empty milestones -> 422.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "v1-bad-reason",
        body: { expectedVersion: 1, reason: "Not allowed on v1", addMilestones: initialThreeMilestones() },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reason: [expect.any(String)] } },
    );
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "v1-empty",
        body: { expectedVersion: 1, addMilestones: [] },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { addMilestones: [expect.any(String)] } },
    );

    // Valid v1, then replay + payload conflict + stale version + v2 missing reason.
    const v1Body = { expectedVersion: 1, addMilestones: initialThreeMilestones() };
    const first = baselineCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
          method: "POST",
          idempotencyKey: "v1-idem",
          body: v1Body,
        })
      ).json(),
    );
    const replay = await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
      method: "POST",
      idempotencyKey: "v1-idem",
      body: v1Body,
    });
    expect(replay.status).toBe(201);
    expect(baselineCommandResponseSchema.parse(await replay.json()).baseline.id).toBe(first.baseline.id);

    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "v1-idem",
        body: { expectedVersion: 1, addMilestones: [{ name: "Different", weight: 10, targetDate: wibDateOffset(5) }] },
      }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );

    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "v1-stale",
        body: v1Body,
      }),
      409,
      "VERSION_CONFLICT",
    );

    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${PROJECT_ID}/baselines`, {
        method: "POST",
        idempotencyKey: "v2-no-reason",
        body: {
          expectedVersion: 2,
          addMilestones: [{ name: "Missing reason", weight: 10, targetDate: wibDateOffset(45) }],
        },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reason: [expect.any(String)] } },
    );
  });
});
