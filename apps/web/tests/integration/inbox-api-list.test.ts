import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import {
  INBOX_FILTER_INVALID_MESSAGE,
  INBOX_TAB_INVALID_MESSAGE,
  inboxListResponseSchema,
  inboxUnreadCountResponseSchema,
  type InboxListResponse,
} from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { notification } from "../../src/db/schema";
import { subqueryAlias } from "../../src/lib/inbox/inbox-read";
import { expectApiError } from "../helpers/api-envelope";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import {
  INBOX_PROJECTS,
  INBOX_TEAMS,
  INBOX_USERS,
  assignInboxTask,
  changeTaskStatus,
  editInboxTask,
  inboxApi,
  inboxMemberName,
  insertInboxTask,
  insertInboxTasks,
  insertInboxUpdate,
  mentionOnTask,
  mentionOnUpdate,
  raiseInboxBlocker,
  removeFromInboxTeam,
  restoreInboxFixture,
  selectNotifications,
  setNotificationCreatedAt,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
} from "../helpers/inbox-fixture";

// TASK-065 inbox list and unread count (`B02-L2-17`, AC-04, AC-14): the
// caller's notifications newest first per tab, sources joined at read time
// (current titles and names, hidden projects omitted), equal events one row,
// and a count that is exactly the visible unread set, re-evaluated on every
// request so removal from a team drops the item and its count at once.

const { directorX, staffA, staffB } = INBOX_USERS;

let fixture: InboxApiFixture;

beforeAll(async () => {
  fixture = await setupInboxApiFixture();
});

beforeEach(async () => {
  await restoreInboxFixture();
});

