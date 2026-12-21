import {
  inboxMarkAllReadResponseSchema,
  inboxMarkReadResponseSchema,
  inboxUnreadCountResponseSchema,
} from "@dotteam/shared/contracts/inbox";
import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  INBOX_READ_BODY_INVALID_MESSAGE,
  INBOX_READ_UNKNOWN_FIELD_MESSAGE,
  markAllInboxItemsRead,
  markInboxItemRead,
} from "../../src/lib/inbox/inbox-read-state";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  INBOX_PROJECTS,
  INBOX_TEAMS,
  INBOX_USERS,
  assignInboxTask,
  countLedgerRows,
  inboxApi,
  insertInboxTask,
  insertInboxTasks,
  insertInboxUpdate,
  markReadPath,
  mentionOnTask,
  mentionOnUpdate,
  notificationIdOf,
  removeFromInboxTeam,
  restoreInboxFixture,
  selectNotifications,
  setInboxMemberStatus,
  setupInboxApiFixture,
  type InboxApiFixture,
  type InboxApiMember,
} from "../helpers/inbox-fixture";

// TASK-065 mark read (`B02-L1-02`): one conditional UPDATE of `read_at`,
// scoped in SQL to the recipient, an active member who still sees the
// project, and an open source; set once, idempotent, unaudited. Another
// user's, a hidden and an absent id are the same 404. The race tests call the
// service after the route's gate would have passed and then change access,
// so only the statement's own SQL can refuse.

const { directorX, staffA, staffB } = INBOX_USERS;

let fixture: InboxApiFixture;

beforeAll(async () => {
  fixture = await setupInboxApiFixture();
});

beforeEach(async () => {
  await restoreInboxFixture();
});

function postRead(member: InboxApiMember, notificationId: string, body?: string): Promise<Response> {
  return inboxApi(member, markReadPath(notificationId), { method: "POST", body });
}

function postReadAll(member: InboxApiMember, body?: string): Promise<Response> {
  return inboxApi(member, "/api/v1/inbox/read-all", { method: "POST", body });
}

async function readAtOf(notificationId: string): Promise<string | null | undefined> {
  return (await selectNotifications()).find((row) => row.id === notificationId)?.read_at;
}

async function unreadCount(member: InboxApiMember): Promise<number> {
  const response = await inboxApi(member, "/api/v1/inbox/unread-count");
  expect(response.status).toBe(200);
  return inboxUnreadCountResponseSchema.parse(await response.json()).unreadCount;
}

/** One `task_assigned` notification for `recipient` on a fresh task in `projectId`. */
async function assignedNotification(taskId: string, recipient: string, projectId: string = INBOX_PROJECTS.p) {
  await insertInboxTask({ id: taskId, projectId, status: "ready" });
  await assignInboxTask(directorX === recipient ? staffB : directorX, taskId, recipient);
  return notificationIdOf(recipient, "task_assigned");
}

