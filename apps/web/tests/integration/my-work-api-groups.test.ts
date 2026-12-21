import {
  MY_WORK_GROUPS,
  MY_WORK_MAX_ROWS,
  myWorkResponseSchema,
  type MyWorkGroup,
  type MyWorkResponse,
} from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { readMyWork, wibTodayAt, type MyWork } from "../../src/lib/my-work/my-work-read";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import {
  INBOX_PROJECTS,
  INBOX_TEAMS,
  INBOX_USERS,
  inboxApi,
  inboxMemberName,
  insertInboxTasks,
  removeFromInboxTeam,
  restoreInboxFixture,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
  type InboxTaskSpec,
} from "../helpers/inbox-fixture";

// TASK-065 `GET /api/v1/me/work` (`B02-L2-06`, `B02-L2-19`, UI-05, AC-14):
// the caller's non-terminal assigned tasks in projects they see now plus their
// review queue, grouped against today in WIB (UTC+7, no daylight saving, so
// the day turns at 17:00 UTC), at most 200 rows with `truncated`.

const { directorX, staffA, staffB } = INBOX_USERS;

let fixture: InboxApiFixture;

beforeAll(async () => {
  fixture = await setupInboxApiFixture();
});

beforeEach(async () => {
  await restoreInboxFixture();
});

async function myWork(member: InboxApiMember): Promise<MyWorkResponse> {
  const response = await inboxApi(member, "/api/v1/me/work");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return myWorkResponseSchema.parse(await response.json());
}

/** Task ids per non-empty group, in response order. */
function idsByGroup(work: Pick<MyWork, "groups">): Partial<Record<MyWorkGroup, string[]>> {
  return Object.fromEntries(
    work.groups.filter((group) => group.items.length > 0).map((group) => [group.group, group.items.map((item) => item.id)]),
  );
}

async function workAt(userId: string, nowIso: string): Promise<MyWork> {
  const db = createDb(env.DB);
  const scope = await loadActorScope(db, userId);
  if (scope === null) {
    throw new Error(`no scope for ${userId}`);
  }
  return readMyWork(db, scope, Date.parse(nowIso));
}

/** Staff A's tasks around WIB 2026-12-21 / 2026-12-22. */
const DATED_TASKS: InboxTaskSpec[] = [
  { id: "due-1220", dueDate: "2026-12-20", assigneeUserId: staffA, status: "in_progress" },
  { id: "due-1221", dueDate: "2026-12-21", assigneeUserId: staffA, status: "ready" },
  { id: "due-1222", dueDate: "2026-12-22", assigneeUserId: staffA, status: "in_progress" },
  { id: "due-1228", dueDate: "2026-12-28", assigneeUserId: staffA, status: "in_review" },
  { id: "due-1229", dueDate: "2026-12-29", assigneeUserId: staffA, status: "ready" },
  { id: "due-1230", dueDate: "2026-12-30", assigneeUserId: staffA, status: "ready" },
  { id: "no-date", dueDate: null, assigneeUserId: staffA, status: "in_progress" },
  { id: "backlog-overdue", dueDate: "2026-12-01", assigneeUserId: staffA, status: "backlog" },
];

