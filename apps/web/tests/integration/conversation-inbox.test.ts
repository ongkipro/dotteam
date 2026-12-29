import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import {
  conversationListResponseSchema,
  messageProgressResponseSchema,
  sendMessageResponseSchema,
  threadSubscriptionResponseSchema,
} from "@dotteam/shared/contracts/conversations";
import {
  inboxListResponseSchema,
  inboxMarkAllReadResponseSchema,
  inboxMarkReadResponseSchema,
  inboxUnreadCountResponseSchema,
} from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { inboxRowsQuery, unreadInboxCountQuery } from "../../src/lib/inbox/inbox-read";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { ROOMS, conversationApi, insertMessages, messagesPath, neutral404, readHistory, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import { GUARDED_WRITE, beforeBatch } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { run } from "../helpers/db-mutation-conversation-fixture";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-113 (AC-23, `HM-R1`, `HM-R2`, `HM-R4`): Inbox rows of messages, the two
// read positions, follow and mute, and the unread counts of the room list. The
// three kinds of state are separate, every refusal is compared over all rows
// of all tables, and races change the database right before one batch.

const LIST = "/api/v1/conversations";
const roomRead = (roomId: string) => `${LIST}/${roomId}/read`;
const threadRead = (rootId: string) => `/api/v1/messages/${rootId}/read`;
const subscription = (rootId: string) => `/api/v1/messages/${rootId}/subscription`;
const OFF = { HYBRID_MESSAGES: "saves,taskLinking,messageSearch" };
/** What a web session may see of the rooms alone. */
const SOURCES = { messages: true, process: false };
/** The first statement of a batch that writes personal state. */
const ROOM_PROGRESS = /^INSERT INTO "conversation_read_state"/;
const THREAD_STATE = /^INSERT INTO "thread_subscription"/;

let fixture: CoordinationApiFixture;
let director: CoordinationApiMember;
let staff: CoordinationApiMember;
let dual: CoordinationApiMember;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
  ({ deliveryDirector: director, deliveryStaff: staff, dualStaff: dual } = fixture);
}, 60_000);

/** Delivery: root 1, its replies 2 and 3, root 4 and its reply 5, all by Staff. Design: a root and its reply. Archived and closed: a root. */
beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM mutation_receipt"), env.DB.prepare("DELETE FROM outbox_event")]);
  await resetConversationRows(fixture);
  const designer = COORD_USERS.designStaff;
  await insertMessages([
    { id: "root", room: ROOMS.delivery, sequence: 1 },
    { id: "reply-1", room: ROOMS.delivery, sequence: 2, root: "root" },
    { id: "reply-2", room: ROOMS.delivery, sequence: 3, root: "root" },
    { id: "root-2", room: ROOMS.delivery, sequence: 4 },
    { id: "reply-3", room: ROOMS.delivery, sequence: 5, root: "root-2" },
    { id: "design-root", room: ROOMS.design, sequence: 1, sender: designer },
    { id: "design-reply", room: ROOMS.design, sequence: 2, root: "design-root", sender: designer },
    { id: "archived-root", room: ROOMS.archived, sequence: 1 },
    { id: "closed-root", room: ROOMS.closed, sequence: 1 },
    { id: "dm-root", room: ROOMS.dmStaff, sequence: 1 },
  ]);
});

const all = async <Row = Record<string, unknown>>(text: string, ...values: unknown[]) => (await env.DB.prepare(text).bind(...values).all<Row>()).results;

function post(member: CoordinationApiMember, path: string, body: unknown, overrides: Partial<Env> = {}, key?: string): Promise<Response> {
  return callWorker(path, {
    method: "POST",
    body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json", ...(key === undefined ? {} : { "Idempotency-Key": key }) },
    workerEnv: { ...env, ...overrides },
  });
}

async function ok<T>(response: Response, schema: { parse: (value: unknown) => T }, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(status);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return schema.parse(JSON.parse(text));
}

async function send(member: CoordinationApiMember, room: string, body: object, key: string = crypto.randomUUID(), overrides: Partial<Env> = {}): Promise<string> {
  return (await ok(await post(member, messagesPath(room), body, overrides, key), sendMessageResponseSchema, 201)).messageId;
}

const updates = async (member: CoordinationApiMember, overrides: Partial<Env> = {}) =>
  (await ok(await conversationApi(member, "/api/v1/inbox?tab=updates&limit=100", overrides), inboxListResponseSchema)).items;
/** The message items of the member, newest first. */
const messageItems = async (member: CoordinationApiMember, overrides: Partial<Env> = {}) =>
  (await updates(member, overrides)).filter((item) => "message" in item);
const unreadCount = async (member: CoordinationApiMember, overrides: Partial<Env> = {}) =>
  (await ok(await conversationApi(member, "/api/v1/inbox/unread-count", overrides), inboxUnreadCountResponseSchema)).unreadCount;
const alertRows = () => all<{ who: string; kind: string; message: string }>(
  "SELECT recipient_user_id AS who, kind, message_id AS message FROM notification WHERE message_id IS NOT NULL ORDER BY recipient_user_id, message_id",
);
const alertId = async (member: CoordinationApiMember) =>
  (await all<{ id: string }>("SELECT id FROM notification WHERE recipient_user_id = ? AND message_id IS NOT NULL", member.userId))[0]!.id;

async function listed(member: CoordinationApiMember, roomId: string) {
  const page = await ok(await conversationApi(member, LIST), conversationListResponseSchema);
  return page.items.find(({ id }) => id === roomId);
}
const unread = async (member: CoordinationApiMember, roomId: string) => (await listed(member, roomId))?.unread;

const progress = async (member: CoordinationApiMember, path: string, messageId: string) =>
  (await ok(await post(member, path, { messageId }), messageProgressResponseSchema)).lastReadSequence;