describe("POST /api/v1/inbox/:notificationId/read", () => {
  it("sets read_at once, answers a repeat with the same instant, and writes no ledger row", async () => {
    const id = await assignedNotification("task-read-once", staffA);
    const ledgerBefore = await countLedgerRows();
    expect(await unreadCount(fixture.staffA)).toBe(1);

    const first = await postRead(fixture.staffA, id);
    expect(first.status).toBe(200);
    const firstBody = inboxMarkReadResponseSchema.parse(await first.json());
    expect(firstBody.id).toBe(id);
    expect(await readAtOf(id)).toBe(firstBody.readAt);

    await env.DB.prepare("UPDATE notification SET read_at = '2026-01-01T00:00:00Z' WHERE id = ?").bind(id).run();
    const repeat = await postRead(fixture.staffA, id, "{}");
    expect(repeat.status).toBe(200);
    expect(inboxMarkReadResponseSchema.parse(await repeat.json()).readAt).toBe("2026-01-01T00:00:00Z");
    expect(await readAtOf(id)).toBe("2026-01-01T00:00:00Z");

    expect(await unreadCount(fixture.staffA)).toBe(0);
    expect(await countLedgerRows()).toEqual(ledgerBefore);
  });

  it("answers two concurrent marks with one read_at", async () => {
    const id = await assignedNotification("task-read-race", staffA);
    const responses = await Promise.all([postRead(fixture.staffA, id), postRead(fixture.staffA, id)]);
    const bodies = await Promise.all(
      responses.map(async (response) => {
        expect(response.status).toBe(200);
        return inboxMarkReadResponseSchema.parse(await response.json());
      }),
    );
    expect(bodies[0]?.readAt).toBe(bodies[1]?.readAt);
    expect(await readAtOf(id)).toBe(bodies[0]?.readAt);
  });

  it("answers another user's id with the unknown-id 404 and leaves it unread", async () => {
    const id = await assignedNotification("task-foreign", staffB);
    const foreign = await expectApiError(await postRead(fixture.staffA, id), 404, "NOT_FOUND");
    const absent = await expectApiError(await postRead(fixture.staffA, "no-such-notification"), 404, "NOT_FOUND");
    expect(foreign.message).toBe(absent.message);
    await expectApiError(await postRead(fixture.staffA, "x".repeat(129)), 404, "NOT_FOUND");
    expect(await readAtOf(id)).toBeNull();
  });

  it("answers a hidden item with 404, read or not, and leaves it unread", async () => {
    const unreadId = await assignedNotification("task-hidden", staffA);
    await mentionOnTask(directorX, "task-hidden", [staffA]);
    const readId = await notificationIdOf(staffA, "mentioned");
    expect((await postRead(fixture.staffA, readId)).status).toBe(200);

    await removeFromInboxTeam(INBOX_TEAMS.x, staffA);

    await expectApiError(await postRead(fixture.staffA, unreadId), 404, "NOT_FOUND");
    await expectApiError(await postRead(fixture.staffA, readId), 404, "NOT_FOUND");
    expect(await readAtOf(unreadId)).toBeNull();
    await restoreInboxFixture();
  });

  it("answers a mention on a draft update with 404", async () => {
    await insertInboxUpdate("update-read-draft", INBOX_PROJECTS.p, directorX, "posted");
    await mentionOnUpdate(directorX, "update-read-draft", [staffA]);
    const id = await notificationIdOf(staffA, "mentioned");
    await env.DB.prepare("UPDATE project_update SET status = 'draft', posted_at = NULL WHERE id = ?")
      .bind("update-read-draft")
      .run();

    await expectApiError(await postRead(fixture.staffA, id), 404, "NOT_FOUND");
    expect(await readAtOf(id)).toBeNull();
  });

  it("accepts an empty body or {} and refuses any field, including Object member names", async () => {
    const id = await assignedNotification("task-body", staffA);
    for (const bodyText of ["[]", "null", "not json", '"text"']) {
      await expectApiError(await postRead(fixture.staffA, id, bodyText), 422, "VALIDATION_FAILED", {
        fieldErrors: { body: [INBOX_READ_BODY_INVALID_MESSAGE] },
      });
    }
    const cases = [
      ["constructor", JSON.stringify({ constructor: 1 })],
      ["toString", JSON.stringify({ toString: 1 })],
      ["__proto__", '{"__proto__":1}'],
      ["readAt", JSON.stringify({ readAt: "2026-01-01T00:00:00Z" })],
    ] as const;
    for (const [field, bodyText] of cases) {
      for (const response of [await postRead(fixture.staffA, id, bodyText), await postReadAll(fixture.staffA, bodyText)]) {
        expect(response.status).toBe(422);
        // `expectApiError` compares with object literals, where `__proto__` is
        // no key, so the envelope is checked here by own keys.
        const body = (await response.json()) as { error: string; requestId: string; fieldErrors: Record<string, string[]> };
        expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
        expect(body.error).toBe("VALIDATION_FAILED");
        expect(Object.keys(body.fieldErrors)).toEqual([field]);
        expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([INBOX_READ_UNKNOWN_FIELD_MESSAGE]);
      }
    }
    expect(await readAtOf(id)).toBeNull();
    expect((await postRead(fixture.staffA, id, "  ")).status).toBe(200);
  });

  it("refuses a cross-origin POST before any write", async () => {
    const id = await assignedNotification("task-origin", staffA);
    for (const path of [markReadPath(id), "/api/v1/inbox/read-all"]) {
      const response = await exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
        method: "POST",
        headers: { Cookie: fixture.staffA.cookie, Origin: "https://elsewhere.example" },
      });
      await expectApiError(response, 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
    }
    expect(await readAtOf(id)).toBeNull();
  });
});

