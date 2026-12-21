import { inboxListResponseSchema, type InboxItem } from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  INBOX_PROJECTS,
  INBOX_USERS,
  assignInboxTask,
  changeTaskStatus,
  editInboxTask,
  inboxApi,
  insertInboxTask,
  markReadPath,
  mentionOnTask,
  notificationIdOf,
  raiseInboxBlocker,
  reassignInboxBlocker,
  resolveInboxBlocker,
  restoreInboxFixture,
  selectNotifications,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
} from "../helpers/inbox-fixture";

// TASK-065 derived `resolved` per action kind (`B02-L2-17`), read from the
// current source rows and the task's audited version ledger, never from
// `read_at`. Every event in a test commits within the same second, so a
// "later" status change is decided by the task version against the
// notification's `source_version`, not by a timestamp. Update kinds carry
// `resolved: null`. Read is not resolved, and resolved is not read.

const { directorX, staffA, staffB } = INBOX_USERS;

let fixture: InboxApiFixture;

beforeAll(async () => {
  fixture = await setupInboxApiFixture();
});

beforeEach(async () => {
  await restoreInboxFixture();
});

async function items(member: InboxApiMember, tab: "action" | "updates"): Promise<InboxItem[]> {
  const response = await inboxApi(member, `/api/v1/inbox?tab=${tab}&limit=100`);
  expect(response.status).toBe(200);
  return inboxListResponseSchema.parse(await response.json()).items;
}

/** The listed `resolved` of one notification; fails when the item is not listed. */
async function resolvedOf(member: InboxApiMember, notificationId: string): Promise<boolean | null> {
  const all = [...(await items(member, "action")), ...(await items(member, "updates"))];
  const item = all.find((listed) => listed.id === notificationId);
  expect(item).toBeDefined();
  return item?.resolved ?? null;
}

describe("task_assigned", () => {
  it("resolves when the task is no longer the caller's", async () => {
    await insertInboxTask({ id: "task-assign", status: "ready" });
    await assignInboxTask(directorX, "task-assign", staffA);
    const id = await notificationIdOf(staffA, "task_assigned");
    expect(await resolvedOf(fixture.staffA, id)).toBe(false);

    await editInboxTask(directorX, "task-assign", { title: "Edited, still staff A's" });
    expect(await resolvedOf(fixture.staffA, id)).toBe(false);

    await assignInboxTask(directorX, "task-assign", staffB);
    expect(await resolvedOf(fixture.staffA, id)).toBe(true);
    expect(await resolvedOf(fixture.staffB, await notificationIdOf(staffB, "task_assigned"))).toBe(false);
  });

  it.each(["done", "canceled"] as const)("resolves when the task is %s", async (terminal) => {
    await insertInboxTask({ id: "task-terminal", status: "in_review" });
    await assignInboxTask(directorX, "task-terminal", staffA);
    const id = await notificationIdOf(staffA, "task_assigned");
    expect(await resolvedOf(fixture.staffA, id)).toBe(false);

    await changeTaskStatus(directorX, "task-terminal", "in_review", terminal);
    expect(await resolvedOf(fixture.staffA, id)).toBe(true);
  });
});