async function listTab(member: InboxApiMember, tab: string, query = ""): Promise<InboxListResponse> {
  const response = await inboxApi(member, `/api/v1/inbox?tab=${tab}${query}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return inboxListResponseSchema.parse(await response.json());
}

async function unread(member: InboxApiMember) {
  const response = await inboxApi(member, "/api/v1/inbox/unread-count");
  expect(response.status).toBe(200);
  return inboxUnreadCountResponseSchema.parse(await response.json());
}
const unreadCount = async (member: InboxApiMember) => (await unread(member)).unreadCount;

describe("inbox tabs and item shape", () => {
  it("splits action items from updates and joins current titles, names and projects", async () => {
    await insertInboxTask({ id: "task-a", status: "backlog" });
    await assignInboxTask(directorX, "task-a", staffA);
    const commentId = await mentionOnTask(directorX, "task-a", [staffA]);

    const action = await listTab(fixture.staffA, "action");
    expect(action.items).toEqual([
      {
        id: expect.any(String),
        kind: "task_assigned",
        actionRequired: true,
        readAt: null,
        createdAt: expect.stringMatching(/Z$/),
        actor: { id: directorX, name: inboxMemberName(directorX) },
        project: { id: INBOX_PROJECTS.p, name: `Synthetic ${INBOX_PROJECTS.p}` },
        task: { id: "task-a", title: "Synthetic task-a" },
        update: null,
        handover: null,
        blockerId: null,
        commentId: null,
        resolved: false,
      },
    ]);
    const updates = await listTab(fixture.staffA, "updates");
    expect(updates.items).toEqual([
      expect.objectContaining({
        kind: "mentioned",
        actionRequired: false,
        task: { id: "task-a", title: "Synthetic task-a" },
        commentId,
        resolved: null,
      }),
    ]);

    // Titles and names are read live: a rename shows on the next request.
    await editInboxTask(directorX, "task-a", { title: "Renamed synthetic task" });
    await env.DB.prepare("UPDATE project SET name = 'Renamed project' WHERE id = ?").bind(INBOX_PROJECTS.p).run();
    await env.DB.prepare("UPDATE user SET name = 'Renamed director' WHERE id = ?").bind(directorX).run();
    try {
      const [renamed] = (await listTab(fixture.staffA, "action")).items;
      expect(renamed?.task?.title).toBe("Renamed synthetic task");
      expect(renamed?.project?.name).toBe("Renamed project");
      expect(renamed?.actor?.name).toBe("Renamed director");
    } finally {
      await env.DB.prepare("UPDATE user SET name = ? WHERE id = ?").bind(inboxMemberName(directorX), directorX).run();
    }
  });

  it("lists the actorless scheduled handover escalation with a null actor (0006)", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO handover
           (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id, status, created_by_user_id, offered_at, escalated_at)
         VALUES ('handover-escalated', ?, 'Synthetic handover', 'synthetic handover', ?, ?, ?, 'offered', ?, '2026-12-14T02:00:00Z', '2026-12-18T02:00:00Z')`,
      ).bind(INBOX_PROJECTS.p, INBOX_TEAMS.x, INBOX_TEAMS.y, INBOX_TEAMS.x, directorX),
      env.DB.prepare(
        `INSERT INTO notification
           (id, recipient_user_id, kind, action_required, project_id, handover_id, actor_user_id, source_version, dedup_key)
         VALUES ('notification-escalated', ?, 'handover_escalated', 1, ?, 'handover-escalated', NULL, 1, 'handover_escalated:handover-escalated:1')`,
      ).bind(staffA, INBOX_PROJECTS.p),
    ]);
    try {
      expect((await listTab(fixture.staffA, "action")).items).toEqual([
        expect.objectContaining({
          id: "notification-escalated",
          kind: "handover_escalated",
          actionRequired: true,
          actor: null,
          project: { id: INBOX_PROJECTS.p, name: `Synthetic ${INBOX_PROJECTS.p}` },
          task: null,
          update: null,
        }),
      ]);
      expect(await unreadCount(fixture.staffA)).toBe(1);
    } finally {
      await resetCoordinationTables();
    }
  });

  it("links a blocker to its task and a mention on a posted update to the update", async () => {
    await insertInboxTask({ id: "task-b", assigneeUserId: staffB });
    const blockerId = await raiseInboxBlocker(directorX, "task-b", staffA);
    await insertInboxUpdate("update-posted", INBOX_PROJECTS.p, directorX, "posted");
    const commentId = await mentionOnUpdate(directorX, "update-posted", [staffA]);

    const [blockerItem] = (await listTab(fixture.staffA, "action")).items;
    expect(blockerItem).toMatchObject({
      kind: "blocker_assigned",
      task: { id: "task-b", title: "Synthetic task-b" },
      blockerId,
      resolved: false,
    });
    const [mention] = (await listTab(fixture.staffA, "updates")).items;
    expect(mention).toMatchObject({
      kind: "mentioned",
      task: null,
      update: { id: "update-posted", periodStart: "2026-12-14", periodEnd: "2026-12-20" },
      commentId,
    });
  });

  it("lists only the caller's own notifications", async () => {
    await insertInboxTasks([{ id: "task-own", status: "backlog" }, { id: "task-other", status: "backlog" }]);
    await assignInboxTask(directorX, "task-own", staffA);
    await assignInboxTask(directorX, "task-other", staffB);

    expect((await listTab(fixture.staffA, "action")).items.map((item) => item.task?.id)).toEqual(["task-own"]);
    expect((await listTab(fixture.staffB, "action")).items.map((item) => item.task?.id)).toEqual(["task-other"]);
    expect((await listTab(fixture.directorX, "action")).items).toEqual([]);
  });

  it("refuses a missing or unknown tab with a field error", async () => {
    for (const query of ["", "?tab=all", "?tab=ACTION", "?tab=constructor", "?tab=__proto__"]) {
      await expectApiError(await inboxApi(fixture.staffA, `/api/v1/inbox${query}`), 422, "VALIDATION_FAILED", {
        fieldErrors: { tab: [INBOX_TAB_INVALID_MESSAGE] },
      });
    }
  });
});

it("refuses an unknown filter with a field error", async () => {
  await expectApiError(await inboxApi(fixture.staffA, "/api/v1/inbox?tab=updates&filter=tasks"), 422, "VALIDATION_FAILED", {
    fieldErrors: { filter: [INBOX_FILTER_INVALID_MESSAGE] },
  });
});

describe("subqueryAlias", () => {
  it("throws a TypeError for an alias name that is not a lowercase SQL identifier", () => {
    for (const name of ["", "Draft", "1alias", "draft update", 'draft"x', "draft;--", "draft-update"]) {
      expect(() => subqueryAlias(notification, name)).toThrow(TypeError);
    }
    expect(subqueryAlias(notification, "inbox_probe_1").table).toBeDefined();
  });
});