describe("WIB grouping", () => {
  it("groups against the WIB date and turns the day at 17:00 UTC", async () => {
    await insertInboxTasks(DATED_TASKS);

    const before = await workAt(staffA, "2026-12-21T16:59:59Z");
    expect(before.today).toBe("2026-12-21");
    expect(idsByGroup(before)).toEqual({
      overdue: ["due-1220"],
      today: ["due-1221"],
      next_7_days: ["due-1222", "due-1228"],
      later: ["due-1229", "due-1230"],
      no_date: ["no-date"],
      not_ready: ["backlog-overdue"],
    });

    const after = await workAt(staffA, "2026-12-21T17:00:00Z");
    expect(after.today).toBe("2026-12-22");
    expect(idsByGroup(after)).toEqual({
      overdue: ["due-1220", "due-1221"],
      today: ["due-1222"],
      next_7_days: ["due-1228", "due-1229"],
      later: ["due-1230"],
      no_date: ["no-date"],
      not_ready: ["backlog-overdue"],
    });
    expect(wibTodayAt(Date.parse("2026-12-31T16:59:59Z"))).toBe("2026-12-31");
    expect(wibTodayAt(Date.parse("2026-12-31T17:00:00Z"))).toBe("2027-01-01");
  });

  it("orders a group by due date, priority, then id", async () => {
    await insertInboxTasks([
      { id: "later-b", dueDate: "2027-02-01", priority: 1, assigneeUserId: staffA, status: "ready" },
      { id: "later-a", dueDate: "2027-02-01", priority: 1, assigneeUserId: staffA, status: "ready" },
      { id: "later-p0", dueDate: "2027-02-01", priority: 0, assigneeUserId: staffA, status: "ready" },
      { id: "later-early", dueDate: "2027-01-15", priority: 3, assigneeUserId: staffA, status: "ready" },
    ]);
    expect(idsByGroup(await workAt(staffA, "2026-12-21T09:00:00Z"))).toEqual({
      later: ["later-early", "later-p0", "later-a", "later-b"],
    });
  });
});

