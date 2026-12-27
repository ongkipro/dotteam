import type { MessageHistoryResponse } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { messageHistorySql } from "../../src/lib/conversations/message-read";
import { conversationPageSql } from "../../src/lib/conversations/room-read";
import { ROOMS, conversationApi, insertMessages, messagesPath, neutral404, readHistory, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import { COORD_USERS, type CoordinationApiFixture } from "../helpers/coordination-fixture";

// TASK-112 windows of a room and of a thread (AC-21, `HM-L1-04`, `HM-R3`).

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  fixture = await setupConversationFixture();
}, 60_000);

/** Roots `m1`..`m5` with two replies to `m2` between them, and one root in another channel. */
beforeEach(async () => {
  await resetConversationRows(fixture);
  await insertMessages([
    { id: "m1", room: ROOMS.delivery, sequence: 1 },
    { id: "m2", room: ROOMS.delivery, sequence: 2 },
    { id: "r1", room: ROOMS.delivery, sequence: 3, root: "m2" },
    { id: "m3", room: ROOMS.delivery, sequence: 4 },
    { id: "r2", room: ROOMS.delivery, sequence: 5, root: "m2" },
    { id: "m4", room: ROOMS.delivery, sequence: 6 },
    { id: "m5", room: ROOMS.delivery, sequence: 7 },
    { id: "other", room: ROOMS.shared, sequence: 1 },
  ]);
});

const ids = ({ items }: MessageHistoryResponse) => items.map(({ id }) => id);
const read = (query = "") => readHistory(fixture.deliveryStaff, ROOMS.delivery, query);

/** Items and cursors of a window: `older < ids > newer`. */
const shape = (window: MessageHistoryResponse) => `${window.olderCursor ?? "-"} < ${ids(window).join(" ")} > ${window.newerCursor ?? "-"}`;