describe("equal events", () => {
  it("keeps one row for a replayed mention and one row per item whatever the joins match", async () => {
    await insertInboxTask({ id: "task-e", assigneeUserId: staffB });
    await mentionOnTask(directorX, "task-e", [staffA], "inbox-replayed-mention");
    await mentionOnTask(directorX, "task-e", [staffA], "inbox-replayed-mention");
    // Extra rows the joins could fan out over: the actor and recipient in a
    // second participating team, and several status changes on the task.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(INBOX_PROJECTS.p, INBOX_TEAMS.y),
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(INBOX_TEAMS.y, staffA),
    ]);
    try {
      await changeTaskStatus(directorX, "task-e", "in_progress", "in_review", {
        kind: "review_requested",
        recipients: [staffA],
      });
      await changeTaskStatus(directorX, "task-e", "in_review", "in_progress");
      await changeTaskStatus(directorX, "task-e", "in_progress", "in_review");

      expect((await selectNotifications(staffA)).map((row) => row.kind).sort()).toEqual(["mentioned", "review_requested"]);
      expect((await listTab(fixture.staffA, "updates")).items).toHaveLength(1);
      expect((await listTab(fixture.staffA, "action")).items).toHaveLength(1);
      expect(await unreadCount(fixture.staffA)).toBe(2);
    } finally {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM project_team WHERE project_id = ? AND team_id = ?").bind(INBOX_PROJECTS.p, INBOX_TEAMS.y),
        env.DB.prepare("DELETE FROM team_membership WHERE team_id = ? AND user_id = ?").bind(INBOX_TEAMS.y, staffA),
      ]);
    }
  });

  it("refuses a second notification row with the same recipient and dedup key", async () => {
    await insertInboxTask({ id: "task-dup", status: "backlog" });
    await assignInboxTask(directorX, "task-dup", staffA);
    const [row] = await selectNotifications(staffA);
    await expect(
      env.DB.prepare(
        `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key)
         SELECT 'notification-dup', recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key
         FROM notification WHERE id = ?`,
      )
        .bind(row?.id ?? "")
        .run(),
    ).rejects.toThrow(/UNIQUE/);
    expect((await listTab(fixture.staffA, "action")).items).toHaveLength(1);
  });
});

describe("visibility now", () => {
  it("drops the item and its count on the next request after removal from the team", async () => {
    await insertInboxTask({ id: "task-v", status: "backlog" });
    await assignInboxTask(directorX, "task-v", staffA);
    await mentionOnTask(directorX, "task-v", [staffA]);
    expect((await listTab(fixture.staffA, "action")).items).toHaveLength(1);
    expect(await unreadCount(fixture.staffA)).toBe(2);

    await removeFromInboxTeam(INBOX_TEAMS.x, staffA);

    expect((await listTab(fixture.staffA, "action")).items).toEqual([]);
    expect((await listTab(fixture.staffA, "updates")).items).toEqual([]);
    expect(await unreadCount(fixture.staffA)).toBe(0);
    // The rows stay: access, not data, decides what is shown.
    expect(await selectNotifications(staffA)).toHaveLength(2);

    await restoreInboxFixture();
  });

  it("omits a mention whose project update is a draft again", async () => {
    await insertInboxUpdate("update-flip", INBOX_PROJECTS.p, directorX, "posted");
    await mentionOnUpdate(directorX, "update-flip", [staffA]);
    expect(await unreadCount(fixture.staffA)).toBe(1);

    await env.DB.prepare("UPDATE project_update SET status = 'draft', posted_at = NULL WHERE id = ?")
      .bind("update-flip")
      .run();

    expect((await listTab(fixture.staffA, "updates")).items).toEqual([]);
    expect(await unreadCount(fixture.staffA)).toBe(0);
  });

  it("lets the owner see every project and a project's accountable owner see it without a team", async () => {
    await insertInboxTasks([
      { id: "task-q", projectId: INBOX_PROJECTS.q, status: "backlog" },
      { id: "task-d", projectId: INBOX_PROJECTS.d, status: "backlog" },
    ]);
    await assignInboxTask(staffB, "task-q", fixture.owner.userId);
    await assignInboxTask(staffB, "task-d", directorX);
    await removeFromInboxTeam(INBOX_TEAMS.x, directorX);

    expect((await listTab(fixture.owner, "action")).items.map((item) => item.task?.id)).toEqual(["task-q"]);
    expect((await listTab(fixture.directorX, "action")).items.map((item) => item.task?.id)).toEqual(["task-d"]);
    expect(await unreadCount(fixture.directorX)).toBe(1);

    await restoreInboxFixture();
  });

  it("answers 403 for a member who is no longer active", async () => {
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(staffA).run();
    for (const path of ["/api/v1/inbox?tab=action", "/api/v1/inbox/unread-count", "/api/v1/me/work"]) {
      await expectApiError(await inboxApi(fixture.staffA, path), 403, "FORBIDDEN");
    }
    await restoreInboxFixture();
  });
});

