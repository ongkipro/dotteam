import {
  baselineCommandResponseSchema,
  milestoneCommandResponseSchema,
} from "@dotteam/shared/contracts/milestones";
import {
  healthOverrideResponseSchema,
  projectHealthResponseSchema,
} from "@dotteam/shared/contracts/projects";
import { epochMsToInstant, instantToEpochMs } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareHealthOverride } from "../../src/lib/health/health-override";
import { buildProjectHealthView } from "../../src/lib/health/project-health";
import { expectApiError } from "../helpers/api-envelope";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  countLedgerRows,
  planApi,
  readHealthOverrides,
  resetPlanRows,
  seedPlanBlocker,
  seedPlanProject,
  seedPlanTask,
  seedPlanUpdate,
  setupPlanApiFixture,
  utcHoursAgo,
  wibDateOffset,
  type PlanApiFixture,
} from "../helpers/milestone-fixture";

// TASK-081 deterministic WIB project health and audited 7-day override
// (AC-05, AC-15, DEC-022, `B03-L2-07`): reaches on_track, at_risk, off_track,
// Unknown (empty draft) and closed (completed/canceled); leader override keeps
// computed base health beside attribution, sets 7-day expiry + actor_role in
// SQL, expires cleanly, refuses closed projects (422), Staff (403), hidden (404),
// and rejects demoted leader / closed race in guarded SQL.

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupPlanApiFixture();
});

beforeEach(async () => {
  await resetPlanRows();
});

describe("Deterministic WIB project health states (on_track, at_risk, off_track, Unknown, closed)", () => {
  it("reports Unknown for an empty draft, closed for completed/canceled, and on_track/at_risk/off_track from live inputs", async () => {
    await seedPlanProject({
      id: "h-draft",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "draft",
    });
    await seedPlanProject({
      id: "h-closed",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "completed",
    });
    await seedPlanProject({
      id: "h-on-track",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(24),
    });
    await seedPlanProject({
      id: "h-at-risk",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(24),
    });
    await seedPlanProject({
      id: "h-off-track-blocker",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(24),
    });
    await seedPlanProject({
      id: "h-off-track-overdue",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(24),
    });

    // Recent update keeps update cadence healthy on active test projects.
    await seedPlanUpdate({ id: "u-ok", projectId: "h-on-track", postedAt: utcHoursAgo(12) });
    await seedPlanUpdate({ id: "u-risk", projectId: "h-at-risk", postedAt: utcHoursAgo(12) });
    await seedPlanUpdate({ id: "u-off-b", projectId: "h-off-track-blocker", postedAt: utcHoursAgo(12) });
    await seedPlanUpdate({ id: "u-off-m", projectId: "h-off-track-overdue", postedAt: utcHoursAgo(12) });

    // Required blocker aged 60h (>48h) -> at_risk.
    await seedPlanTask({ id: "t-risk", projectId: "h-at-risk", status: "in_progress" });
    await seedPlanBlocker({
      id: "b-risk",
      projectId: "h-at-risk",
      taskId: "t-risk",
      required: true,
      critical: false,
      createdAt: utcHoursAgo(60),
    });

    // Critical blocker aged 130h (>120h) -> off_track.
    await seedPlanTask({ id: "t-off", projectId: "h-off-track-blocker", status: "in_progress" });
    await seedPlanBlocker({
      id: "b-off",
      projectId: "h-off-track-blocker",
      taskId: "t-off",
      required: true,
      critical: true,
      createdAt: utcHoursAgo(130),
    });

    // Active milestone with yesterday's WIB target_date -> off_track.
    const overdueV1 = baselineCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/h-off-track-overdue/baselines", {
          method: "POST",
          idempotencyKey: "overdue-v1",
          body: {
            expectedVersion: 1,
            addMilestones: [{ name: "Overdue Gate", weight: 100, targetDate: wibDateOffset(-1) }],
          },
        })
      ).json(),
    );
    expect(overdueV1.baseline.version).toBe(1);

    const readHealth = async (projectId: string) => {
      const res = await planApi(fixture.staffDelivery, `/api/v1/projects/${projectId}/health`);
      expect(res.status).toBe(200);
      return projectHealthResponseSchema.parse(await res.json());
    };

    const draft = await readHealth("h-draft");
    expect(draft.health.basis).toBe("unknown");
    expect(draft.health.effective).toBe("unknown");
    expect(draft.health.label).toBe("Unknown");
    expect(draft.allowedActions.override).toBe(false);

    const closed = await readHealth("h-closed");
    expect(closed.health.basis).toBe("closed");
    expect(closed.health.effective).toBeNull();
    expect(closed.health.label).toBeNull();
    expect(closed.health.computed).toBeNull();

    const onTrack = await readHealth("h-on-track");
    expect(onTrack.health.basis).toBe("live");
    expect(onTrack.health.effective).toBe("on_track");
    expect(onTrack.health.computed?.health).toBe("on_track");

    const atRisk = await readHealth("h-at-risk");
    expect(atRisk.health.effective).toBe("at_risk");
    expect(atRisk.health.computed?.health).toBe("at_risk");

    const offBlocker = await readHealth("h-off-track-blocker");
    expect(offBlocker.health.effective).toBe("off_track");

    const offOverdue = await readHealth("h-off-track-overdue");
    expect(offOverdue.health.effective).toBe("off_track");

    // Once the overdue milestone is verified, health recovers to on_track.
    const msId = overdueV1.baseline.milestones[0]!.id;
    milestoneCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, `/api/v1/projects/h-off-track-overdue/milestones/${msId}/verify`, {
          method: "POST",
          idempotencyKey: "verify-overdue",
          body: { expectedVersion: 1 },
        })
      ).json(),
    );
    const recovered = await readHealth("h-off-track-overdue");
    expect(recovered.health.effective).toBe("on_track");
  });
});