const choose = async (member: CoordinationApiMember, rootId: string, choice: string, expectedVersion: number) =>
  (await ok(await post(member, subscription(rootId), { choice, expectedVersion }), threadSubscriptionResponseSchema)).subscription;
const threadRows = () =>
  all("SELECT actor_id AS who, conversation_id AS room, root_id AS root, choice, version, last_read_sequence AS position FROM thread_subscription ORDER BY actor_id, root_id");
const roomRows = () => all("SELECT actor_id AS who, conversation_id AS room, last_read_sequence AS position FROM conversation_read_state ORDER BY actor_id, conversation_id");

/** Runs `act` and proves that no row of any table changed. */
async function withoutEffect<T>(act: () => Promise<T>): Promise<T> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

/** The real D1, but `change` commits right before a single statement that matches `pattern` runs. */
function beforeStatement(pattern: RegExp, change: () => Promise<unknown>): { DB: D1Database; fired: () => boolean } {
  let done = false;
  const late = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property === "bind") return (...values: unknown[]) => late(target.bind(...values));
        return async (...args: unknown[]) => {
          if (!done) {
            done = true;
            await change();
          }
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (text: string) => (pattern.test(text) ? late(target.prepare(text)) : target.prepare(text));
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { DB, fired: () => done };
}

const joinDelivery = (userId: string) => run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", COORD_TEAMS.delivery, userId);

describe("an Inbox item of a message", () => {
  it("names the room, the message and its author without the text, for a mention and for a followed reply", async () => {
    await choose(dual, "root", "follow", 0);
    const messageId = await send(staff, ROOMS.delivery, { text: "Confidential plan", rootId: "root", mentionUserIds: [director.userId] });
    const base = {
      id: expect.any(String) as string,
      actionRequired: false,
      readAt: null,
      createdAt: expect.stringMatching(/Z$/) as string,
      actor: { id: staff.userId, name: staff.name },
      conversation: { id: ROOMS.delivery, kind: "team", name: "Delivery channel" },
      message: { id: messageId, rootId: "root" },
      project: null,
      task: null,
      update: null,
      handover: null,
      blockerId: null,
      commentId: null,
      resolved: null,
    };
    expect(await messageItems(director)).toEqual([{ ...base, kind: "message_mentioned" }]);
    expect(await messageItems(dual)).toEqual([{ ...base, kind: "message_replied" }]);
    expect(await messageItems(staff)).toEqual([]);
    const action = await ok(await conversationApi(director, "/api/v1/inbox?tab=action"), inboxListResponseSchema);
    expect(action.items.filter((item) => "message" in item)).toEqual([]);
  });

  it("shows a discussion under the current name of its project, and a top-level message without a thread", async () => {
    const messageId = await send(staff, ROOMS.shared, { text: "Hello", mentionUserIds: [fixture.owner.userId] });
    await run("UPDATE project SET name = 'Renamed launch' WHERE id = ?", COORD_PROJECTS.shared);
    expect(await messageItems(fixture.owner)).toMatchObject([
      { conversation: { id: ROOMS.shared, kind: "project", name: "Renamed launch" }, message: { id: messageId, rootId: null }, project: null },
    ]);
  });

  it("is one per person and message: a mention wins over a reply, a mute stops only replies, a replay adds none", async () => {
    await choose(director, "root", "follow", 0);
    await choose(dual, "root", "mute", 0);
    const both = { text: "To the director", rootId: "root", mentionUserIds: [director.userId] };
    const first = await send(staff, ROOMS.delivery, both, "once");
    expect(await alertRows()).toEqual([{ who: director.userId, kind: "message_mentioned", message: first }]);
    expect(await withoutEffect(() => send(staff, ROOMS.delivery, both, "once"))).toBe(first);
    const second = await send(staff, ROOMS.delivery, { text: "To the muted", rootId: "root", mentionUserIds: [dual.userId] });
    expect(new Set(await alertRows())).toEqual(
      new Set([
        { who: director.userId, kind: "message_mentioned", message: first },
        { who: director.userId, kind: "message_replied", message: second },
        { who: dual.userId, kind: "message_mentioned", message: second },
      ]),
    );
  });

  it("tells the author of a post about replies, who follows their own thread unless they muted it", async () => {
    const root = await send(director, ROOMS.delivery, { text: "Question" });
    await send(staff, ROOMS.delivery, { text: "Answer", rootId: root });
    expect(await messageItems(director)).toMatchObject([{ kind: "message_replied", actor: { id: staff.userId }, message: { rootId: root } }]);
    await choose(director, root, "mute", 1);
    await send(director, ROOMS.delivery, { text: "More", rootId: root });
    await send(staff, ROOMS.delivery, { text: "Again", rootId: root });
    expect(await messageItems(director)).toHaveLength(1);
    expect((await threadRows()).filter(({ who }) => who === director.userId)).toMatchObject([{ root, choice: "mute", version: 2 }]);
  });

  it("makes the author of a reply follow the thread, also over a row that holds only progress, whose position stays", async () => {
    expect(await progress(director, threadRead("root"), "reply-1")).toBe(2);
    await send(director, ROOMS.delivery, { text: "One more question", rootId: "root" });
    const thread = { room: ROOMS.delivery, root: "root", choice: "follow", version: 1 };
    expect(await threadRows()).toEqual([{ who: director.userId, ...thread, position: 2 }]);
    const answer = await send(staff, ROOMS.delivery, { text: "Answer", rootId: "root" });
    expect(await messageItems(director)).toMatchObject([{ kind: "message_replied", message: { id: answer, rootId: "root" } }]);
    // Staff had no row at all.
    expect(new Set(await threadRows())).toEqual(
      new Set([{ who: director.userId, ...thread, position: 2 }, { who: staff.userId, ...thread, position: 0 }]),
    );
  });

  it("gives an ordinary post no Inbox row", async () => {
    await send(staff, ROOMS.delivery, { text: "For everyone" });
    expect(await alertRows()).toEqual([]);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 3, replies: 0 });
  });
});