describe("unread count", () => {
  it("equals the visible unread items of both tabs", async () => {
    await insertInboxTasks([
      { id: "task-c1", status: "backlog" },
      { id: "task-c2", status: "backlog" },
      { id: "task-cq", projectId: INBOX_PROJECTS.q, status: "backlog" },
    ]);
    await assignInboxTask(directorX, "task-c1", staffA);
    await assignInboxTask(directorX, "task-c2", staffA);
    await mentionOnTask(directorX, "task-c1", [staffA]);
    // A Q item staff A cannot see (seeded while A was in team Y).
    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(INBOX_TEAMS.y, staffA).run();
    await assignInboxTask(staffB, "task-cq", staffA);
    await removeFromInboxTeam(INBOX_TEAMS.y, staffA);
    // One read item.
    const [readRow] = (await selectNotifications(staffA)).filter((row) => row.task_id === "task-c2");
    await env.DB.prepare("UPDATE notification SET read_at = '2026-12-21T10:00:00Z' WHERE id = ?").bind(readRow?.id ?? "").run();

    const visible = [
      ...(await listTab(fixture.staffA, "action")).items,
      ...(await listTab(fixture.staffA, "updates")).items,
    ];
    expect(visible).toHaveLength(3);
    expect(await unreadCount(fixture.staffA)).toBe(visible.filter((item) => item.readAt === null).length);
    // One assignment left on "Action needed", one mention on "Updates".
    expect(await unread(fixture.staffA)).toEqual({ ok: true, unreadCount: 2, byTab: { action: 1, updates: 1 } });
    await insertInboxTask({ id: "task-c3", status: "backlog" });
    await assignInboxTask(directorX, "task-c3", staffA);
    expect(await unread(fixture.staffA)).toEqual({ ok: true, unreadCount: 3, byTab: { action: 2, updates: 1 } });
    expect(await selectNotifications(staffA)).toHaveLength(5);
  });
});

describe("paging", () => {
  it("pages newest first without gaps or repeats, same-second ties by id, cursor bound to caller and tab", async () => {
    const tasks = Array.from({ length: 30 }, (_, index) => ({
      id: `task-page-${String(index).padStart(2, "0")}`,
      status: "backlog" as const,
    }));
    await insertInboxTasks(tasks);
    for (const task of tasks) {
      await assignInboxTask(directorX, task.id, staffA);
    }
    const rows = await selectNotifications(staffA);
    // Rows 10-14 share one second, across the page boundary after 12.
    await setNotificationCreatedAt(
      rows.map((row, index): [string, string] => [
        row.id,
        index >= 10 && index <= 14
          ? "2026-12-21T08:10:00Z"
          : `2026-12-21T08:${String(index).padStart(2, "0")}:30Z`,
      ]),
    );
    const expected = (await selectNotifications(staffA))
      .toSorted((left, right) =>
        left.created_at === right.created_at ? (left.id < right.id ? 1 : -1) : left.created_at < right.created_at ? 1 : -1,
      )
      .map((row) => row.id);

    const seen: string[] = [];
    let cursor: string | null = null;
    let firstCursor: string | null = null;
    do {
      const query: string = cursor === null ? "&limit=12" : `&limit=12&cursor=${encodeURIComponent(cursor)}`;
      const page = await listTab(fixture.staffA, "action", query);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      firstCursor ??= cursor;
    } while (cursor !== null);
    expect(seen).toEqual(expected);

    const foreign = `&cursor=${encodeURIComponent(firstCursor ?? "")}`;
    await expectApiError(await inboxApi(fixture.staffB, `/api/v1/inbox?tab=action${foreign}`), 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
    });
    await expectApiError(await inboxApi(fixture.staffA, `/api/v1/inbox?tab=updates${foreign}`), 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
    });
  });

  it("re-applies visibility on a later page: an old cursor returns nothing after removal", async () => {
    const tasks = Array.from({ length: 4 }, (_, index) => ({ id: `task-old-${index}`, status: "backlog" as const }));
    await insertInboxTasks(tasks);
    for (const task of tasks) {
      await assignInboxTask(directorX, task.id, staffA);
    }
    const first = await listTab(fixture.staffA, "action", "&limit=2");
    expect(first.nextCursor).not.toBeNull();

    await removeFromInboxTeam(INBOX_TEAMS.x, staffA);
    const second = await listTab(fixture.staffA, "action", `&limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`);
    expect(second.items).toEqual([]);
    await restoreInboxFixture();
  });
});