describe("a window of a room", () => {
  it("returns top-level messages, oldest first, with text, mentions and reply counts", async () => {
    await env.DB.batch(
      [COORD_USERS.dualStaff, COORD_USERS.deliveryDirector].map((userId) =>
        env.DB.prepare("INSERT INTO message_mention (message_id, user_id) VALUES ('m2', ?)").bind(userId),
      ),
    );
    const window = await read();
    expect(shape(window)).toBe("- < m1 m2 m3 m4 m5 > -");
    expect(window.items[1]).toEqual({
      id: "m2",
      sequence: 2,
      rootId: null,
      sender: { id: COORD_USERS.deliveryStaff, name: fixture.deliveryStaff.name },
      text: "Text of m2",
      mentions: [
        { id: COORD_USERS.deliveryDirector, name: fixture.deliveryDirector.name },
        { id: COORD_USERS.dualStaff, name: fixture.dualStaff.name },
      ],
      createdAt: "2026-12-02T03:00:00Z",
      replyCount: 2,
      tasks: [],
      saved: false,
    });
    expect(window.items.map(({ replyCount }) => replyCount)).toEqual([0, 2, 0, 0, 0]);
    expect(window.highWater).toEqual({ messageId: "m5", sequence: 7 });
    expect(window.thread).toBeNull();
  });

  it.each([
    ["?limit=2", "m4 < m4 m5 > -"],
    ["?limit=5", "- < m1 m2 m3 m4 m5 > -"],
    ["?limit=2&before=m4", "m2 < m2 m3 > m3"],
    ["?limit=2&before=m3", "- < m1 m2 > m2"],
    ["?before=m1", "- <  > m1"],
    ["?limit=2&after=m1", "m2 < m2 m3 > m3"],
    ["?limit=2&after=m3", "m4 < m4 m5 > -"],
    ["?after=m5", "m5 <  > -"],
    ["?limit=3&around=m3", "m2 < m2 m3 m4 > m4"],
    ["?limit=2&around=m3", "m3 < m3 m4 > m4"],
    ["?limit=1&around=m3", "m3 < m3 > m3"],
    ["?limit=4&around=m5", "m4 < m4 m5 > -"],
    ["?limit=5&around=m1", "- < m1 m2 m3 > m3"],
  ])("%s", async (query, expected) => {
    const window = await read(query);
    expect(shape(window)).toBe(expected);
    expect(window.highWater).toEqual({ messageId: "m5", sequence: 7 });
  });

  it("has no cursor at either end of a room or thread with one message", async () => {
    await insertMessages([
      { id: "only", room: ROOMS.archived, sequence: 1 },
      { id: "only-reply", room: ROOMS.archived, sequence: 2, root: "only" },
    ]);
    for (const [thread, id, sequence] of [["", "only", 1], ["rootId=only&", "only-reply", 2]] as const) {
      for (const [window, expected] of [
        ["", `- < ${id} > -`],
        [`after=${id}`, "- <  > -"],
        [`before=${id}`, "- <  > -"],
        [`around=${id}&limit=1`, `- < ${id} > -`],
      ] as const) {
        const page = await readHistory(fixture.deliveryStaff, ROOMS.archived, `?${thread}${window}`);
        expect(shape(page), `${thread}${window}`).toBe(expected);
        expect(page.highWater).toEqual({ messageId: id, sequence });
      }
    }
  });

  it("holds 30 messages by default and at most 50", async () => {
    await insertMessages(Array.from({ length: 60 }, (_, index) => ({ id: `bulk-${index + 1}`, room: ROOMS.archived, sequence: index + 1 })));
    const newest = await readHistory(fixture.deliveryStaff, ROOMS.archived);
    expect(ids(newest)).toEqual(Array.from({ length: 30 }, (_, index) => `bulk-${index + 31}`));
    const older = await readHistory(fixture.deliveryStaff, ROOMS.archived, `?before=${newest.olderCursor}&limit=50`);
    expect(ids(older)).toEqual(Array.from({ length: 30 }, (_, index) => `bulk-${index + 1}`));
    expect(older.olderCursor).toBeNull();
    expect((await readHistory(fixture.deliveryStaff, ROOMS.archived, "?limit=50")).items).toHaveLength(50);
    for (const query of ["?limit=51", "?limit=0", "?limit=x", "?before=m1&after=m2", "?cursor=m1", "?unknown=1", "?rootId="]) {
      const response = await conversationApi(fixture.deliveryStaff, messagesPath(ROOMS.archived, query));
      expect(response.status, query).toBe(422);
    }
    // The request is judged before the room.
    expect((await conversationApi(fixture.deliveryStaff, messagesPath("absent", "?limit=51"))).status).toBe(422);
  });

  it("is 200 and empty for a room without messages", async () => {
    const empty = { ok: true, items: [], olderCursor: null, newerCursor: null, highWater: null, thread: null };
    expect(await readHistory(fixture.designStaff, ROOMS.design)).toEqual(empty);
    // A room whose project is closed stays readable.
    expect(await readHistory(fixture.deliveryStaff, ROOMS.closed)).toEqual(empty);
  });
});