describe("Audited 7-day health override (B03-L2-07)", () => {
  const ACTIVE_ID = "h-override-active";
  const CLOSED_ID = "h-override-closed";

  beforeEach(async () => {
    await seedPlanProject({
      id: ACTIVE_ID,
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.eng],
      lifecycle: "active",
      createdAt: utcHoursAgo(12),
    });
    await seedPlanUpdate({ id: "u-ov", projectId: ACTIVE_ID, postedAt: utcHoursAgo(6) });
    await seedPlanProject({
      id: CLOSED_ID,
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "canceled",
    });
  });

  it("records a 7-day SQL-derived override preserving base health, expires cleanly, and enforces Staff 403 / closed 422 / hidden 404", async () => {
    // Staff 403, nothing written.
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${ACTIVE_ID}/health/override`, {
        method: "POST",
        idempotencyKey: "ov-staff",
        body: { expectedVersion: 1, health: "at_risk", reason: "Staff should be refused" },
      }),
      403,
      "FORBIDDEN",
    );
    expect(await readHealthOverrides(ACTIVE_ID)).toHaveLength(0);

    // Hidden project 404 on GET and POST.
    await expectApiError(await planApi(fixture.staffOps, `/api/v1/projects/${ACTIVE_ID}/health`), 404, "NOT_FOUND");
    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${ACTIVE_ID}/health/override`, {
        method: "POST",
        idempotencyKey: "ov-hidden",
        body: { expectedVersion: 1, health: "at_risk", reason: "Hidden project" },
      }),
      404,
      "NOT_FOUND",
    );

    // Closed project 422 PROJECT_CLOSED.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${CLOSED_ID}/health/override`, {
        method: "POST",
        idempotencyKey: "ov-closed",
        body: { expectedVersion: 1, health: "at_risk", reason: "Closed project" },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );

    // Blank reason -> 422.
    await expectApiError(
      await planApi(fixture.ctoEng, `/api/v1/projects/${ACTIVE_ID}/health/override`, {
        method: "POST",
        idempotencyKey: "ov-blank",
        body: { expectedVersion: 1, health: "at_risk", reason: "   " },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reason: [expect.any(String)] } },
    );

    // CTO records 7-day override on an on_track project -> effective becomes at_risk, computed stays on_track!
    const ovRes = await planApi(fixture.ctoEng, `/api/v1/projects/${ACTIVE_ID}/health/override`, {
      method: "POST",
      idempotencyKey: "ov-cto-1",
      body: { expectedVersion: 1, health: "at_risk", reason: "Vendor hardware shipment delayed" },
    });
    expect(ovRes.status).toBe(201);
    const created = healthOverrideResponseSchema.parse(await ovRes.json());
    expect(created.version).toBe(2);
    expect(created.health.effective).toBe("at_risk");
    expect(created.health.computed?.health).toBe("on_track");
    expect(created.health.label).toBe("At risk · Manual override by CTO (computed: On track)");
    expect(created.health.override?.actorRole).toBe("cto");
    expect(created.health.override?.reason).toBe("Vendor hardware shipment delayed");

    // Verify 7-day SQL expiry and actor_role directly in D1.
    const stored = await readHealthOverrides(ACTIVE_ID);
    expect(stored).toHaveLength(1);
    const diffMs = instantToEpochMs(stored[0]!.expires_at) - instantToEpochMs(stored[0]!.created_at);
    expect(diffMs).toBe(7 * 24 * 60 * 60 * 1000);
    expect(stored[0]!.actor_role).toBe("cto");

    // Idempotent replay succeeds.
    const replay = await planApi(fixture.ctoEng, `/api/v1/projects/${ACTIVE_ID}/health/override`, {
      method: "POST",
      idempotencyKey: "ov-cto-1",
      body: { expectedVersion: 1, health: "at_risk", reason: "Vendor hardware shipment delayed" },
    });
    expect(replay.status).toBe(201);
    expect(healthOverrideResponseSchema.parse(await replay.json()).mutationId).toBe(created.mutationId);

    // Expire the override (set created_at = -8d, expires_at = -1d respecting CHECK expires_at > created_at).
    const pastCreated = epochMsToInstant(Date.now() - 8 * 86_400_000);
    const pastExpired = epochMsToInstant(Date.now() - 86_400_000);
    await env.DB.prepare("UPDATE project_health_override SET created_at = ?, expires_at = ? WHERE id = ?")
      .bind(pastCreated, pastExpired, stored[0]!.id)
      .run();

    // After expiry, GET .../health reverts to live computed health while keeping history.
    const afterExpiry = projectHealthResponseSchema.parse(
      await (await planApi(fixture.directorDelivery, `/api/v1/projects/${ACTIVE_ID}/health`)).json(),
    );
    expect(afterExpiry.health.effective).toBe("on_track");
    expect(afterExpiry.health.override).toBeNull();
    expect(afterExpiry.history).toHaveLength(1);
    expect(afterExpiry.history[0]!.id).toBe(stored[0]!.id);
    expect(afterExpiry.allowedActions.override).toBe(true);
  });

  it("enforces leader role and open project in guarded SQL when changed between pre-check and commit", async () => {
    // Race 1: actor demoted to staff before commit -> SQL eligible_project_owner_of_row rejects 403.
    const prep1 = await prepareHealthOverride(env.DB, {
      actorId: fixture.ctoEng.userId,
      transport: "web",
      idempotencyKey: "ov-race-demote",
      projectId: ACTIVE_ID,
      bodyText: JSON.stringify({ expectedVersion: 1, health: "off_track", reason: "Race demote test" }),
    });
    expect(prep1.status).toBe("ready");
    if (prep1.status !== "ready") return;

    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(fixture.ctoEng.userId).run();
    const ledgerBefore1 = await countLedgerRows();
    try {
      expect(await prep1.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await readHealthOverrides(ACTIVE_ID)).toHaveLength(0);
      expect(await countLedgerRows()).toEqual(ledgerBefore1);
    } finally {
      await env.DB.prepare("UPDATE member SET role = 'cto' WHERE user_id = ?").bind(fixture.ctoEng.userId).run();
    }

    // Race 2: project closed before commit (keeping version = 1) -> SQL project_accepts_task_writes rejects 422.
    const prep2 = await prepareHealthOverride(env.DB, {
      actorId: fixture.directorDelivery.userId,
      transport: "web",
      idempotencyKey: "ov-race-close",
      projectId: ACTIVE_ID,
      bodyText: JSON.stringify({ expectedVersion: 1, health: "off_track", reason: "Race close test" }),
    });
    expect(prep2.status).toBe("ready");
    if (prep2.status !== "ready") return;

    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(ACTIVE_ID).run();
    expect(await prep2.commit()).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "PROJECT_CLOSED" });
    expect(await readHealthOverrides(ACTIVE_ID)).toHaveLength(0);
  });
});

