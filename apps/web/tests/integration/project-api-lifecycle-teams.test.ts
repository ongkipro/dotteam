import {
  baselineCommandResponseSchema,
  milestoneCommandResponseSchema,
} from "@dotteam/shared/contracts/milestones";
import {
  projectCommandResponseSchema,
  projectDetailResponseSchema,
  projectListResponseSchema,
  projectSummaryResponseSchema,
  projectTeamsCommandResponseSchema,
} from "@dotteam/shared/contracts/projects";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareProjectLifecycle } from "../../src/lib/projects/project-lifecycle";
import { prepareProjectTeams } from "../../src/lib/projects/project-teams";
import { expectApiError } from "../helpers/api-envelope";
import {
  PLAN_TEAMS,
  PLAN_USERS,
  countLedgerRows,
  planApi,
  readLifecycleEvents,
  readProjectTeamIds,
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

// TASK-081 project lifecycle (`B03-L2-03`), project team sharing (`B03-L2-02`)
// and directory/summary live health integration (AC-01, AC-05, AC-15, DEC-020,
// DEC-022):
// - Start/Resume refused 422 while `needs_owner = 1`; Start refused 422 on blank brief
// - Finite Complete derives `deliverables_accepted = 1` from verified milestones (and
//   composite SQL `milestone_in_statuses` rolls back if a milestone un-verifies before commit)
// - Retainer Complete requires `deliverablesAccepted: true` + reason; service NEVER writes
//   a `completed` lifecycle event with `deliverables_accepted = 0` (TASK-076 Low carry)
// - Teams: Delivery Director dropping Design is 403; dual Director toggles own teams only;
//   owner toggles any; stranding non-owner accountable owner is 422; SQL guards proved via races
// - Summary `healthCounts` agrees with `GET /api/v1/projects?health=...`

let fixture: PlanApiFixture;

beforeAll(async () => {
  fixture = await setupPlanApiFixture();
});

beforeEach(async () => {
  await resetPlanRows();
});

describe("Project lifecycle transitions (B03-L2-03 & TASK-076 Low deliverables_accepted carry)", () => {
  it("walks draft -> active -> on_hold -> active -> completed for finite projects and enforces gates", async () => {
    await seedPlanProject({
      id: "lc-finite",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "draft",
      brief: "   ",
      needsOwner: true,
    });

    // Staff cannot transition lifecycle.
    await expectApiError(
      await planApi(fixture.staffDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-staff",
        body: { action: "start", expectedVersion: 1 },
      }),
      403,
      "FORBIDDEN",
    );

    // Start refused while needs_owner = 1.
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-start-no-owner",
        body: { action: "start", expectedVersion: 1 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "OWNER_REQUIRED" },
    );

    // Clear needs_owner, still blank brief -> 422 BRIEF_REQUIRED.
    await env.DB.prepare("UPDATE project SET needs_owner = 0 WHERE id = 'lc-finite'").run();
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-start-no-brief",
        body: { action: "start", expectedVersion: 1 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "BRIEF_REQUIRED" },
    );

    // Set brief and Start -> active (v2).
    await env.DB.prepare("UPDATE project SET brief = 'Confirmed delivery brief' WHERE id = 'lc-finite'").run();
    const started = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
          method: "POST",
          idempotencyKey: "lc-start-ok",
          body: { action: "start", expectedVersion: 1 },
        })
      ).json(),
    );
    expect(started.version).toBe(2);
    expect(started.project.lifecycle).toBe("active");

    // Pause refuses missing reason or past WIB review date.
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-pause-past",
        body: { action: "pause", expectedVersion: 2, reason: "Waiting on vendor", nextReviewDate: wibDateOffset(-1) },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { nextReviewDate: [expect.any(String)] } },
    );

    const reviewDate = wibDateOffset(5);
    const paused = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
          method: "POST",
          idempotencyKey: "lc-pause-ok",
          body: { action: "pause", expectedVersion: 2, reason: "Client budget hold", nextReviewDate: reviewDate },
        })
      ).json(),
    );
    expect(paused.version).toBe(3);
    expect(paused.project.lifecycle).toBe("on_hold");
    expect(paused.project.onHoldReviewDate).toBe(reviewDate);

    // Resume refused while needs_owner = 1 (DEC-022 (5)).
    await env.DB.prepare("UPDATE project SET needs_owner = 1 WHERE id = 'lc-finite'").run();
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-resume-no-owner",
        body: { action: "resume", expectedVersion: 3 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "OWNER_REQUIRED" },
    );

    await env.DB.prepare("UPDATE project SET needs_owner = 0 WHERE id = 'lc-finite'").run();
    const resumed = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
          method: "POST",
          idempotencyKey: "lc-resume-ok",
          body: { action: "resume", expectedVersion: 3 },
        })
      ).json(),
    );
    expect(resumed.version).toBe(4);
    expect(resumed.project.lifecycle).toBe("active");
    expect(resumed.project.onHoldReviewDate).toBeNull();

    // Finite Complete refused without verified baseline milestones (even if caller passes deliverablesAccepted: true).
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-complete-no-baseline",
        body: { action: "complete", expectedVersion: 4, deliverablesAccepted: true },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "DELIVERABLES_NOT_VERIFIED" },
    );

    // Add v1 milestone (project v5), still unverified -> Complete refused 422.
    const v1 = baselineCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/baselines", {
          method: "POST",
          idempotencyKey: "lc-v1",
          body: { expectedVersion: 4, addMilestones: [{ name: "Ship", weight: 100, targetDate: wibDateOffset(10) }] },
        })
      ).json(),
    );
    const msId = v1.baseline.milestones[0]!.id;

    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-complete-unverified",
        body: { action: "complete", expectedVersion: 5 },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "DELIVERABLES_NOT_VERIFIED" },
    );

    // Verify milestone, refuse explicit deliverablesAccepted on finite, then Complete succeeds and writes deliverables_accepted = 1.
    milestoneCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, `/api/v1/projects/lc-finite/milestones/${msId}/verify`, {
          method: "POST",
          idempotencyKey: "lc-verify-ms",
          body: { expectedVersion: 1 },
        })
      ).json(),
    );

    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-complete-explicit-flag",
        body: { action: "complete", expectedVersion: 5, deliverablesAccepted: false },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { deliverablesAccepted: [expect.any(String)] } },
    );

    const completed = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
          method: "POST",
          idempotencyKey: "lc-complete-ok",
          body: { action: "complete", expectedVersion: 5 },
        })
      ).json(),
    );
    expect(completed.version).toBe(6);
    expect(completed.project.lifecycle).toBe("completed");
    expect(completed.project.allowedActions.lifecycle).toEqual([]);

    // Idempotent replay of composite finite completion succeeds.
    const replay = await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
      method: "POST",
      idempotencyKey: "lc-complete-ok",
      body: { action: "complete", expectedVersion: 5 },
    });
    expect(replay.status).toBe(200);
    expect(projectCommandResponseSchema.parse(await replay.json()).mutationId).toBe(completed.mutationId);

    // Closed project refuses further lifecycle transitions.
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-finite/lifecycle", {
        method: "POST",
        idempotencyKey: "lc-after-close",
        body: { action: "cancel", expectedVersion: 6, reason: "Too late" },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );

    // Verify D1 lifecycle events: only completion has deliverables_accepted = 1.
    const events = await readLifecycleEvents("lc-finite");
    expect(events.map((e) => [e.from_lifecycle, e.to_lifecycle, e.deliverables_accepted])).toEqual([
      ["draft", "active", 0],
      ["active", "on_hold", 0],
      ["on_hold", "active", 0],
      ["active", "completed", 1],
    ]);
  });

  it("enforces finite completion milestone verification atomically in guarded composite SQL", async () => {
    await seedPlanProject({
      id: "lc-race",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      reportingMode: "finite",
    });
    const v1 = baselineCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-race/baselines", {
          method: "POST",
          idempotencyKey: "race-b1",
          body: { expectedVersion: 1, addMilestones: [{ name: "Gate", weight: 100, targetDate: wibDateOffset(10) }] },
        })
      ).json(),
    );
    const msId = v1.baseline.milestones[0]!.id;
    await planApi(fixture.directorDelivery, `/api/v1/projects/lc-race/milestones/${msId}/verify`, {
      method: "POST",
      idempotencyKey: "race-v",
      body: { expectedVersion: 1 },
    });

    const prepared = await prepareProjectLifecycle(env.DB, {
      actorId: fixture.directorDelivery.userId,
      transport: "web",
      idempotencyKey: "race-complete",
      projectId: "lc-race",
      bodyText: JSON.stringify({ action: "complete", expectedVersion: 2 }),
    });
    expect(prepared.status).toBe("ready");
    if (prepared.status !== "ready") return;

    // Simulate a milestone regressing to active before commit (same version -> tests milestone_in_statuses SQL).
    await env.DB.prepare(
      "UPDATE milestone SET status = 'active', verified_at = NULL, verified_by_user_id = NULL WHERE id = ?",
    )
      .bind(msId)
      .run();
    const outcome = await prepared.commit();
    expect(outcome).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: "DELIVERABLES_NOT_VERIFIED" });

    const row = await env.DB.prepare("SELECT lifecycle, version FROM project WHERE id = 'lc-race'").first<{
      lifecycle: string;
      version: number;
    }>();
    expect(row).toEqual({ lifecycle: "active", version: 2 });
    expect(await readLifecycleEvents("lc-race")).toHaveLength(0);
  });

  it("requires explicit deliverablesAccepted: true + reason on retainer completion and never records completed with deliverables_accepted = 0 (TASK-076 Low carry)", async () => {
    await seedPlanProject({
      id: "lc-retainer",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      reportingMode: "retainer",
    });

    // Missing deliverablesAccepted, false deliverablesAccepted, or missing reason -> all 422; zero events written.
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-retainer/lifecycle", {
        method: "POST",
        idempotencyKey: "ret-comp-missing",
        body: { action: "complete", expectedVersion: 1, reason: "Term ended" },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { deliverablesAccepted: [expect.any(String)] } },
    );
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-retainer/lifecycle", {
        method: "POST",
        idempotencyKey: "ret-comp-false",
        body: { action: "complete", expectedVersion: 1, deliverablesAccepted: false, reason: "Term ended" },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { deliverablesAccepted: [expect.any(String)] } },
    );
    await expectApiError(
      await planApi(fixture.directorDelivery, "/api/v1/projects/lc-retainer/lifecycle", {
        method: "POST",
        idempotencyKey: "ret-comp-no-reason",
        body: { action: "complete", expectedVersion: 1, deliverablesAccepted: true },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reason: [expect.any(String)] } },
    );
    expect(await readLifecycleEvents("lc-retainer")).toHaveLength(0);

    // Succeeds only with deliverablesAccepted: true + reason, and persists deliverables_accepted = 1.
    const completed = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDelivery, "/api/v1/projects/lc-retainer/lifecycle", {
          method: "POST",
          idempotencyKey: "ret-comp-ok",
          body: {
            action: "complete",
            expectedVersion: 1,
            deliverablesAccepted: true,
            reason: "Annual retainer concluded and accepted by client",
          },
        })
      ).json(),
    );
    expect(completed.project.lifecycle).toBe("completed");
    const events = await readLifecycleEvents("lc-retainer");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      from_lifecycle: "active",
      to_lifecycle: "completed",
      deliverables_accepted: 1,
      reason: "Annual retainer concluded and accepted by client",
    });
  });
});