describe("GET /api/v1/me/work", () => {
  it("returns every group in order with the caller's open tasks in visible projects", async () => {
    await insertInboxTasks([
      { id: "mine-open", assigneeUserId: staffA, status: "in_progress", reviewerUserId: staffB },
      { id: "mine-done", assigneeUserId: staffA, status: "done" },
      { id: "mine-canceled", assigneeUserId: staffA, status: "canceled" },
      { id: "mine-hidden", projectId: INBOX_PROJECTS.q, assigneeUserId: staffA, status: "in_progress" },
      { id: "someone-else", assigneeUserId: staffB, status: "in_progress" },
    ]);
    const work = await myWork(fixture.staffA);

    expect(work.groups.map((group) => group.group)).toEqual([...MY_WORK_GROUPS]);
    expect(work.today).toBe(wibTodayAt(Date.now()));
    expect(work.truncated).toBe(false);
    expect(idsByGroup(work)).toEqual({ no_date: ["mine-open"] });
    expect(work.groups.find((group) => group.group === "no_date")?.items[0]).toEqual({
      id: "mine-open",
      projectId: INBOX_PROJECTS.p,
      projectName: `Synthetic ${INBOX_PROJECTS.p}`,
      title: "Synthetic mine-open",
      status: "in_progress",
      priority: 2,
      assignee: { id: staffA, name: inboxMemberName(staffA) },
      reviewer: { id: staffB, name: inboxMemberName(staffB) },
      startDate: null,
      dueDate: null,
      blocked: false,
      needsReassignment: false,
      updatedAt: expect.stringMatching(/Z$/),
      version: 1,
    });
  });

  it("drops a project's tasks on the next request after removal from its team", async () => {
    await insertInboxTasks([{ id: "mine-p", assigneeUserId: staffA, status: "ready" }]);
    expect(idsByGroup(await myWork(fixture.staffA))).toEqual({ no_date: ["mine-p"] });

    await removeFromInboxTeam(INBOX_TEAMS.x, staffA);
    expect(idsByGroup(await myWork(fixture.staffA))).toEqual({});
    await restoreInboxFixture();
  });

  it("lists the review queue: the designated reviewer, else the project's accountable owner", async () => {
    await insertInboxTasks([
      // Designated reviewer staff B.
      { id: "review-b", status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB },
      { id: "review-b-progress", status: "in_progress", assigneeUserId: staffA, reviewerUserId: staffB },
      // No reviewer: project P's accountable owner is `owner`, project D's Director X.
      { id: "review-owner-p", status: "in_review", assigneeUserId: staffA },
      { id: "review-owner-d", projectId: INBOX_PROJECTS.d, status: "in_review", assigneeUserId: staffB },
      // Director X's own task on D: own work, never in the review group.
      { id: "review-own-d", projectId: INBOX_PROJECTS.d, status: "in_review", assigneeUserId: directorX },
      // D with a designated reviewer: not the owner's queue.
      { id: "review-d-designated", projectId: INBOX_PROJECTS.d, status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB },
    ]);

    expect(idsByGroup(await myWork(fixture.staffB))).toEqual({
      review: ["review-b", "review-d-designated"],
      no_date: ["review-owner-d"],
    });
    expect(idsByGroup(await myWork(fixture.directorX))).toEqual({
      review: ["review-owner-d"],
      no_date: ["review-own-d"],
    });
    expect(idsByGroup(await myWork(fixture.owner))).toEqual({ review: ["review-owner-p"] });
    expect(idsByGroup(await myWork(fixture.staffY))).toEqual({});

    // The designated reviewer who can no longer see the project loses the queue.
    await removeFromInboxTeam(INBOX_TEAMS.x, staffB);
    expect(idsByGroup(await myWork(fixture.staffB))).toEqual({});
    await restoreInboxFixture();
  });

  it("caps the response at 200 rows in group order and reports truncated", async () => {
    const review: InboxTaskSpec[] = Array.from({ length: 5 }, (_, index) => ({
      id: `cap-review-${String(index).padStart(3, "0")}`,
      status: "in_review",
      assigneeUserId: staffB,
      reviewerUserId: staffA,
    }));
    const own: InboxTaskSpec[] = Array.from({ length: 200 }, (_, index) => ({
      id: `cap-own-${String(index).padStart(3, "0")}`,
      status: index % 10 === 0 ? "backlog" : "ready",
      assigneeUserId: staffA,
      dueDate: index % 3 === 0 ? null : `2027-0${1 + (index % 5)}-1${index % 9}`,
    }));
    for (let start = 0; start < own.length; start += 50) {
      await insertInboxTasks(own.slice(start, start + 50));
    }
    await insertInboxTasks(review);

    const work = await myWork(fixture.staffA);
    const rows = work.groups.flatMap((group) => group.items);
    expect(rows).toHaveLength(MY_WORK_MAX_ROWS);
    expect(work.truncated).toBe(true);
    expect(work.groups[0]?.items.map((item) => item.id)).toEqual(review.map((task) => task.id));
    // The 5 rows cut are the last in group order: `not_ready` (backlog) first.
    const notReady = work.groups.find((group) => group.group === "not_ready")?.items ?? [];
    expect(notReady).toHaveLength(own.filter((task) => task.status === "backlog").length - 5);

    await env.DB.prepare("DELETE FROM task WHERE id IN (?, ?, ?, ?, ?)")
      .bind(...review.map((task) => task.id))
      .run();
    const exact = await myWork(fixture.staffA);
    expect(exact.groups.flatMap((group) => group.items)).toHaveLength(MY_WORK_MAX_ROWS);
    expect(exact.truncated).toBe(false);

    // One query alone past the cap (201 own tasks, no review rows) is truncated too.
    await insertInboxTasks([{ id: "cap-own-extra", status: "ready", assigneeUserId: staffA }]);
    const over = await myWork(fixture.staffA);
    expect(over.groups.flatMap((group) => group.items)).toHaveLength(MY_WORK_MAX_ROWS);
    expect(over.truncated).toBe(true);
  });

  it("marks a blocked task and a review row whose assignee is no longer active", async () => {
    await insertInboxTasks([
      { id: "blocked-own", status: "in_progress", assigneeUserId: staffA },
      { id: "review-inactive", status: "in_review", assigneeUserId: staffB, reviewerUserId: staffA },
    ]);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date)
         VALUES ('blocker-own', 'blocked-own', ?, ?, ?, 'Synthetic impact', 'Synthetic next action', '2099-01-01')`,
      ).bind(INBOX_PROJECTS.p, directorX, staffA),
      env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(staffB),
    ]);
    const work = await myWork(fixture.staffA);
    const review = work.groups.find((group) => group.group === "review")?.items[0];
    const own = work.groups.find((group) => group.group === "no_date")?.items[0];
    expect(review).toMatchObject({ id: "review-inactive", needsReassignment: true, blocked: false });
    expect(own).toMatchObject({ id: "blocked-own", needsReassignment: false, blocked: true });
    await restoreInboxFixture();
  });
});