describe("buildProjectHealthView override expiry (both branches)", () => {
  const nowMs = Date.parse("2026-12-22T05:00:00Z");
  const override = (expiresAt: string) => ({
    id: "ovr-direct",
    health: "off_track" as const,
    reason: "Client paused sign-off",
    actor: { id: PLAN_USERS.directorDelivery, name: "Delivery Director" },
    actorRole: "director" as const,
    recordedAt: "2026-12-15T04:00:00Z",
    expiresAt,
  });
  const inputs = (lifecycle: "draft" | "active", expiresAt: string) => ({
    lifecycle,
    milestones: [],
    tasks: [],
    openBlockers: [],
    updateCadenceDays: 7,
    lastUpdateAt: "2026-12-22T01:00:00Z",
    override: override(expiresAt),
  });

  it("ignores an expired override on an empty draft (Unknown) and on a live project", () => {
    const expired = "2026-12-22T04:59:59Z";
    expect(buildProjectHealthView(inputs("draft", expired), nowMs)).toMatchObject({
      basis: "unknown",
      effective: "unknown",
      override: null,
    });
    expect(buildProjectHealthView(inputs("active", expired), nowMs)).toMatchObject({
      basis: "live",
      effective: "on_track",
      override: null,
    });
    // Expiry is exclusive: an override expiring exactly now is no longer active.
    expect(buildProjectHealthView(inputs("draft", "2026-12-22T05:00:00Z"), nowMs).override).toBeNull();
  });

  it("applies an unexpired override on an empty draft with the Unknown base kept", () => {
    const view = buildProjectHealthView(inputs("draft", "2026-12-29T04:00:00Z"), nowMs);
    expect(view).toMatchObject({
      basis: "unknown",
      effective: "off_track",
      computed: { health: "unknown" },
      override: { id: "ovr-direct" },
    });
    expect(view.label).toContain("Manual override by Director");
  });
});
