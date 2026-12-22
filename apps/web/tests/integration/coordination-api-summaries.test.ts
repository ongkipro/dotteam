import {
  MISSING_CHECKINS_DATE_MESSAGE,
  MISSING_CHECKINS_DISCLAIMER,
  WEEK_START_MESSAGE,
  WEEKLY_SUMMARY_BASIS,
  isoWeekdayOf,
  missingCheckinsResponseSchema,
  weekStartOf,
  weeklySummaryResponseSchema,
} from "@dotteam/shared/contracts/coordination";
import { addCalendarDays, addDays, epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readWeeklySummary } from "../../src/lib/coordination/weekly-summary-read";
import { coordinationApi as coordinationSubApp } from "../../worker/coordination";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_HANDOVERS,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationApi,
  removeTeamMembership,
  resetCoordinationRows,
  setMemberRole,
  setMemberStatus,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";

// TASK-084 weekly summary and missing check-ins (`B03-L2-11`, AC-14, AC-15):
// both routes are served by `coordinationApi` (the summary is not under
// `/updates/`); the summary counts Mon–Sun WIB events on visible projects
// only; missing check-ins are for `owner` (every active non-owner) and a
// Director/CTO (their teams' members), `Staff` gets 403, and every response
// carries the non-performance disclaimer.

let fixture: CoordinationApiFixture;

/** A past Monday (WIB) the seeded events fall around. */
const WEEK = "2025-01-06";

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
});

async function seedWeekEvents(): Promise<void> {
  const owner = fixture.owner.userId;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, created_at)
       VALUES ('week-done-shared', ?, ?, ?, 'status_changed', 'in_review', 'done', '2025-01-05T17:00:00Z'),
              ('week-done-delivery-sunday', ?, ?, ?, 'status_changed', 'in_review', 'done', '2025-01-05T16:59:59Z'),
              ('week-done-secret', ?, ?, ?, 'status_changed', 'in_review', 'done', '2025-01-06T03:00:00Z')`,
    ).bind(
      COORD_TASKS.shared, COORD_PROJECTS.shared, owner,
      COORD_TASKS.delivery, COORD_PROJECTS.delivery, owner,
      COORD_TASKS.designPrivate, COORD_PROJECTS.designPrivate, owner,
    ),
    env.DB.prepare(
      `INSERT INTO task (id, project_id, title, title_normalized, status, created_by_user_id, due_date, created_at, updated_at)
       VALUES ('week-due-in', ?, 'Week due in', 'week due in', 'ready', ?, '2025-01-12', '2025-01-10T00:00:00Z', '2025-01-10T00:00:00Z'),
              ('week-due-out', ?, 'Week due out', 'week due out', 'ready', ?, '2025-01-13', '2025-01-12T17:00:00Z', '2025-01-12T17:00:00Z'),
              ('week-secret', ?, 'Week secret', 'week secret', 'ready', ?, '2025-01-08', '2025-01-08T00:00:00Z', '2025-01-08T00:00:00Z')`,
    ).bind(COORD_PROJECTS.shared, owner, COORD_PROJECTS.shared, owner, COORD_PROJECTS.designPrivate, owner),
    env.DB.prepare(
      `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, summary_normalized, posted_at, created_at, updated_at)
       VALUES ('week-update-secret', ?, ?, 'posted', '2025-01-06', '2025-01-12', 'Secret week', 'secret week',
         '2025-01-07T00:00:00Z', '2025-01-07T00:00:00Z', '2025-01-07T00:00:00Z')`,
    ).bind(COORD_PROJECTS.designPrivate, COORD_USERS.designCto),
    env.DB.prepare(
      `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date, created_at, updated_at)
       VALUES ('week-blocker-secret', ?, ?, ?, ?, 'Synthetic impact', 'Synthetic next action', '2025-01-09',
         '2025-01-07T00:00:00Z', '2025-01-07T00:00:00Z')`,
    ).bind(COORD_TASKS.designPrivate, COORD_PROJECTS.designPrivate, COORD_USERS.designCto, COORD_USERS.designCto),
    env.DB.prepare(
      `INSERT INTO handover_event (id, handover_id, kind, actor_user_id, reason, created_at)
       VALUES ('week-offered', ?, 'offered', ?, NULL, '2025-01-07T02:00:00Z')`,
    ).bind(COORD_HANDOVERS.shared, COORD_USERS.deliveryDirector),
    env.DB.prepare(
      `UPDATE milestone SET status = 'verified', verified_at = '2025-01-07T00:00:00Z', verified_by_user_id = ? WHERE id = ?`,
    ).bind(owner, COORD_MILESTONES.designPrivate),
  ]);
}

async function summaryAs(member: CoordinationApiMember, weekStart?: string) {
  const response = await coordinationApi(member, `/api/v1/weekly-summary${weekStart ? `?weekStart=${weekStart}` : ""}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  return weeklySummaryResponseSchema.parse(await response.json()).summary;
}