describe("who sees an Inbox item", () => {
  /** One unread alert for `member` in the Delivery channel; the items and the count they have besides it. */
  async function alerted(member: CoordinationApiMember): Promise<{ id: string; others: number }> {
    const others = await unreadCount(member);
    await send(staff, ROOMS.delivery, { text: "Look", mentionUserIds: [member.userId] });
    expect(await messageItems(member)).toHaveLength(1);
    expect(await unreadCount(member)).toBe(others + 1);
    return { id: await alertId(member), others };
  }
  const isRead = async (id: string) => (await all<{ read_at: string | null }>("SELECT read_at FROM notification WHERE id = ?", id))[0]?.read_at !== null;

  it("drops it from the list, the count, mark-read and read-all when the recipient leaves the team, and brings it back unread", async () => {
    const { id, others } = await alerted(director);
    await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
    expect(await messageItems(director)).toEqual([]);
    expect(await unreadCount(director)).toBe(others);
    const hidden = await withoutEffect(async () => neutral404(await post(director, `/api/v1/inbox/${id}/read`, {})));
    expect(hidden).toEqual(await neutral404(await post(director, "/api/v1/inbox/absent/read", {})));
    expect((await ok(await post(director, "/api/v1/inbox/read-all", {}), inboxMarkAllReadResponseSchema)).markedCount).toBe(others);
    expect(await isRead(id)).toBe(false);
    await joinDelivery(director.userId);
    expect(await messageItems(director)).toMatchObject([{ id, readAt: null }]);
  });

  it("shows an owner who left the team nothing: no item, no count, no room unread count", async () => {
    const { owner } = fixture;
    await joinDelivery(owner.userId);
    const { id, others } = await alerted(owner);
    expect(await unread(owner, ROOMS.delivery)).toEqual({ messages: 3, replies: 0 });
    await removeTeamMembership(COORD_TEAMS.delivery, owner.userId);
    expect(await messageItems(owner)).toEqual([]);
    expect(await unreadCount(owner)).toBe(others);
    expect(await listed(owner, ROOMS.delivery)).toMatchObject({ access: "oversight", preview: null, unread: null });
    await withoutEffect(async () => {
      await expectApiError(await post(owner, `/api/v1/inbox/${id}/read`, {}), 404, "NOT_FOUND");
    });
    await post(owner, "/api/v1/inbox/read-all", {});
    expect(await isRead(id)).toBe(false);
  });

  it("alerts no owner outside the team, not even one who followed while in it", async () => {
    const { owner } = fixture;
    await joinDelivery(owner.userId);
    await choose(owner, "root", "follow", 0);
    await removeTeamMembership(COORD_TEAMS.delivery, owner.userId);
    await send(staff, ROOMS.delivery, { text: "Reply", rootId: "root" });
    expect(await alertRows()).toEqual([]);
  });

  it("follows the project for a discussion", async () => {
    await send(staff, ROOMS.shared, { text: "Look", mentionUserIds: [director.userId] });
    expect(await messageItems(director)).toHaveLength(1);
    const id = await alertId(director);
    expect(await unreadCount(director)).toBe((await unreadCount(director, OFF)) + 1);
    await run("DELETE FROM project_team WHERE project_id = ? AND team_id = ?", COORD_PROJECTS.shared, COORD_TEAMS.delivery);
    expect(await messageItems(director)).toEqual([]);
    const others = await unreadCount(director, OFF);
    expect(await unreadCount(director)).toBe(others);
    await withoutEffect(async () => neutral404(await post(director, `/api/v1/inbox/${id}/read`, {})));
    expect((await ok(await post(director, "/api/v1/inbox/read-all", {}), inboxMarkAllReadResponseSchema)).markedCount).toBe(others);
    expect(await isRead(id)).toBe(false);
  });

  it("writes no row for a follower who leaves or is suspended right before the send commits", async () => {
    await choose(director, "root", "follow", 0);
    await choose(dual, "root", "follow", 0);
    const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
      await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
      await setMemberStatus(dual.userId, "suspended");
    });
    await send(staff, ROOMS.delivery, { text: "Reply", rootId: "root" }, "raced", { DB });
    expect(fired()).toBe(true);
    expect(await alertRows()).toEqual([]);
  });

  it("decides membership again in the statement that marks read, after the request was judged", async () => {
    const { id } = await alerted(director);
    for (const path of [`/api/v1/inbox/${id}/read`, "/api/v1/inbox/read-all"]) {
      const { DB, fired } = beforeStatement(/^update "notification"/i, () => removeTeamMembership(COORD_TEAMS.delivery, director.userId));
      const response = await post(director, path, {}, { DB });
      expect([path, fired(), response.status]).toEqual([path, true, path.endsWith("read-all") ? 200 : 404]);
      expect(await isRead(id)).toBe(false);
      await joinDelivery(director.userId);
    }
  });

  it("decides membership again in the statements that list and count, after the request was judged", async () => {
    const { others } = await alerted(director);
    for (const [read, expected] of [[messageItems, []], [unreadCount, others]] as const) {
      const { DB, fired } = beforeStatement(/^select .*from "notification"/is, () => removeTeamMembership(COORD_TEAMS.delivery, director.userId));
      expect([await read(director, { DB }), fired()]).toEqual([expected, true]);
      await joinDelivery(director.userId);
    }
  });

  it("shows and counts none without `rooms`, and marks none read", async () => {
    const { id, others } = await alerted(director);
    expect(await messageItems(director, OFF)).toEqual([]);
    expect(await unreadCount(director, OFF)).toBe(others);
    await withoutEffect(async () => {
      await expectApiError(await post(director, `/api/v1/inbox/${id}/read`, {}, OFF), 404, "NOT_FOUND");
    });
    expect((await ok(await post(director, "/api/v1/inbox/read-all", {}, OFF), inboxMarkAllReadResponseSchema)).markedCount).toBe(others);
    expect(await isRead(id)).toBe(false);
    expect(await unreadCount(director)).toBe(1);
  });

  it("never shows one to a personal token, which gets the answer it got before the message", async () => {
    const { token } = await insertPat({ userId: director.userId });
    const read = async () => {
      const answers = [];
      for (const path of ["/api/v1/inbox?tab=updates", "/api/v1/inbox?tab=action", "/api/v1/inbox/unread-count"]) {
        const response = await patApi(token, path);
        expect(response.status, path).toBe(200);
        answers.push(await response.json());
      }
      return answers;
    };
    const before = await read();
    const { id } = await alerted(director);
    expect(await read()).toEqual(before);
    // Using a token stamps `last_used_at`; nothing else may change.
    const rows = async () => ({ ...(await everyRow()), personal_access_token: [] });
    const state = await rows();
    for (const [path, body] of [
      [`/api/v1/inbox/${id}/read`, {}],
      ["/api/v1/inbox/read-all", {}],
      [roomRead(ROOMS.delivery), { messageId: "root" }],
      [threadRead("root"), { messageId: "reply-1" }],
      [subscription("root"), { choice: "follow", expectedVersion: 0 }],
    ] as const) {
      await expectApiError(await patApi(token, path, { method: "POST", body }), 403, "FORBIDDEN");
    }
    expect(await rows()).toEqual(state);
  });
});

