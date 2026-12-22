import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { createCommentResponseSchema } from "@dotteam/shared/contracts/comments";
import { inboxListResponseSchema, inboxUnreadCountResponseSchema, myWorkResponseSchema } from "@dotteam/shared/contracts/inbox";
import { projectListResponseSchema } from "@dotteam/shared/contracts/projects";
import { checkinTodayResponseSchema, projectUpdateListResponseSchema } from "@dotteam/shared/contracts/updates";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_HANDOVERS,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import {
  ISOLATION_IDS,
  countIsolationRows,
  isolationApi,
  isolationEffectCounts,
  isolationRead,
  isolationVersionOf,
  isolationVersionSum,
  resetIsolationRows,
  setIsolationMemberStatus,
  setupIsolationFixture,
  signInIsolationMember,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { readJobsOutboxState, readJobsRuns, runJobsScheduledTick } from "../helpers/jobs-fixture";
import { searchPath } from "../helpers/search-fixture";

// TASK-087 revocation (AC-02, AC-INT-02, AC-INT-12, DEC-004, DEC-020,
// `B03-L1-04`): a committed suspension, removal or team removal applies to
// the very next request carrying the same session cookie: reads, replays of
// search and list cursors issued before, and private downloads are refused;
// `worker.scheduled()` (and the owner's manual run of the same job)
// re-checks the initiating actor of every queued outbox event and records
// `skipped_unauthorized` with zero effect, and re-checks handover escalation
// recipients at run time.

let fixture: IsolationFixture;

beforeAll(async () => {
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await resetIsolationRows(fixture);
});

interface Page {
  /** The cursor this page was fetched with (`null` for the first page). */
  cursor: string | null;
  ids: string[];
}

/** Walks every `limit=1` page of `basePath` as `member`. */
async function pagesOf(member: CoordinationApiMember, basePath: string): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | null = null;
  do {
    const separator = basePath.includes("?") ? "&" : "?";
    const path: string = `${basePath}${separator}limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
    const body = await isolationRead<{ items: { id: string }[]; nextCursor: string | null }>(member, path);
    pages.push({ cursor, ids: body.items.map((item) => item.id) });
    cursor = body.nextCursor;
  } while (cursor !== null && pages.length < 20);
  return pages;
}

/** The cursor that fetches the page holding `id`; it must be a replayable (non-first) page. */
function cursorBefore(pages: readonly Page[], id: string): string {
  const page = pages.find((entry) => entry.ids.includes(id));
  expect(page, `a page holding ${id}`).toBeDefined();
  expect(page?.cursor, `${id} is not on the first page`).not.toBeNull();
  return page?.cursor ?? "";
}

interface SavedCursors {
  search: string;
  projects: string;
  designTasks: string;
  inbox: string;
  updates: string;
}

/** Cursors Dual Staff got while in both teams, each positioned before a Design Private row. */
async function saveDualCursors(): Promise<SavedCursors> {
  const dual = fixture.dualStaff;
  const search = await isolationRead<{ nextCursor: string | null }>(dual, searchPath({ q: "orbit", limit: "2" }));
  expect(search.nextCursor).not.toBeNull();
  return {
    search: search.nextCursor ?? "",
    projects: cursorBefore(await pagesOf(dual, "/api/v1/projects"), COORD_PROJECTS.designPrivate),
    designTasks: cursorBefore(
      await pagesOf(dual, `/api/v1/projects/${COORD_PROJECTS.designPrivate}/tasks`),
      ISOLATION_IDS.designPredecessorTask,
    ),
    inbox: cursorBefore(await pagesOf(dual, "/api/v1/inbox?tab=action"), ISOLATION_IDS.dualDesignNotification),
    updates: cursorBefore(await pagesOf(dual, "/api/v1/updates"), COORD_UPDATES.designPosted),
  };
}

const withCursor = (path: string, cursor: string) =>
  `${path}${path.includes("?") ? "&" : "?"}limit=1&cursor=${encodeURIComponent(cursor)}`;

/** Every read, cursor replay and download Dual Staff could make. */
function dualReads(cursors: SavedCursors): string[] {
  return [
    "/api/v1/me",
    `/api/v1/projects/${COORD_PROJECTS.shared}`,
    `/api/v1/projects/${COORD_PROJECTS.designPrivate}`,
    `/api/v1/tasks/${COORD_TASKS.designPrivate}`,
    `/api/v1/tasks/${COORD_TASKS.shared}/comments`,
    `/api/v1/team-workspaces/${COORD_TEAMS.design}`,
    "/api/v1/calendar?from=2099-06-01&to=2099-06-30",
    "/api/v1/weekly-summary",
    "/api/v1/inbox/unread-count",
    "/api/v1/me/work",
    "/api/v1/checkins/today",
    searchPath({ q: "orbit", limit: "2", cursor: cursors.search }),
    withCursor("/api/v1/projects", cursors.projects),
    withCursor(`/api/v1/projects/${COORD_PROJECTS.designPrivate}/tasks`, cursors.designTasks),
    withCursor("/api/v1/inbox?tab=action", cursors.inbox),
    withCursor("/api/v1/updates", cursors.updates),
    `/files/${fixture.files.design.fileId}`,
    `/files/${fixture.files.design.fileId}/revisions/${fixture.files.design.revisionId}`,
    `/files/${fixture.files.shared.fileId}`,
  ];
}

const REVOCATION_REASON = "Isolation revocation probe.";

/** Owner calls `POST /api/v1/members/:userId/(suspend|remove)` and expects 200. */
async function revokeMemberViaApi(userId: string, action: "suspend" | "remove"): Promise<void> {
  const response = await isolationApi(fixture.owner, "POST", `/api/v1/members/${userId}/${action}`, {
    reason: REVOCATION_REASON,
    expectedVersion: await isolationVersionOf("member", userId),
  });
  expect(response.status, `${action} ${userId}: ${await response.clone().text()}`).toBe(200);
}

/** Owner calls `DELETE /api/v1/teams/:teamId/members/:userId` and expects 200. */
async function removeTeamMemberViaApi(teamId: string, userId: string): Promise<void> {
  const response = await isolationApi(fixture.owner, "DELETE", `/api/v1/teams/${teamId}/members/${userId}`, {
    expectedVersion: await isolationVersionOf("team", teamId),
  });
  expect(response.status, `remove ${userId} from ${teamId}: ${await response.clone().text()}`).toBe(200);
}

describe("suspension and removal", () => {
  it.each(["suspend", "remove"] as const)(
    "refuse every read, cursor replay, download and write on the next request after owner API %s (sessions purged → 401)",
    async (action) => {
      // A fresh session of the target, beside the fixture's own.
      const target: CoordinationApiMember = {
        ...fixture.dualStaff,
        cookie: await signInIsolationMember(fixture.dualStaff, fixture.owner.userId),
      };
      expect(await countIsolationRows("session", "user_id = ?", target.userId)).toBeGreaterThanOrEqual(2);
      expect(await countIsolationRows("team_membership", "user_id = ?", target.userId)).toBe(2);
      const cursors = await saveDualCursors();
      const reads = dualReads(cursors);
      // Control: the fresh cookie reads all of it while active.
      for (const path of reads) {
        const response = await isolationApi(target, "GET", path);
        expect(response.status, `active GET ${path}`).toBe(200);
        await response.arrayBuffer();
      }
      await revokeMemberViaApi(target.userId, action);
      expect(await countIsolationRows("session", "user_id = ?", target.userId)).toBe(0);
      expect(await countIsolationRows("team_membership", "user_id = ?", target.userId)).toBe(action === "remove" ? 0 : 2);
      expect(await countIsolationRows("member", "user_id = ? AND status = ?", target.userId, action === "remove" ? "removed" : "suspended")).toBe(1);
      for (const member of [target, fixture.dualStaff]) {
        for (const path of reads) {
          await expectApiError(await isolationApi(member, "GET", path), 401, "AUTH_REQUIRED");
        }
      }
      // A write carrying the same cookie is refused before any effect.
      const counts = await isolationEffectCounts();
      const versions = await isolationVersionSum();
      await expectApiError(
        await isolationApi(target, "POST", `/api/v1/tasks/${COORD_TASKS.shared}/comments`, { body: "After API revocation" }),
        401,
        "AUTH_REQUIRED",
      );
      expect(await isolationEffectCounts()).toEqual(counts);
      expect(await isolationVersionSum()).toBe(versions);
    },
    60_000,
  );

  // Defense in depth: a session row that survived a status change is still refused.
  it.each(["suspended", "removed"] as const)(
    "refuse every read, cursor replay, download and write with 403 when member status is %s even if a session row survives",
    async (status) => {
      const cursors = await saveDualCursors();
      const reads = dualReads(cursors);
      await setIsolationMemberStatus(fixture.dualStaff.userId, status);
      for (const path of reads) {
        await expectApiError(await isolationApi(fixture.dualStaff, "GET", path), 403, "FORBIDDEN");
      }
      // A write is refused the same way, before any effect.
      const counts = await isolationEffectCounts();
      await expectApiError(
        await isolationApi(fixture.dualStaff, "POST", `/api/v1/tasks/${COORD_TASKS.shared}/comments`, { body: "After revocation" }),
        403,
        "FORBIDDEN",
      );
      expect(await isolationEffectCounts()).toEqual(counts);
    },
    60_000,
  );
});

/** Today's WIB date as the Worker computes it for `GET /api/v1/checkins/today`. */
async function checkinToday(member: CoordinationApiMember) {
  return checkinTodayResponseSchema.parse(await isolationRead(member, "/api/v1/checkins/today"));
}

/** `HH:MM:SS` past the start of the WIB day `wibDate`, as a D1 UTC instant (WIB is UTC+7). */
function wibInstant(wibDate: string, time: string): string {
  return new Date(`${wibDate}T${time}+07:00`).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Seeds one `status_changed` activity by Dual Staff on the Shared and the
 * Design Private task, timed inside the Worker's current WIB day (read back
 * from `/checkins/today`, so no wall-clock guess), and returns the auto list
 * read on that same day. Retries once if the WIB day turned in between.
 */
async function seedTodayChanges(): Promise<string[]> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { wibDate } = await checkinToday(fixture.dualStaff);
    await env.DB.prepare("DELETE FROM task_activity WHERE id LIKE 'iso-activity-%'").run();
    await env.DB.batch(
      [
        ["iso-activity-shared", COORD_TASKS.shared, COORD_PROJECTS.shared, "00:00:01"],
        ["iso-activity-design", COORD_TASKS.designPrivate, COORD_PROJECTS.designPrivate, "00:00:02"],
      ].map(([id, taskId, projectId, time]) =>
        env.DB.prepare(
          `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, created_at)
           VALUES (?, ?, ?, ?, 'status_changed', 'ready', 'in_progress', ?)`,
        ).bind(id, taskId, projectId, fixture.dualStaff.userId, wibInstant(wibDate, time ?? "00:00:00")),
      ),
    );
    const today = await checkinToday(fixture.dualStaff);
    if (today.wibDate === wibDate) {
      return today.autoList.map((item) => item.task.id);
    }
  }
  throw new Error("the WIB day turned twice while seeding");
}

/** Dual Staff's My Work task ids, by group. */
async function myWorkIds(): Promise<Record<string, string[]>> {
  const work = myWorkResponseSchema.parse(await isolationRead(fixture.dualStaff, "/api/v1/me/work"));
  return Object.fromEntries(work.groups.map((group) => [group.group, group.items.map((item) => item.id).sort()]));
}

describe("team removal", () => {
  it("hides the left team's project, records and files on the next request and voids cursors into them", async () => {
    const cursors = await saveDualCursors();
    const unreadBefore = inboxUnreadCountResponseSchema.parse(await isolationRead(fixture.dualStaff, "/api/v1/inbox/unread-count"));
    expect(unreadBefore.unreadCount).toBe(3);
    // Control: My Work and today's auto list hold the Design Private task while in Design.
    const workBefore = await myWorkIds();
    expect(workBefore.overdue).toEqual([COORD_TASKS.designPrivate]);
    expect(workBefore.later).toEqual([COORD_TASKS.delivery, COORD_TASKS.shared].sort());
    expect(await seedTodayChanges()).toEqual([COORD_TASKS.designPrivate, COORD_TASKS.shared]);

    await removeTeamMemberViaApi(COORD_TEAMS.design, fixture.dualStaff.userId);

    for (const path of [
      `/api/v1/projects/${COORD_PROJECTS.designPrivate}`,
      `/api/v1/tasks/${COORD_TASKS.designPrivate}`,
      `/api/v1/tasks/${COORD_TASKS.designPrivate}/comments`,
      `/api/v1/team-workspaces/${COORD_TEAMS.design}`,
      `/files/${fixture.files.design.fileId}`,
      `/files/${fixture.files.design.fileId}/revisions/${fixture.files.design.revisionId}`,
      withCursor(`/api/v1/projects/${COORD_PROJECTS.designPrivate}/tasks`, cursors.designTasks),
    ]) {
      await expectApiError(await isolationApi(fixture.dualStaff, "GET", path), 404, "NOT_FOUND");
    }
    // The search cursor binds the actor's teams, so it is refused outright.
    await expectApiError(
      await isolationApi(fixture.dualStaff, "GET", searchPath({ q: "orbit", limit: "2", cursor: cursors.search })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } },
    );
    // Cross-project list cursors re-apply the current scope on the replayed
    // page: it skips the Design Private row and serves what follows it.
    const projects = projectListResponseSchema.parse(await isolationRead(fixture.dualStaff, withCursor("/api/v1/projects", cursors.projects)));
    expect(projects.items.map((item) => item.id)).toEqual([COORD_PROJECTS.delivery]);
    const inbox = inboxListResponseSchema.parse(await isolationRead(fixture.dualStaff, withCursor("/api/v1/inbox?tab=action", cursors.inbox)));
    expect({ ids: inbox.items.map((item) => item.id), nextCursor: inbox.nextCursor }).toEqual({ ids: [], nextCursor: null });
    const updates = projectUpdateListResponseSchema.parse(await isolationRead(fixture.dualStaff, withCursor("/api/v1/updates", cursors.updates)));
    expect({ ids: updates.items.map((item) => item.id), nextCursor: updates.nextCursor }).toEqual({ ids: [], nextCursor: null });

    const unreadAfter = inboxUnreadCountResponseSchema.parse(await isolationRead(fixture.dualStaff, "/api/v1/inbox/unread-count"));
    expect(unreadAfter.unreadCount).toBe(2);
    await expectApiError(
      await isolationApi(fixture.dualStaff, "POST", `/api/v1/inbox/${ISOLATION_IDS.dualDesignNotification}/read`),
      404,
      "NOT_FOUND",
    );
    // My Work and today's auto list drop the Design Private task at once.
    const workAfter = await myWorkIds();
    expect(workAfter.overdue).toEqual([]);
    expect(workAfter.later).toEqual([COORD_TASKS.delivery, COORD_TASKS.shared].sort());
    expect(Object.values(workAfter).flat()).not.toContain(COORD_TASKS.designPrivate);
    expect((await checkinToday(fixture.dualStaff)).autoList.map((item) => item.task.id)).toEqual([COORD_TASKS.shared]);
    // Still in Delivery: the Shared project and its attachment stay readable.
    for (const path of [`/api/v1/projects/${COORD_PROJECTS.shared}`, `/files/${fixture.files.shared.fileId}`]) {
      const response = await isolationApi(fixture.dualStaff, "GET", path);
      expect(response.status, path).toBe(200);
      await response.arrayBuffer();
    }
  });
});

/** Posts a comment as `member` and returns the id of the outbox event it queued. */
async function queueCommentEvent(member: CoordinationApiMember, taskId: string): Promise<string> {
  const response = await isolationApi(member, "POST", `/api/v1/tasks/${taskId}/comments`, { body: `Queued by ${member.userId}` });
  expect(response.status, await response.clone().text()).toBe(201);
  const commentId = createCommentResponseSchema.parse(await response.json()).comment.id;
  const row = await env.DB.prepare("SELECT id FROM outbox_event WHERE resource_type = 'comment' AND resource_id = ?")
    .bind(commentId)
    .first<{ id: string }>();
  if (row === null) {
    throw new Error(`no outbox event for comment ${commentId}`);
  }
  return row.id;
}

/** Tables a dispatch effect could touch; the outbox, receipt and job tables are the job's own bookkeeping. */
async function dispatchEffectCounts(): Promise<Record<string, number>> {
  const counts = await isolationEffectCounts();
  delete counts.outbox_event;
  return counts;
}

describe("scheduled outbox dispatch re-checks the initiating actor", () => {
  // An hour after the seeded offer: the escalation job has nothing due, so
  // every row the tick writes is the outbox dispatch's own bookkeeping.
  const TICK_AT = Date.parse("2026-12-01T04:00:00Z");

  it.each(["scheduled tick", "owner manual run"] as const)(
    "records skipped_unauthorized with zero effect after a team removal and a suspension (%s)",
    async (trigger) => {
      const removedEvent = await queueCommentEvent(fixture.dualStaff, COORD_TASKS.designPrivate);
      const suspendedEvent = await queueCommentEvent(fixture.designStaff, COORD_TASKS.shared);
      const authorizedEvent = await queueCommentEvent(fixture.deliveryStaff, COORD_TASKS.shared);
      await removeTeamMemberViaApi(COORD_TEAMS.design, fixture.dualStaff.userId);
      await revokeMemberViaApi(fixture.designStaff.userId, "suspend");

      const before = await dispatchEffectCounts();
      if (trigger === "scheduled tick") {
        await runJobsScheduledTick(TICK_AT);
      } else {
        const response = await isolationApi(fixture.owner, "POST", "/api/v1/jobs/outbox_dispatch/run");
        expect(response.status).toBe(200);
      }
      expect((await readJobsOutboxState(removedEvent)).receipts).toEqual([
        { consumerName: "in_app", outcome: "skipped_unauthorized" },
      ]);
      expect((await readJobsOutboxState(suspendedEvent)).receipts).toEqual([
        { consumerName: "in_app", outcome: "skipped_unauthorized" },
      ]);
      expect((await readJobsOutboxState(authorizedEvent)).receipts).toEqual([{ consumerName: "in_app", outcome: "dispatched" }]);
      expect(await dispatchEffectCounts()).toEqual(before);
      const totalReceipts = await countIsolationRows("outbox_dispatch_receipt");
      expect(totalReceipts).toBeGreaterThanOrEqual(3);
      expect(await readJobsRuns("outbox_dispatch")).toEqual([
        expect.objectContaining({
          trigger: trigger === "scheduled tick" ? "scheduled" : "manual",
          status: "succeeded",
          processedCount: totalReceipts,
          errorMessage: null,
        }),
      ]);
      // A second run adds nothing.
      await runJobsScheduledTick(TICK_AT);
      expect(await countIsolationRows("outbox_dispatch_receipt")).toBe(totalReceipts);
    },
  );
});

describe("scheduled handover escalation re-checks its recipients", () => {
  /** Ten days after the seeded offer (2026-12-01): well past 24 working hours. */
  const RUN_AT = Date.parse("2026-12-11T03:00:00Z");

  async function escalationRecipients(): Promise<string[]> {
    const { results } = await env.DB.prepare(
      "SELECT recipient_user_id AS id FROM notification WHERE kind = 'handover_escalated' AND handover_id = ? ORDER BY recipient_user_id",
    )
      .bind(COORD_HANDOVERS.shared)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  const cases: readonly (readonly [string, () => Promise<void>, boolean])[] = [
    ["no revocation", async (): Promise<void> => undefined, true],
    ["a suspended receiving CTO", (): Promise<void> => revokeMemberViaApi(fixture.designCto.userId, "suspend"), false],
    [
      "a receiving CTO removed from the team",
      (): Promise<void> => removeTeamMemberViaApi(COORD_TEAMS.design, fixture.designCto.userId),
      false,
    ],
  ];
  it.each(cases)("notifies the owner and only a current receiving leader (%s)", async (_label, revoke, ctoNotified) => {
    await revoke();
    await runJobsScheduledTick(RUN_AT);
    const expected = ctoNotified ? [fixture.owner.userId, fixture.designCto.userId] : [fixture.owner.userId];
    expect(await escalationRecipients()).toEqual(expected.sort());
    // Never a sending-team member or anyone outside the project.
    expect(await escalationRecipients()).not.toContain(fixture.deliveryDirector.userId);
    expect(await escalationRecipients()).not.toContain(fixture.opsStaff.userId);
  });
});