describe("review_requested", () => {
  it("resolves once the task leaves in_review and stays resolved after a resubmission", async () => {
    await insertInboxTask({ id: "task-review", status: "in_progress", assigneeUserId: staffA, reviewerUserId: staffB });
    await changeTaskStatus(staffA, "task-review", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    const first = await notificationIdOf(staffB, "review_requested");
    expect(await resolvedOf(fixture.staffB, first)).toBe(false);

    // A later version without a status change keeps it open.
    await editInboxTask(directorX, "task-review", { title: "Edited while in review" });
    expect(await resolvedOf(fixture.staffB, first)).toBe(false);

    await changeTaskStatus(staffB, "task-review", "in_review", "in_progress", {
      kind: "changes_requested",
      recipients: [staffA],
    });
    expect(await resolvedOf(fixture.staffB, first)).toBe(true);

    // Back in review: the first request stays resolved, the new one is open.
    await changeTaskStatus(staffA, "task-review", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    const rows = (await selectNotifications(staffB)).filter((row) => row.kind === "review_requested");
    expect(rows).toHaveLength(2);
    const second = rows.find((row) => row.id !== first)?.id ?? "";
    expect(await resolvedOf(fixture.staffB, first)).toBe(true);
    expect(await resolvedOf(fixture.staffB, second)).toBe(false);

    await changeTaskStatus(staffB, "task-review", "in_review", "done", { kind: "task_accepted", recipients: [staffA] });
    expect(await resolvedOf(fixture.staffB, second)).toBe(true);
  });
});

describe("changes_requested", () => {
  it("resolves only through a later status change to in_review, done or canceled", async () => {
    await insertInboxTask({ id: "task-changes", status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB });
    await changeTaskStatus(staffB, "task-changes", "in_review", "in_progress", {
      kind: "changes_requested",
      recipients: [staffA],
    });
    const first = await notificationIdOf(staffA, "changes_requested");
    expect(await resolvedOf(fixture.staffA, first)).toBe(false);

    // The version moves past `source_version` without a status change: still open.
    await editInboxTask(directorX, "task-changes", { title: "Edited after the request" });
    expect(await resolvedOf(fixture.staffA, first)).toBe(false);

    await changeTaskStatus(staffA, "task-changes", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    expect(await resolvedOf(fixture.staffA, first)).toBe(true);

    // A second request puts the task back in progress: the first one stays
    // resolved through the audited resubmission, the second one is open.
    await changeTaskStatus(staffB, "task-changes", "in_review", "in_progress", {
      kind: "changes_requested",
      recipients: [staffA],
    });
    const rows = (await selectNotifications(staffA)).filter((row) => row.kind === "changes_requested");
    expect(rows).toHaveLength(2);
    const second = rows.find((row) => row.id !== first)?.id ?? "";
    expect(await resolvedOf(fixture.staffA, first)).toBe(true);
    expect(await resolvedOf(fixture.staffA, second)).toBe(false);

    await changeTaskStatus(directorX, "task-changes", "in_progress", "canceled");
    expect(await resolvedOf(fixture.staffA, second)).toBe(true);
  });

  it("ignores a same-second status change from before the request (version, not time, decides)", async () => {
    await insertInboxTask({ id: "task-earlier", status: "in_progress", assigneeUserId: staffA, reviewerUserId: staffB });
    // Submit (audited `in_review` at version 2), then a changes request at
    // version 3, both in the same second as the notification.
    await changeTaskStatus(staffA, "task-earlier", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    await changeTaskStatus(staffB, "task-earlier", "in_review", "in_progress", {
      kind: "changes_requested",
      recipients: [staffA],
    });
    const changes = await notificationIdOf(staffA, "changes_requested");
    expect((await selectNotifications(staffA)).find((row) => row.id === changes)?.source_version).toBe(3);
    expect(await resolvedOf(fixture.staffA, changes)).toBe(false);
    // An edit moves the version past `source_version` (4) without a status
    // change; the same-second `in_review` at version 2 must not count.
    await editInboxTask(directorX, "task-earlier", { title: "Edited after the changes request" });
    expect(await resolvedOf(fixture.staffA, changes)).toBe(false);

    // A review request whose task was `in_progress` (audited) at an earlier
    // version in the same second stays open while the task is in review.
    await changeTaskStatus(staffA, "task-earlier", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    const reviewRows = (await selectNotifications(staffB)).filter((row) => row.kind === "review_requested");
    const latest = reviewRows.find((row) => row.source_version === 5)?.id ?? "";
    expect(await resolvedOf(fixture.staffB, latest)).toBe(false);
    // An edit while in review (version 6); the same-second `in_progress` at
    // version 3 must not count.
    await editInboxTask(directorX, "task-earlier", { title: "Edited while in review again" });
    expect(await resolvedOf(fixture.staffB, latest)).toBe(false);
    expect(await resolvedOf(fixture.staffA, changes)).toBe(true);
  });

  it("stays resolved after accept and reopen bring the task back in progress", async () => {
    await insertInboxTask({ id: "task-reopen", status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB });
    await changeTaskStatus(staffB, "task-reopen", "in_review", "in_progress", {
      kind: "changes_requested",
      recipients: [staffA],
    });
    const id = await notificationIdOf(staffA, "changes_requested");
    await changeTaskStatus(staffA, "task-reopen", "in_progress", "in_review");
    await changeTaskStatus(staffB, "task-reopen", "in_review", "done", { kind: "task_accepted", recipients: [staffA] });
    await changeTaskStatus(directorX, "task-reopen", "done", "in_progress", { kind: "task_reopened", recipients: [staffA] });

    expect(await resolvedOf(fixture.staffA, id)).toBe(true);
  });
});

describe("blocker_assigned", () => {
  it("resolves when the blocker is reassigned or resolved", async () => {
    await insertInboxTask({ id: "task-blocked", status: "in_progress", assigneeUserId: staffB });
    const blockerId = await raiseInboxBlocker(directorX, "task-blocked", staffA);
    const forA = await notificationIdOf(staffA, "blocker_assigned");
    expect(await resolvedOf(fixture.staffA, forA)).toBe(false);

    await reassignInboxBlocker(directorX, blockerId, staffB);
    expect(await resolvedOf(fixture.staffA, forA)).toBe(true);
    const forB = await notificationIdOf(staffB, "blocker_assigned");
    expect(await resolvedOf(fixture.staffB, forB)).toBe(false);

    await resolveInboxBlocker(directorX, blockerId);
    expect(await resolvedOf(fixture.staffB, forB)).toBe(true);
  });
});

describe("rows without source_version", () => {
  it("decide review and changes requests by the current status, never resolved null", async () => {
    await insertInboxTask({ id: "task-no-version", status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB });
    // Raw SQL only here: the guard always binds `source_version`.
    await env.DB.batch(
      (
        [
          ["notification-null-review", staffB, "review_requested"],
          ["notification-null-changes", staffA, "changes_requested"],
        ] as const
      ).map(([id, recipient, kind]) =>
        env.DB.prepare(
          `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key)
           VALUES (?, ?, ?, 1, ?, 'task-no-version', ?, NULL, ?)`,
        ).bind(id, recipient, kind, INBOX_PROJECTS.p, directorX, `${kind}:task-no-version:null`),
      ),
    );

    // The task is in review: the review request stands, the changes request is answered.
    expect(await resolvedOf(fixture.staffB, "notification-null-review")).toBe(false);
    expect(await resolvedOf(fixture.staffA, "notification-null-changes")).toBe(true);

    await changeTaskStatus(staffB, "task-no-version", "in_review", "in_progress");
    expect(await resolvedOf(fixture.staffB, "notification-null-review")).toBe(true);
    expect(await resolvedOf(fixture.staffA, "notification-null-changes")).toBe(false);
  });
});

describe("update kinds", () => {
  it("carry resolved null", async () => {
    await insertInboxTask({ id: "task-updates", status: "in_review", assigneeUserId: staffA, reviewerUserId: staffB });
    await mentionOnTask(directorX, "task-updates", [staffA]);
    await changeTaskStatus(staffB, "task-updates", "in_review", "done", { kind: "task_accepted", recipients: [staffA] });
    await changeTaskStatus(directorX, "task-updates", "done", "in_progress", { kind: "task_reopened", recipients: [staffA] });

    const updates = await items(fixture.staffA, "updates");
    expect(updates.map((item) => `${item.kind}:${String(item.resolved)}`).toSorted()).toEqual([
      "mentioned:null",
      "task_accepted:null",
      "task_reopened:null",
    ]);
    expect(updates.every((item) => !item.actionRequired)).toBe(true);
  });
});

describe("read is not resolved", () => {
  it("keeps an item unresolved after it is read, and unread after its source resolves it", async () => {
    await insertInboxTask({ id: "task-read", status: "in_progress", assigneeUserId: staffA, reviewerUserId: staffB });
    await changeTaskStatus(staffA, "task-read", "in_progress", "in_review", {
      kind: "review_requested",
      recipients: [staffB],
    });
    const id = await notificationIdOf(staffB, "review_requested");

    const read = await inboxApi(fixture.staffB, markReadPath(id), { method: "POST" });
    expect(read.status).toBe(200);
    const [readItem] = await items(fixture.staffB, "action");
    expect(readItem?.readAt).not.toBeNull();
    expect(readItem?.resolved).toBe(false);

    await insertInboxTask({ id: "task-unread", status: "ready" });
    await assignInboxTask(directorX, "task-unread", staffB);
    await assignInboxTask(directorX, "task-unread", staffA);
    const unread = (await items(fixture.staffB, "action")).find((item) => item.task?.id === "task-unread");
    expect(unread).toMatchObject({ readAt: null, resolved: true });
  });
});