describe("race: access changes after the gate", () => {
  it("refuses in SQL once the recipient is suspended", async () => {
    const id = await assignedNotification("task-race-suspend", staffA);
    await setInboxMemberStatus(staffA, "suspended");
    expect(await markInboxItemRead(createDb(env.DB), staffA, id)).toBeNull();
    expect(await markAllInboxItemsRead(createDb(env.DB), staffA)).toBe(0);
    expect(await readAtOf(id)).toBeNull();
    await restoreInboxFixture();
  });

  it("refuses in SQL once the recipient left the project's team", async () => {
    const id = await assignedNotification("task-race-team", staffA);
    await removeFromInboxTeam(INBOX_TEAMS.x, staffA);
    expect(await markInboxItemRead(createDb(env.DB), staffA, id)).toBeNull();
    expect(await markAllInboxItemsRead(createDb(env.DB), staffA)).toBe(0);
    expect(await readAtOf(id)).toBeNull();
    await restoreInboxFixture();
  });

  it("reads the recipient's current role in SQL: a demoted owner loses a project outside their teams", async () => {
    const id = await assignedNotification("task-race-role", fixture.owner.userId, INBOX_PROJECTS.d);
    await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(fixture.owner.userId).run();
    try {
      expect(await markInboxItemRead(createDb(env.DB), fixture.owner.userId, id)).toBeNull();
      expect(await readAtOf(id)).toBeNull();
    } finally {
      await env.DB.prepare("UPDATE member SET role = 'owner' WHERE user_id = ?").bind(fixture.owner.userId).run();
    }
    expect(await markInboxItemRead(createDb(env.DB), fixture.owner.userId, id)).not.toBeNull();
  });

  it("never marks another recipient's row, whatever id is named", async () => {
    const id = await assignedNotification("task-race-other", staffB);
    expect(await markInboxItemRead(createDb(env.DB), staffA, id)).toBeNull();
    expect(await readAtOf(id)).toBeNull();
  });
});

describe("POST /api/v1/inbox/read-all", () => {
  it("marks only the caller's visible unread items and reports how many", async () => {
    await insertInboxTasks([
      { id: "task-all-1", status: "ready" },
      { id: "task-all-2", status: "ready" },
      { id: "task-all-q", projectId: INBOX_PROJECTS.q, status: "ready" },
      { id: "task-all-b", status: "ready" },
    ]);
    await assignInboxTask(directorX, "task-all-1", staffA);
    await assignInboxTask(directorX, "task-all-2", staffA);
    await mentionOnTask(directorX, "task-all-1", [staffA]);
    // Hidden from staff A (project Q is team Y's), and staff B's own item.
    await assignInboxTask(directorX, "task-all-q", staffA);
    await assignInboxTask(directorX, "task-all-b", staffB);
    // A mention on an update that is a draft again: not the reader's to mark.
    await insertInboxUpdate("update-all-draft", INBOX_PROJECTS.p, directorX, "posted");
    const draftCommentId = await mentionOnUpdate(directorX, "update-all-draft", [staffA]);
    const draftMentionId = (await selectNotifications(staffA)).find((row) => row.comment_id === draftCommentId)?.id ?? "";
    expect(draftMentionId).not.toBe("");
    await env.DB.prepare("UPDATE project_update SET status = 'draft', posted_at = NULL WHERE id = ?")
      .bind("update-all-draft")
      .run();
    const ledgerBefore = await countLedgerRows();

    const first = await postReadAll(fixture.staffA);
    expect(first.status).toBe(200);
    expect(inboxMarkAllReadResponseSchema.parse(await first.json()).markedCount).toBe(3);
    expect(await unreadCount(fixture.staffA)).toBe(0);
    expect(await readAtOf(draftMentionId)).toBeNull();

    const rows = await selectNotifications();
    const unread = rows.filter((row) => row.read_at === null).map((row) => row.task_id ?? row.comment_id);
    expect(unread.sort()).toEqual([draftCommentId, "task-all-b", "task-all-q"].sort());

    const repeat = await postReadAll(fixture.staffA, "{}");
    expect(inboxMarkAllReadResponseSchema.parse(await repeat.json()).markedCount).toBe(0);
    expect(await countLedgerRows()).toEqual(ledgerBefore);
  });
});