describe("a thread", () => {
  it("returns the replies, the root and the actor's own choice", async () => {
    const choose = (actorId: string, choice: string, version: number) =>
      env.DB.prepare(
        "INSERT INTO thread_subscription (actor_id, conversation_id, root_id, choice, version) VALUES (?, ?, 'm2', ?, ?)",
      )
        .bind(actorId, ROOMS.delivery, choice, version)
        .run();
    await choose(COORD_USERS.deliveryDirector, "follow", 1);
    const window = await read("?rootId=m2");
    expect(shape(window)).toBe("- < r1 r2 > -");
    expect(window.items[0]).toMatchObject({ rootId: "m2", replyCount: null, text: "Text of r1" });
    expect(window.highWater).toEqual({ messageId: "r2", sequence: 5 });
    expect(window.thread?.root).toMatchObject({ id: "m2", rootId: null, replyCount: 2, text: "Text of m2" });
    expect(window.thread?.subscription).toEqual({ choice: null, version: 0 });
    await choose(COORD_USERS.deliveryStaff, "mute", 3);
    expect((await read("?rootId=m2")).thread?.subscription).toEqual({ choice: "mute", version: 3 });
  });

  it("pages like a room", async () => {
    expect(shape(await read("?rootId=m2&limit=1"))).toBe("r2 < r2 > -");
    expect(shape(await read("?rootId=m2&limit=1&before=r2"))).toBe("- < r1 > r1");
    expect(shape(await read("?rootId=m2&after=r1"))).toBe("r2 < r2 > -");
    expect(shape(await read("?rootId=m2&around=r1&limit=1"))).toBe("- < r1 > r1");
  });

  it("is 200 and empty for a root without replies", async () => {
    const window = await read("?rootId=m1");
    expect(window).toMatchObject({ items: [], olderCursor: null, newerCursor: null, highWater: null });
    expect(window.thread?.root).toMatchObject({ id: "m1", replyCount: 0 });
  });
});

it("answers every room, root or window message outside the read with the same 404", async () => {
  const absent = await neutral404(await conversationApi(fixture.deliveryStaff, messagesPath("absent")));
  for (const [member, room, query] of [
    [fixture.opsStaff, "absent", ""],
    [fixture.owner, ROOMS.dmOwner, ""],
    [fixture.opsStaff, ROOMS.delivery, ""],
    [fixture.designCto, ROOMS.delivery, "?rootId=m2"],
    // A root of another room, also one the actor reads; a reply as root; an absent root.
    [fixture.deliveryStaff, ROOMS.delivery, "?rootId=other"],
    [fixture.deliveryStaff, ROOMS.delivery, "?rootId=r1"],
    [fixture.deliveryStaff, ROOMS.delivery, "?rootId=absent"],
    // A window message of another room, of a thread, of another thread and of the top level.
    [fixture.deliveryStaff, ROOMS.delivery, "?before=other"],
    [fixture.deliveryStaff, ROOMS.delivery, "?around=r1"],
    [fixture.deliveryStaff, ROOMS.delivery, "?after=absent"],
    [fixture.deliveryStaff, ROOMS.delivery, "?rootId=m1&around=r1"],
    [fixture.deliveryStaff, ROOMS.delivery, "?rootId=m2&after=m1"],
  ] as const) {
    expect(await neutral404(await conversationApi(member, messagesPath(room, query))), `${room}${query}`).toEqual(absent);
  }
});

it("reads messages through an index in every statement", async () => {
  const plan = async (statement: Parameters<typeof renderScopedStatement>[0]) => {
    const { sql, params } = renderScopedStatement(statement);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
    return results.map(({ detail }) => detail);
  };
  const base = { actorId: fixture.owner.userId, actorIsOwner: true, conversationId: ROOMS.delivery, nowMs: Date.now() };
  const reads = [{ limit: 50 }, { limit: 50, before: "m3" }, { limit: 50, rootId: "m2", around: "r1" }].map((query) => messageHistorySql({ ...base, query }));
  const statements = reads.flatMap(({ oversight, probe, messages }) => [oversight, probe, messages]).filter((statement) => statement !== null);
  expect(statements).toHaveLength(9);
  const list = await plan(conversationPageSql(fixture.owner.userId, { query: {}, after: null, fetchLimit: 51 }));
  const details = [...(await Promise.all(statements.map(plan))).flat(), ...list];
  // Tables by alias; the scan of `picked` and `probe` reads only what the statement itself built.
  const scans = details.filter((detail) => /^SCAN /.test(detail) && !/^SCAN (?:CONSTANT ROW|picked|probe|\(subquery|listed)/.test(detail));
  // The list reads every room row once: at most one per project and a few per team (`HM-L1-04`).
  expect(scans).toEqual(["SCAN room"]);
  expect(details.some((detail) => detail.includes("message_conversation_id_root_message_id_sequence_idx"))).toBe(true);
});