describe("Project team sharing (B03-L2-02: actor_in_teams delta + project_owner_in_teams)", () => {
  const SHARED_ID = "tm-shared";
  const CLOSED_ID = "tm-closed";

  beforeEach(async () => {
    await seedPlanProject({
      id: SHARED_ID,
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design],
      lifecycle: "active",
    });
    await seedPlanProject({
      id: CLOSED_ID,
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "canceled",
    });
  });

  it("refuses a Delivery Director dropping Design (403), lets dual Director toggle own teams, lets owner toggle any, refuses stranding owner or closed project (422)", async () => {
    // Delivery Director (only in Delivery) trying to drop Design -> 403.
    const ledgerBefore = await countLedgerRows();
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "drop-design-403",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
      }),
      403,
      "FORBIDDEN",
    );
    // Delivery Director trying to add Engineering (not theirs) -> 403.
    await expectApiError(
      await planApi(fixture.directorDelivery, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "add-eng-403",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design, PLAN_TEAMS.eng] },
      }),
      403,
      "FORBIDDEN",
    );
    // Staff 403; hidden 404.
    await expectApiError(
      await planApi(fixture.staffDelivery, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "staff-teams-403",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
      }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await planApi(fixture.staffOps, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "hidden-teams-404",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
      }),
      404,
      "NOT_FOUND",
    );
    expect(await countLedgerRows()).toEqual(ledgerBefore);
    expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery, PLAN_TEAMS.design]);

    // Dual Director (in Delivery + Design) cannot strand the accountable owner (directorDelivery, only in Delivery) by dropping Delivery -> 422.
    await expectApiError(
      await planApi(fixture.directorDual, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "strand-owner-422",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.design] },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { teamIds: [expect.any(String)] } },
    );

    // Dual Director CAN drop Design (belongs to Design) leaving Delivery -> 200 (v2).
    const dropped = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.directorDual, `/api/v1/projects/${SHARED_ID}/teams`, {
          method: "PUT",
          idempotencyKey: "dual-drop-design",
          body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
        })
      ).json(),
    );
    expect(dropped.version).toBe(2);
    expect(dropped.project.teams.map((t) => t.id)).toEqual([PLAN_TEAMS.delivery]);

    // Idempotent replay succeeds.
    const replay = await planApi(fixture.directorDual, `/api/v1/projects/${SHARED_ID}/teams`, {
      method: "PUT",
      idempotencyKey: "dual-drop-design",
      body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
    });
    expect(replay.status).toBe(200);
    expect(projectCommandResponseSchema.parse(await replay.json()).mutationId).toBe(dropped.mutationId);

    // Owner adds Engineering and Design -> 200 (v3).
    const ownerShared = projectCommandResponseSchema.parse(
      await (
        await planApi(fixture.owner, `/api/v1/projects/${SHARED_ID}/teams`, {
          method: "PUT",
          idempotencyKey: "owner-share",
          body: { expectedVersion: 2, teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design, PLAN_TEAMS.eng] },
        })
      ).json(),
    );
    expect(ownerShared.version).toBe(3);
    expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery, PLAN_TEAMS.design, PLAN_TEAMS.eng]);

    // Closed project -> 422 PROJECT_CLOSED; empty list -> 422 VALIDATION_FAILED.
    await expectApiError(
      await planApi(fixture.owner, `/api/v1/projects/${CLOSED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "closed-teams",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery, PLAN_TEAMS.design] },
      }),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );
    await expectApiError(
      await planApi(fixture.owner, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "empty-teams",
        body: { expectedVersion: 3, teamIds: [] },
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { teamIds: [expect.any(String)] } },
    );
  });

  it("answers 200 with project null when a Design-only Director unshares their own last team (B03-L2-02 self-unshare), then hides the project", async () => {
    const ledgerBefore = await countLedgerRows();
    const response = await planApi(fixture.directorDesign, `/api/v1/projects/${SHARED_ID}/teams`, {
      method: "PUT",
      idempotencyKey: "design-self-unshare",
      body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
    });
    expect(response.status).toBe(200);
    const body = projectTeamsCommandResponseSchema.parse(await response.json());
    expect(body).toEqual({ ok: true, project: null, version: 2, mutationId: expect.any(String) });

    // The write committed: Design is gone, the accountable owner (Delivery Director) stays in Delivery.
    expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery]);
    expect(await countLedgerRows()).toEqual({
      auditEvents: ledgerBefore.auditEvents + 1,
      mutationReceipts: ledgerBefore.mutationReceipts + 1,
      outboxEvents: ledgerBefore.outboxEvents + 1,
    });
    const audit = await env.DB.prepare(
      "SELECT action, resource_id FROM audit_event WHERE mutation_id = ?",
    )
      .bind(body.mutationId)
      .first<{ action: string; resource_id: string }>();
    expect(audit).toEqual({ action: "project.teams_changed", resource_id: SHARED_ID });
    const outbox = await env.DB.prepare("SELECT COUNT(*) AS n FROM outbox_event WHERE mutation_id = ?")
      .bind(body.mutationId)
      .first<{ n: number }>();
    expect(outbox?.n).toBe(1);

    // The project is now hidden from the Design Director: detail is 404 like an absent project.
    await expectApiError(await planApi(fixture.directorDesign, `/api/v1/projects/${SHARED_ID}`), 404, "NOT_FOUND");

    // Replay with the same Idempotency-Key: visibility is checked first, so it is the
    // same 404 as any hidden project and never returns the project or its receipt.
    await expectApiError(
      await planApi(fixture.directorDesign, `/api/v1/projects/${SHARED_ID}/teams`, {
        method: "PUT",
        idempotencyKey: "design-self-unshare",
        body: { expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] },
      }),
      404,
      "NOT_FOUND",
    );
    expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery]);
    expect((await countLedgerRows()).auditEvents).toBe(ledgerBefore.auditEvents + 1);

    // The accountable owner still sees the project, now shared by Delivery only.
    const ownerView = projectDetailResponseSchema.parse(
      await (await planApi(fixture.directorDelivery, `/api/v1/projects/${SHARED_ID}`)).json(),
    ).project;
    expect(ownerView.teams.map((t) => t.id)).toEqual([PLAN_TEAMS.delivery]);
    expect(ownerView.version).toBe(2);
  });

  it("enforces actor_in_teams and project_owner_in_teams in guarded SQL on concurrent membership changes", async () => {
    // Race 1: dual Director loses Design membership between pre-check and commit -> SQL actor_in_teams refuses 403.
    const prep1 = await prepareProjectTeams(env.DB, {
      actorId: fixture.directorDual.userId,
      transport: "web",
      idempotencyKey: "teams-race-actor",
      projectId: SHARED_ID,
      bodyText: JSON.stringify({ expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] }),
    });
    expect(prep1.status).toBe("ready");
    if (prep1.status !== "ready") return;

    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
      .bind(PLAN_TEAMS.design, fixture.directorDual.userId)
      .run();
    try {
      expect(await prep1.commit()).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery, PLAN_TEAMS.design]);
    } finally {
      await env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)")
        .bind(PLAN_TEAMS.design, fixture.directorDual.userId)
        .run();
    }

    // Race 2: owner prepares dropping Design while accountable owner (directorDelivery) is in Delivery,
    // then accountable owner loses Delivery membership before commit -> SQL project_owner_in_teams refuses 422.
    const prep2 = await prepareProjectTeams(env.DB, {
      actorId: fixture.owner.userId,
      transport: "web",
      idempotencyKey: "teams-race-owner",
      projectId: SHARED_ID,
      bodyText: JSON.stringify({ expectedVersion: 1, teamIds: [PLAN_TEAMS.delivery] }),
    });
    expect(prep2.status).toBe("ready");
    if (prep2.status !== "ready") return;

    await env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?")
      .bind(PLAN_TEAMS.delivery, PLAN_USERS.directorDelivery)
      .run();
    try {
      expect(await prep2.commit()).toEqual({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: { teamIds: [expect.any(String)] },
      });
      expect(await readProjectTeamIds(SHARED_ID)).toEqual([PLAN_TEAMS.delivery, PLAN_TEAMS.design]);
    } finally {
      await env.DB.prepare("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)")
        .bind(PLAN_TEAMS.delivery, PLAN_USERS.directorDelivery)
        .run();
    }
  });
});

describe("Project list, detail and summary live health, progress and next milestone (AC-15)", () => {
  it("matches summary healthCounts with GET /api/v1/projects?health=... and includes progress/nextMilestone/allowedActions", async () => {
    await seedPlanProject({
      id: "dir-unknown",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "draft",
      updatedAt: "2026-12-22T05:00:00Z",
    });
    await seedPlanProject({
      id: "dir-on-track",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(12),
      updatedAt: "2026-12-22T04:00:00Z",
    });
    await seedPlanUpdate({ id: "u-dir-ok", projectId: "dir-on-track", postedAt: utcHoursAgo(4) });
    await seedPlanProject({
      id: "dir-at-risk",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(12),
      updatedAt: "2026-12-22T03:00:00Z",
    });
    await seedPlanUpdate({ id: "u-dir-risk", projectId: "dir-at-risk", postedAt: utcHoursAgo(4) });
    await seedPlanTask({ id: "t-dir-risk", projectId: "dir-at-risk", status: "in_progress" });
    await seedPlanBlocker({
      id: "b-dir-risk",
      projectId: "dir-at-risk",
      taskId: "t-dir-risk",
      required: true,
      createdAt: utcHoursAgo(60),
    });
    await seedPlanProject({
      id: "dir-off-track",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "active",
      createdAt: utcHoursAgo(12),
      updatedAt: "2026-12-22T02:00:00Z",
    });
    await seedPlanUpdate({ id: "u-dir-off", projectId: "dir-off-track", postedAt: utcHoursAgo(4) });
    await seedPlanTask({ id: "t-dir-off", projectId: "dir-off-track", status: "in_progress" });
    await seedPlanBlocker({
      id: "b-dir-off",
      projectId: "dir-off-track",
      taskId: "t-dir-off",
      required: true,
      critical: true,
      createdAt: utcHoursAgo(130),
    });
    await seedPlanProject({
      id: "dir-closed",
      ownerUserId: PLAN_USERS.directorDelivery,
      teamIds: [PLAN_TEAMS.delivery],
      lifecycle: "completed",
      updatedAt: "2026-12-22T01:00:00Z",
    });
    // Hidden from Delivery (Ops only) — must never appear in Delivery's summary or list!
    await seedPlanProject({
      id: "dir-hidden-ops",
      ownerUserId: fixture.owner.userId,
      teamIds: [PLAN_TEAMS.ops],
      lifecycle: "draft",
      updatedAt: "2026-12-22T06:00:00Z",
    });

    // Add baseline to dir-on-track so nextMilestone is populated.
    const futureDate = wibDateOffset(14);
    await planApi(fixture.directorDelivery, "/api/v1/projects/dir-on-track/baselines", {
      method: "POST",
      idempotencyKey: "dir-b1",
      body: { expectedVersion: 1, addMilestones: [{ name: "Beta Cut", weight: 100, targetDate: futureDate }] },
    });

    const summaryRes = await planApi(fixture.directorDelivery, "/api/v1/projects/summary");
    expect(summaryRes.status).toBe(200);
    const { summary } = projectSummaryResponseSchema.parse(await summaryRes.json());
    expect(summary.healthCounts).toEqual({ on_track: 1, at_risk: 1, off_track: 1, unknown: 1 });

    // Filtered list agrees with summary for every health state, and excludes closed and hidden projects.
    for (const [state, expectedId] of [
      ["on_track", "dir-on-track"],
      ["at_risk", "dir-at-risk"],
      ["off_track", "dir-off-track"],
      ["unknown", "dir-unknown"],
    ] as const) {
      const listRes = await planApi(fixture.directorDelivery, `/api/v1/projects?health=${state}`);
      expect(listRes.status).toBe(200);
      const list = projectListResponseSchema.parse(await listRes.json());
      expect(list.items.map((p) => p.id)).toEqual([expectedId]);
      expect(list.items[0]!.health.effective).toBe(state);
    }
    // A closed lifecycle has no live health, so a health filter on it is empty.
    for (const lifecycle of ["completed", "canceled"] as const) {
      const closedRes = await planApi(fixture.directorDelivery, `/api/v1/projects?health=unknown&lifecycle=${lifecycle}`);
      expect(closedRes.status).toBe(200);
      expect(projectListResponseSchema.parse(await closedRes.json()).items).toEqual([]);
    }

    // Detail carries nextMilestone, progress and toggleableTeamIds for Director vs Staff.
    const dirDetail = projectDetailResponseSchema.parse(
      await (await planApi(fixture.directorDelivery, "/api/v1/projects/dir-on-track")).json(),
    ).project;
    expect(dirDetail.nextMilestone?.name).toBe("Beta Cut");
    expect(dirDetail.nextMilestone?.targetDate).toBe(futureDate);
    expect(dirDetail.progress).toEqual({
      reportingMode: "finite",
      baselineVersion: 1,
      progress: { kind: "known", percent: 0, weightedVerified: 0, totalWeight: 100 },
    });
    expect(dirDetail.allowedActions.toggleableTeamIds).toEqual([PLAN_TEAMS.delivery]);

    const staffDetail = projectDetailResponseSchema.parse(
      await (await planApi(fixture.staffDelivery, "/api/v1/projects/dir-on-track")).json(),
    ).project;
    expect(staffDetail.allowedActions).toEqual({
      lifecycle: [],
      editTeams: false,
      toggleableTeamIds: [],
      overrideHealth: false,
      createBaseline: false,
      clientJourney: {
        view: false,
        editDraft: false,
        publish: false,
        manageLinks: false,
        archive: false,
        unarchive: false,
      },
    });
  });
});