function countsOf(summary: Awaited<ReturnType<typeof summaryAs>>) {
  return {
    projectCount: summary.projectCount,
    tasks: summary.tasks,
    updates: summary.updates,
    blockers: summary.blockers,
    handovers: summary.handovers,
    milestones: summary.milestones,
  };
}

async function missingAs(member: CoordinationApiMember, date?: string) {
  const response = await coordinationApi(member, `/api/v1/checkins/missing${date ? `?date=${date}` : ""}`);
  expect(response.status).toBe(200);
  return missingCheckinsResponseSchema.parse(await response.json()).missingCheckins;
}

/** A Monday far enough ahead to be after the current WIB week whenever the test runs. */
function futureMonday(): string {
  return weekStartOf(addCalendarDays(toWibCalendarDate(epochMsToInstant(Date.now())), 14));
}

describe("routing", () => {
  it("serves both summaries from coordinationApi, not from /updates/:updateId", () => {
    const paths = coordinationSubApp.routes.map((route) => `${route.method} ${route.path}`);
    expect(paths).toEqual(expect.arrayContaining(["GET /weekly-summary", "GET /checkins/missing"]));
  });
});

describe("weekly summary", () => {
  it("counts Mon–Sun WIB events on visible projects only", async () => {
    await seedWeekEvents();
    const zero = { completed: 0, created: 0, dueInWeek: 0 };
    const delivery = await summaryAs(fixture.deliveryStaff, WEEK);
    expect(delivery).toMatchObject({
      weekStart: WEEK,
      weekEnd: "2025-01-12",
      timeZone: "Asia/Jakarta",
      isCurrentWeek: false,
      basis: WEEKLY_SUMMARY_BASIS,
    });
    expect(countsOf(delivery)).toEqual({
      // Shared, Delivery and the completed Archive.
      projectCount: 3,
      tasks: { completed: 1, created: 1, dueInWeek: 1 },
      updates: { posted: 0 },
      blockers: { raised: 0, resolved: 0 },
      handovers: { offered: 1, acknowledged: 0, escalated: 0 },
      milestones: { verified: 0, dueInWeek: 0 },
    });
    expect(countsOf(await summaryAs(fixture.designCto, WEEK))).toEqual({
      projectCount: 2,
      tasks: { completed: 2, created: 2, dueInWeek: 2 },
      updates: { posted: 1 },
      blockers: { raised: 1, resolved: 0 },
      handovers: { offered: 1, acknowledged: 0, escalated: 0 },
      milestones: { verified: 1, dueInWeek: 0 },
    });
    expect(countsOf(await summaryAs(fixture.opsStaff, WEEK))).toEqual({
      projectCount: 1,
      tasks: zero,
      updates: { posted: 0 },
      blockers: { raised: 0, resolved: 0 },
      handovers: { offered: 0, acknowledged: 0, escalated: 0 },
      milestones: { verified: 0, dueInWeek: 0 },
    });
    expect((await summaryAs(fixture.owner, WEEK)).tasks).toEqual({ completed: 2, created: 2, dueInWeek: 2 });
  });

  it("defaults to the current week and lists stale active projects in scope", async () => {
    const current = await summaryAs(fixture.deliveryStaff);
    expect(current.isCurrentWeek).toBe(true);
    expect(isoWeekdayOf(current.weekStart)).toBe(1);
    expect(current.weekStart).toBe(weekStartOf(toWibCalendarDate(current.computedAt)));
    // Seeded in 2026-12 with no update inside the 7-day cadence since.
    expect(current.staleProjects.items.map((item) => item.id).sort()).toEqual(
      [COORD_PROJECTS.delivery, COORD_PROJECTS.shared].sort(),
    );
    expect(current.staleProjects.count).toBe(2);
    const ops = await summaryAs(fixture.opsStaff);
    expect(ops.staleProjects.items).toEqual([
      { id: COORD_PROJECTS.ops, name: "Ops Payroll", updateCadenceDays: 7, lastPostedAt: null },
    ]);
    // Projects created after a past window never count as stale in it.
    expect((await summaryAs(fixture.owner, WEEK)).staleProjects).toEqual({ count: 0, items: [] });
  });

  it("treats a resume within the cadence as fresh even after an old posted update", async () => {
    const now = epochMsToInstant(Date.now());
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, summary_normalized, posted_at, created_at, updated_at)
         VALUES ('fresh-old-update', ?, ?, 'posted', '2026-11-23', '2026-11-29', 'Old update', 'old update', ?, ?, ?)`,
      ).bind(COORD_PROJECTS.delivery, COORD_USERS.deliveryDirector, addDays(now, -30), addDays(now, -30), addDays(now, -30)),
      env.DB.prepare(
        `INSERT INTO project_lifecycle_event (id, project_id, actor_user_id, from_lifecycle, to_lifecycle, created_at)
         VALUES ('fresh-resume', ?, ?, 'on_hold', 'active', ?)`,
      ).bind(COORD_PROJECTS.delivery, COORD_USERS.deliveryDirector, addDays(now, -1)),
    ]);
    const current = await summaryAs(fixture.deliveryStaff);
    // Delivery's freshness clock is the resume, newer than its last posted update.
    expect(current.staleProjects.items.map((item) => item.id)).toEqual([COORD_PROJECTS.shared]);
    expect(current.staleProjects.count).toBe(1);
  });

  it("counts an update posted at computedAt as fresh in the current week", async () => {
    const nowMs = Date.parse("2026-12-22T05:00:00Z");
    const computedAt = epochMsToInstant(nowMs);
    await env.DB.prepare(
      `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, summary_normalized, posted_at, created_at, updated_at)
       VALUES ('fresh-same-second', ?, ?, 'posted', '2026-12-15', '2026-12-21', 'Same second', 'same second', ?, ?, ?)`,
    )
      .bind(COORD_PROJECTS.delivery, COORD_USERS.deliveryDirector, computedAt, computedAt, computedAt)
      .run();
    const outcome = await readWeeklySummary(
      env.DB,
      { userId: COORD_USERS.deliveryStaff, role: "staff", teamIds: [COORD_TEAMS.delivery] },
      undefined,
      nowMs,
    );
    if (!outcome.ok) {
      throw new Error("weekly summary refused");
    }
    expect(outcome.summary).toMatchObject({ isCurrentWeek: true, computedAt, weekStart: "2026-12-21" });
    expect(outcome.summary.updates.posted).toBe(1);
    expect(outcome.summary.staleProjects.items.map((item) => item.id)).toEqual([COORD_PROJECTS.shared]);
  });

  it("refuses a non-Monday, a malformed or a future weekStart", async () => {
    for (const weekStart of ["2025-01-07", "2025-13-06", futureMonday()]) {
      await expectApiError(
        await coordinationApi(fixture.deliveryStaff, `/api/v1/weekly-summary?weekStart=${weekStart}`),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { weekStart: [WEEK_START_MESSAGE] } },
      );
    }
  });
});

describe("missing check-ins", () => {
  beforeEach(async () => {
    await env.DB.prepare("INSERT INTO daily_checkin (id, user_id, wib_date) VALUES ('week-checkin', ?, ?)")
      .bind(COORD_USERS.deliveryStaff, WEEK)
      .run();
  });

  it("refuses Staff with 403 before reading the query", async () => {
    for (const member of [fixture.deliveryStaff, fixture.dualStaff, fixture.opsStaff]) {
      await expectApiError(await coordinationApi(member, "/api/v1/checkins/missing?date=nonsense"), 403, "FORBIDDEN");
    }
    await setMemberRole(COORD_USERS.designCto, "staff");
    await expectApiError(await coordinationApi(fixture.designCto, "/api/v1/checkins/missing"), 403, "FORBIDDEN");
  });

  it("scopes a Director to the members of their teams with only shared teams shown", async () => {
    const missing = await missingAs(fixture.deliveryDirector, WEEK);
    expect(missing).toMatchObject({
      date: WEEK,
      timeZone: "Asia/Jakarta",
      disclaimer: MISSING_CHECKINS_DISCLAIMER,
      scopedMemberCount: 3,
      submittedCount: 1,
      truncated: false,
    });
    expect(missing.disclaimer).toBe("Coordination check only — not an employee performance metric");
    expect(missing.items).toEqual([
      { user: { id: COORD_USERS.deliveryDirector, name: `Synthetic ${COORD_USERS.deliveryDirector}` }, role: "director", teams: [{ id: COORD_TEAMS.delivery, name: "Team delivery" }] },
      { user: { id: COORD_USERS.dualStaff, name: `Synthetic ${COORD_USERS.dualStaff}` }, role: "staff", teams: [{ id: COORD_TEAMS.delivery, name: "Team delivery" }] },
    ]);
  });

  it("gives the owner every active non-owner member and drops suspended ones", async () => {
    const all = await missingAs(fixture.owner, WEEK);
    expect(all.scopedMemberCount).toBe(6);
    expect(all.submittedCount).toBe(1);
    expect(all.items.map((item) => item.user.id)).not.toContain(fixture.owner.userId);
    expect(all.items.map((item) => item.user.id)).not.toContain(COORD_USERS.deliveryStaff);
    expect(all.items.find((item) => item.user.id === COORD_USERS.dualStaff)?.teams.map((team) => team.id)).toEqual([
      COORD_TEAMS.delivery,
      COORD_TEAMS.design,
    ]);

    await setMemberStatus(COORD_USERS.designStaff, "suspended");
    const design = await missingAs(fixture.designCto, WEEK);
    expect(design.scopedMemberCount).toBe(2);
    expect(design.items.map((item) => item.user.id)).toEqual([COORD_USERS.designCto, COORD_USERS.dualStaff]);
  });

  it("reads nobody after the leader leaves their team and nobody before members existed", async () => {
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
    const left = await missingAs(fixture.deliveryDirector, WEEK);
    expect(left).toMatchObject({ scopedMemberCount: 0, submittedCount: 0, items: [] });
    // Members were created in 2024.
    expect(await missingAs(fixture.owner, "2023-01-02")).toMatchObject({ scopedMemberCount: 0, submittedCount: 0, items: [] });
  });

  it("defaults to the latest workday and refuses weekend, future and malformed dates", async () => {
    const today = await missingAs(fixture.owner);
    expect(isoWeekdayOf(today.date)).toBeLessThanOrEqual(5);
    expect(today.date <= toWibCalendarDate(today.computedAt)).toBe(true);
    for (const date of ["2025-01-11", "2025-01-12", addCalendarDays(futureMonday(), 1), "2025-02-30"]) {
      await expectApiError(
        await coordinationApi(fixture.owner, `/api/v1/checkins/missing?date=${date}`),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { date: [MISSING_CHECKINS_DATE_MESSAGE] } },
      );
    }
  });
});