describe("the Messages filter of the Inbox", () => {
  const page = async (member: CoordinationApiMember, query: string, overrides: Partial<Env> = {}) =>
    ok(await conversationApi(member, `/api/v1/inbox?tab=updates&filter=messages${query}`, overrides), inboxListResponseSchema);

  /**
   * Seven mentions of one person: five in the channel, and before and after
   * them one in the discussion of the shared project. Four other updates stand
   * between and around them, so a filter applied after the page leaves gaps.
   * Newest first by `index`; the messages 2 and 3 share a time.
   */
  async function alerts(member: CoordinationApiMember = director): Promise<{ channel: string[]; discussion: string[] }> {
    const mention = (room: string, index: number) => send(staff, room, { text: `Look ${index}`, mentionUserIds: [member.userId] });
    const channel: string[] = [];
    const discussion: string[] = [];
    for (let index = 0; index < 5; index += 1) channel.push(await mention(ROOMS.delivery, index));
    for (let index = 5; index < 7; index += 1) discussion.push(await mention(ROOMS.shared, index));
    const at = (minute: number) => `2026-12-20T08:${String(minute).padStart(2, "0")}:00Z`;
    for (const [index, minute] of [50, 40, 30, 30, 20, 10, 5].entries()) {
      const id = [discussion[0]!, ...channel, discussion[1]!][index]!;
      await run("UPDATE notification SET created_at = ? WHERE recipient_user_id = ? AND message_id = ?", at(minute), member.userId, id);
    }
    for (const [index, minute] of [55, 45, 25, 1].entries()) {
      await run(
        `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, actor_user_id, dedup_key, created_at)
         VALUES (?, ?, 'mentioned', 0, ?, ?, ?, ?)`,
        `other-${index}`,
        member.userId,
        COORD_PROJECTS.shared,
        staff.userId,
        `other-${index}`,
        at(minute),
      );
    }
    return { channel, discussion };
  }

  it("fills every page with message items, past the first page, without gap or repeat", async () => {
    const { channel, discussion } = await alerts();
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const next = await page(director, `&limit=3${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      sizes.push(next.items.length);
      seen.push(...next.items.map((item) => ("message" in item ? item.message.id : `project item ${item.id}`)));
      cursor = next.nextCursor;
    } while (cursor !== null);
    expect(sizes).toEqual([3, 3, 1]);
    // The two that share a time come by their ids.
    const tied = [channel[1]!, channel[2]!];
    expect(seen.toSpliced(2, 2, ...seen.slice(2, 4).toSorted())).toEqual([discussion[0], channel[0], ...tied.toSorted(), channel[3], channel[4], discussion[1]]);
    // Without the filter the same tab has the other items too, where they belong.
    const everything = (await updates(director)).map((item) => ("message" in item ? "message" : item.id));
    expect(everything).toEqual(["other-0", "message", "other-1", "message", "message", "message", "other-2", "message", "message", "message", "other-3"]);
  });

  it("shows on a later page only what the person may read by then", async () => {
    // A member of both teams of the shared project, who still sees it after losing one.
    const { channel, discussion } = await alerts(dual);
    const idsOf = ({ items }: Awaited<ReturnType<typeof page>>) => items.map((item) => ("message" in item ? item.message.id : item.id));
    const first = await page(dual, "&limit=2");
    expect(idsOf(first)).toEqual([discussion[0], channel[0]]);
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    expect(idsOf(await page(dual, `&limit=100&cursor=${encodeURIComponent(first.nextCursor!)}`))).toEqual([discussion[1]]);
    expect(idsOf(await page(dual, "&limit=100"))).toEqual(discussion);
  });

  it("counts unread messages on the Updates tab only, and only those the person may read now", async () => {
    const counts = async () => {
      const { unreadCount, byTab } = await ok(await conversationApi(dual, "/api/v1/inbox/unread-count"), inboxUnreadCountResponseSchema);
      expect(unreadCount).toBe(byTab.action + byTab.updates);
      return byTab;
    };
    const before = await counts();
    const { channel } = await alerts(dual);
    expect(await counts()).toEqual({ action: before.action, updates: before.updates + 11 });
    const [{ id }] = await all<{ id: string }>("SELECT id FROM notification WHERE recipient_user_id = ? AND message_id = ?", dual.userId, channel[0]!) as [{ id: string }];
    await ok(await post(dual, `/api/v1/inbox/${id}/read`, {}), inboxMarkReadResponseSchema);
    expect(await counts()).toEqual({ action: before.action, updates: before.updates + 10 });
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    expect(await counts()).toEqual({ action: before.action, updates: before.updates + 6 });
  });

  it("has nothing without `rooms`, for a personal token and on the other tab", async () => {
    await alerts();
    expect((await page(director, "", OFF)).items).toEqual([]);
    const { token } = await insertPat({ userId: director.userId });
    const answer = await patApi(token, "/api/v1/inbox?tab=updates&filter=messages");
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true, items: [], nextCursor: null });
    const action = await ok(await conversationApi(director, "/api/v1/inbox?tab=action&filter=messages"), inboxListResponseSchema);
    expect(action.items).toEqual([]);
  });

  it("takes no cursor of the list without it, and gives none to that list", async () => {
    await alerts();
    const filtered = (await page(director, "&limit=2")).nextCursor!;
    const plain = (await ok(await conversationApi(director, "/api/v1/inbox?tab=updates&limit=2"), inboxListResponseSchema)).nextCursor!;
    const refused = { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } };
    for (const [query, cursor] of [["", filtered], ["&filter=messages", plain]] as const) {
      const response = await conversationApi(director, `/api/v1/inbox?tab=updates${query}&cursor=${encodeURIComponent(cursor)}`);
      await expectApiError(response, 422, "VALIDATION_FAILED", refused);
    }
  });
});

describe("the three kinds of state", () => {
  it("stay apart: Inbox read, read-all and the room position leave the thread position alone, and the thread leaves them alone", async () => {
    await choose(director, "root", "follow", 0);
    await progress(director, threadRead("root"), "reply-1");
    await send(staff, ROOMS.delivery, { text: "One", rootId: "root" });
    await send(staff, ROOMS.delivery, { text: "Two", mentionUserIds: [director.userId] });
    const thread = await all("SELECT * FROM thread_subscription WHERE actor_id = ?", director.userId);
    expect(thread).toMatchObject([{ root_id: "root", last_read_sequence: 2, choice: "follow", version: 1 }]);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 3, replies: 2 });

    const [newest] = await messageItems(director);
    const read = await ok(await post(director, `/api/v1/inbox/${newest!.id}/read`, {}), inboxMarkReadResponseSchema);
    expect((await ok(await post(director, `/api/v1/inbox/${newest!.id}/read`, {}), inboxMarkReadResponseSchema)).readAt).toBe(read.readAt);
    expect((await messageItems(director)).map(({ readAt }) => readAt === null).sort()).toEqual([false, true]);
    await ok(await post(director, "/api/v1/inbox/read-all", {}), inboxMarkAllReadResponseSchema);
    expect(await unreadCount(director)).toBe(0);
    expect(await roomRows()).toEqual([]);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 3, replies: 2 });

    expect(await progress(director, roomRead(ROOMS.delivery), "root-2")).toBe(4);
    expect(await all("SELECT * FROM thread_subscription WHERE actor_id = ?", director.userId)).toEqual(thread);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 1, replies: 2 });

    await send(staff, ROOMS.delivery, { text: "Three", mentionUserIds: [director.userId] });
    const count = await unreadCount(director);
    expect(await progress(director, threadRead("root"), "reply-2")).toBe(3);
    expect(await roomRows()).toEqual([{ who: director.userId, room: ROOMS.delivery, position: 4 }]);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 2, replies: 1 });
    expect(await unreadCount(director)).toBe(count);
  });

  it("are written without audit row, receipt or event", async () => {
    const before = await everyRow();
    await progress(director, roomRead(ROOMS.delivery), "root");
    await progress(director, threadRead("root"), "reply-1");
    await choose(director, "root", "mute", 0);
    const after = await everyRow();
    expect({ ...after, conversation_read_state: [], thread_subscription: [] }).toEqual({ ...before, conversation_read_state: [], thread_subscription: [] });
  });
});

describe("the unread count of a room", () => {
  it("counts what others wrote after the actor's own positions, replies only in followed threads", async () => {
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 2, replies: 0 });
    // Every message of the room is by Staff.
    expect(await unread(staff, ROOMS.delivery)).toEqual({ messages: 0, replies: 0 });
    await progress(director, threadRead("root-2"), "root-2");
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 2, replies: 0 });
    await choose(director, "root", "follow", 0);
    await choose(director, "root-2", "mute", 0);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 2, replies: 2 });
    await insertMessages([{ id: "own", room: ROOMS.delivery, sequence: 6, root: "root", sender: director.userId }]);
    await progress(director, roomRead(ROOMS.delivery), "root");
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 1, replies: 2 });
    // Another person and another room keep their own.
    expect(await unread(dual, ROOMS.delivery)).toEqual({ messages: 2, replies: 0 });
    expect(await unread(dual, ROOMS.design)).toEqual({ messages: 1, replies: 0 });
    expect(await unread(fixture.designStaff, ROOMS.design)).toEqual({ messages: 0, replies: 0 });
  });
});

describe("the unread count of a thread", () => {
  const threadOf = async (member: CoordinationApiMember, rootId: string) =>
    (await readHistory(member, ROOMS.delivery, `?rootId=${rootId}`)).thread;

  it("is its own, while the room counts all followed threads", async () => {
    await choose(director, "root", "follow", 0);
    await choose(director, "root-2", "follow", 0);
    // An own reply and a message of the room are no unread replies.
    await insertMessages([
      { id: "own", room: ROOMS.delivery, sequence: 6, root: "root", sender: director.userId },
      { id: "root-3", room: ROOMS.delivery, sequence: 7 },
    ]);
    expect((await threadOf(director, "root"))?.unreadReplies).toBe(2);
    expect((await threadOf(director, "root-2"))?.unreadReplies).toBe(1);
    // Of the whole thread, however few replies the page has.
    const page = await readHistory(director, ROOMS.delivery, "?rootId=root&limit=1");
    expect([page.items.length, page.thread?.unreadReplies]).toEqual([1, 2]);
    expect(await unread(director, ROOMS.delivery)).toEqual({ messages: 3, replies: 3 });
    await progress(director, threadRead("root"), "reply-1");
    expect((await threadOf(director, "root"))?.unreadReplies).toBe(1);
    await progress(director, threadRead("root"), "own");
    expect((await threadOf(director, "root"))?.unreadReplies).toBe(0);
    expect((await threadOf(director, "root-2"))?.unreadReplies).toBe(1);
  });

  it("is 0 while the thread is not followed, and null only under oversight", async () => {
    expect(await threadOf(director, "root")).toMatchObject({ subscription: { choice: null }, unreadReplies: 0 });
    // A position without a choice counts nothing either.
    await progress(director, threadRead("root"), "root");
    expect(await threadOf(director, "root")).toMatchObject({ subscription: { choice: null }, unreadReplies: 0 });
    await choose(director, "root", "mute", 0);
    expect(await threadOf(director, "root")).toMatchObject({ subscription: { choice: "mute" }, unreadReplies: 0 });
    expect(await threadOf(fixture.owner, "root")).toMatchObject({ subscription: null, unreadReplies: null });
  });
});

describe("read progress", () => {
  it("moves the room position forward only, whichever device reports last", async () => {
    const path = roomRead(ROOMS.delivery);
    expect(await progress(director, path, "root")).toBe(1);
    expect(await progress(director, path, "root-2")).toBe(4);
    // An old time, so a report that moves nothing cannot hide a new one in the same second.
    await run("UPDATE conversation_read_state SET updated_at = '2026-01-01T00:00:00Z'");
    await withoutEffect(async () => {
      expect(await progress(director, path, "root")).toBe(4);
      expect(await progress(director, path, "root-2")).toBe(4);
    });
    // A stale device whose write lands after a newer one.
    const { DB, fired } = beforeBatch(ROOM_PROGRESS, () => progress(director, path, "reply-3"));
    const late = await ok(await post(director, path, { messageId: "root" }, { DB }), messageProgressResponseSchema);
    expect([fired(), late.lastReadSequence]).toEqual([true, 5]);
    expect(await roomRows()).toEqual([{ who: director.userId, room: ROOMS.delivery, position: 5 }]);
  });

  it("moves the thread position forward only, and starts no follow", async () => {
    const path = threadRead("root");
    expect(await progress(director, path, "root")).toBe(1);
    expect(await progress(director, path, "reply-2")).toBe(3);
    await run("UPDATE thread_subscription SET updated_at = '2026-01-01T00:00:00Z'");
    await withoutEffect(async () => {
      expect(await progress(director, path, "reply-1")).toBe(3);
    });
    expect(await threadRows()).toEqual([{ who: director.userId, room: ROOMS.delivery, root: "root", choice: null, version: 0, position: 3 }]);
    await insertMessages([{ id: "reply-4", room: ROOMS.delivery, sequence: 6, root: "root" }]);
    const { DB, fired } = beforeBatch(THREAD_STATE, () => progress(director, path, "reply-4"));
    const late = await ok(await post(director, path, { messageId: "root" }, { DB }), messageProgressResponseSchema);
    expect([fired(), late.lastReadSequence]).toEqual([true, 6]);
    await send(staff, ROOMS.delivery, { text: "Reply", rootId: "root" });
    expect(await alertRows()).toEqual([]);
  });

  it("answers 404 for a message of another room or thread and writes nothing", async () => {
    await withoutEffect(async () => {
      const absent = await neutral404(await post(dual, roomRead("absent"), { messageId: "root" }));
      for (const [member, path, messageId] of [
        // Dual Staff is a member of both rooms.
        [dual, roomRead(ROOMS.delivery), "design-root"],
        [dual, roomRead(ROOMS.delivery), "absent"],
        [dual, threadRead("root"), "reply-3"],
        [dual, threadRead("root"), "root-2"],
        [dual, threadRead("root"), "design-reply"],
        [dual, threadRead("root"), "absent"],
        // A reply is no thread.
        [dual, threadRead("reply-1"), "reply-1"],
        [dual, threadRead("absent"), "absent"],
        // Rooms the actor is no member of, and a direct message.
        [director, roomRead(ROOMS.design), "design-root"],
        [director, threadRead("design-root"), "design-reply"],
        [staff, roomRead(ROOMS.dmStaff), "dm-root"],
        [staff, threadRead("dm-root"), "dm-root"],
        // The discussion of a project the actor does not see.
        [fixture.opsStaff, roomRead(ROOMS.closed), "closed-root"],
        [fixture.opsStaff, threadRead("closed-root"), "closed-root"],
      ] as const) {
        expect(await neutral404(await post(member, path, { messageId })), `${path} ${messageId}`).toEqual(absent);
      }
    });
  });

  it("refuses a request without exactly one message id with 422, before the room", async () => {
    await withoutEffect(async () => {
      for (const path of [roomRead("absent"), threadRead("absent")]) {
        for (const [body, field] of [
          [{}, "messageId"],
          [{ messageId: "root", sequence: 9 }, "sequence"],
          [{ messageId: 4 }, "messageId"],
          [{ messageId: "x".repeat(129) }, "messageId"],
          ["not json", "body"],
        ] as const) {
          await expectApiError(await post(director, path, body), 422, "VALIDATION_FAILED", { fieldErrors: { [field]: [expect.any(String) as string] } });
        }
      }
    });
  });
});

describe("follow and mute", () => {
  it("takes 0 for the first choice, also after thread progress, and the last version after it", async () => {
    await progress(director, threadRead("root"), "reply-1");
    expect(await choose(director, "root", "follow", 0)).toEqual({ choice: "follow", version: 1 });
    expect(await choose(dual, "root", "mute", 0)).toEqual({ choice: "mute", version: 1 });
    expect(await progress(director, threadRead("root"), "reply-2")).toBe(3);
    expect((await readHistory(director, ROOMS.delivery, "?rootId=root")).thread?.subscription).toEqual({ choice: "follow", version: 1 });
    expect(await choose(director, "root", "mute", 1)).toEqual({ choice: "mute", version: 2 });
    expect(await threadRows()).toEqual(
      [
        { who: director.userId, room: ROOMS.delivery, root: "root", choice: "mute", version: 2, position: 3 },
        { who: dual.userId, room: ROOMS.delivery, root: "root", choice: "mute", version: 1, position: 0 },
      ].sort((left, right) => (left.who < right.who ? -1 : 1)),
    );
  });

  it("refuses a stale version with 409 and writes nothing", async () => {
    await withoutEffect(async () => {
      // Neither no row nor a row of progress has a version to name.
      await expectApiError(await post(director, subscription("root"), { choice: "follow", expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    });
    await progress(director, threadRead("root"), "root");
    await withoutEffect(async () => {
      await expectApiError(await post(director, subscription("root"), { choice: "follow", expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    });
    await choose(director, "root", "follow", 0);
    await choose(director, "root", "mute", 1);
    await withoutEffect(async () => {
      for (const expectedVersion of [0, 1, 3]) {
        await expectApiError(await post(director, subscription("root"), { choice: "follow", expectedVersion }), 409, "VERSION_CONFLICT");
      }
    });
  });

  it("lets one of two first choices win", async () => {
    const { DB, fired } = beforeBatch(THREAD_STATE, () => choose(director, "root", "mute", 0));
    await expectApiError(await post(director, subscription("root"), { choice: "follow", expectedVersion: 0 }, { DB }), 409, "VERSION_CONFLICT");
    expect(fired()).toBe(true);
    expect(await threadRows()).toMatchObject([{ choice: "mute", version: 1 }]);
  });

  it("answers 404 for a reply, a root outside the actor's rooms and nothing alike, before the version", async () => {
    await withoutEffect(async () => {
      const absent = await neutral404(await post(director, subscription("absent"), { choice: "follow", expectedVersion: 0 }));
      for (const [member, rootId] of [
        [director, "reply-1"],
        [director, "design-root"],
        [fixture.opsStaff, "root"],
        [fixture.opsStaff, "closed-root"],
        [fixture.owner, "root"],
        [fixture.owner, "archived-root"],
        [staff, "dm-root"],
      ] as const) {
        for (const expectedVersion of [0, 5]) {
          expect(await neutral404(await post(member, subscription(rootId), { choice: "follow", expectedVersion })), rootId).toEqual(absent);
        }
      }
    });
  });

  it("refuses an unknown field or choice and a missing or negative version with 422, before the message", async () => {
    await withoutEffect(async () => {
      for (const [body, field] of [
        [{ choice: "follow" }, "expectedVersion"],
        [{ choice: "follow", expectedVersion: -1 }, "expectedVersion"],
        [{ choice: "none", expectedVersion: 0 }, "choice"],
        [{ choice: "follow", expectedVersion: 0, conversationId: ROOMS.delivery }, "conversationId"],
        ["not json", "body"],
      ] as const) {
        await expectApiError(await post(director, subscription("absent"), body), 422, "VALIDATION_FAILED", { fieldErrors: { [field]: [expect.any(String) as string] } });
      }
    });
  });
});

describe("access to the personal state", () => {
  const requests = [
    [roomRead(ROOMS.delivery), { messageId: "root" }],
    [threadRead("root"), { messageId: "reply-1" }],
    [subscription("root"), { choice: "follow", expectedVersion: 0 }],
  ] as const;

  it("is closed to the owner under oversight, whose reading moves nothing", async () => {
    const { owner } = fixture;
    await readHistory(owner, ROOMS.delivery);
    await readHistory(owner, ROOMS.delivery, "?rootId=root");
    expect([await roomRows(), await threadRows()]).toEqual([[], []]);
    await withoutEffect(async () => {
      const [room, thread, choice] = requests;
      // The room of the path is readable, so taking part is refused; naming a message is a 404.
      await expectApiError(await post(owner, ...room), 403, "FORBIDDEN");
      await expectApiError(await post(owner, room[0], { messageId: "design-root" }), 403, "FORBIDDEN");
      await expectApiError(await post(owner, ...thread), 404, "NOT_FOUND");
      await expectApiError(await post(owner, ...choice), 404, "NOT_FOUND");
    });
    await joinDelivery(owner.userId);
    for (const [path, body] of requests) {
      expect((await post(owner, path, body)).status, path).toBe(200);
    }
  });

  it("stays open in an archived channel and in the discussion of a closed project", async () => {
    for (const [room, root] of [[ROOMS.archived, "archived-root"], [ROOMS.closed, "closed-root"]] as const) {
      expect(await progress(director, roomRead(room), root)).toBe(1);
      expect(await progress(director, threadRead(root), root)).toBe(1);
      expect(await choose(director, root, "mute", 0)).toEqual({ choice: "mute", version: 1 });
      expect(await unread(director, room)).toEqual({ messages: 0, replies: 0 });
    }
  });

  it("ends in the statement itself when the member leaves right before it", async () => {
    for (const [path, body] of requests) {
      let before: unknown;
      const { DB, fired } = beforeBatch(path === roomRead(ROOMS.delivery) ? ROOM_PROGRESS : THREAD_STATE, async () => {
        await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
        before = await everyRow();
      });
      const response = await post(director, path, body, { DB });
      expect([path, fired()]).toEqual([path, true]);
      await expectApiError(response, 404, "NOT_FOUND");
      expect(await everyRow()).toEqual(before);
      await joinDelivery(director.userId);
    }
  });

  it("answers 401 without a session and 403 to a personal token before the flag and the request", async () => {
    const { token } = await insertPat({ userId: director.userId });
    // Using a token stamps `last_used_at`; nothing else may change.
    const rows = async () => ({ ...(await everyRow()), personal_access_token: [] });
    const before = await rows();
    for (const [path, valid] of requests) {
      for (const HYBRID_MESSAGES of [env.HYBRID_MESSAGES, ""]) {
        for (const body of [valid, { unknown: 1 }]) {
          const call = (headers: Record<string, string>) =>
            callWorker(path, { method: "POST", body, headers: { ...headers, "Content-Type": "application/json" }, workerEnv: { ...env, HYBRID_MESSAGES } });
          await expectApiError(await call({ Origin: AUTH_ORIGIN }), 401, "AUTH_REQUIRED");
          await expectApiError(await call({ Authorization: `Bearer ${token}` }), 403, "FORBIDDEN");
        }
      }
    }
    expect(await rows()).toEqual(before);
  });

  it("answers 404 without `rooms`, before the request is judged", async () => {
    await withoutEffect(async () => {
      for (const [path, body] of requests) {
        for (const HYBRID_MESSAGES of ["", OFF.HYBRID_MESSAGES]) {
          for (const request of [body, { unknown: 1 }]) {
            await expectApiError(await post(director, path, request, { HYBRID_MESSAGES }), 404, "NOT_FOUND");
          }
        }
      }
    });
  });
});

describe("offboarding and restore", () => {
  /** Replaces every row of the database with those of `snapshot`, as `conversation-api-oversight.test.ts` does. */
  async function restore(snapshot: Awaited<ReturnType<typeof everyRow>>): Promise<void> {
    const tables = Object.entries(snapshot).filter(([name]) => name !== "R2 objects");
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = on"),
      ...tables.map(([table]) => env.DB.prepare(`DELETE FROM "${table}"`)),
      ...tables.flatMap(([table, rows]) =>
        (rows as Record<string, unknown>[]).map((row) =>
          env.DB.prepare(
            `INSERT INTO "${table}" (${Object.keys(row).map((column) => `"${column}"`).join()}) VALUES (${Object.keys(row).map(() => "?").join()})`,
          ).bind(...Object.values(row)),
        ),
      ),
    ]);
  }

  it("send and Inbox stay denied once the revocation is applied to the restored snapshot", async () => {
    await choose(director, "root", "follow", 0);
    await send(staff, ROOMS.delivery, { text: "Before", mentionUserIds: [director.userId] });
    const id = await alertId(director);
    const snapshot = await everyRow();
    await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
    await restore(snapshot);
    expect(await everyRow()).toEqual(snapshot);
    // Why traffic stays closed until then.
    expect(await messageItems(director)).toHaveLength(1);

    await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
    const others = (await updates(director)).filter(({ readAt }) => readAt === null).length;
    expect(await messageItems(director)).toEqual([]);
    const action = await ok(await conversationApi(director, "/api/v1/inbox?tab=action&limit=100"), inboxListResponseSchema);
    expect(await unreadCount(director)).toBe(others + action.items.filter(({ readAt }) => readAt === null).length);
    await withoutEffect(async () => {
      await expectApiError(await post(director, `/api/v1/inbox/${id}/read`, {}), 404, "NOT_FOUND");
      await expectApiError(await post(director, messagesPath(ROOMS.delivery), { text: "After" }, {}, "after"), 404, "NOT_FOUND");
      await expectApiError(await post(director, subscription("root"), { choice: "mute", expectedVersion: 1 }), 404, "NOT_FOUND");
    });
    await send(staff, ROOMS.delivery, { text: "Reply", rootId: "root" });
    expect((await alertRows()).filter(({ who }) => who === director.userId)).toHaveLength(1);
  });
});

it("reads the Inbox with messages through the recipient index", async () => {
  const db = createDb(env.DB);
  const scope = { userId: director.userId, role: "director" as const, teamIds: [COORD_TEAMS.delivery] };
  for (const query of [inboxRowsQuery(db, scope, "updates", { after: null, fetchLimit: 51 }, SOURCES), inboxRowsQuery(db, scope, "updates", { after: null, fetchLimit: 51 }, SOURCES, "messages"), unreadInboxCountQuery(db, scope, SOURCES)]) {
    const { sql, params } = query.toSQL();
    const plan = (await all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)).map(({ detail }) => detail);
    expect(plan.some((detail) => /^SEARCH notification USING INDEX notification_recipient_user_id_\w+ \(recipient_user_id=\?/.test(detail))).toBe(true);
    // `inbox_listed` is the short JSON list of approver roles of one step (TASK-198), not a table.
    expect(plan.filter((detail) => /^SCAN (?!CONSTANT ROW|inbox_listed VIRTUAL TABLE)/.test(detail))).toEqual([]);
  }
});
