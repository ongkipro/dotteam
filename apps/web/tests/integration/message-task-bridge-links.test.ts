import {
  messageSaveResponseSchema,
  savedMessageListResponseSchema,
  taskSourceResponseSchema,
  type ConversationFlag,
} from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { savedMessagesSql } from "../../src/lib/conversations/message-save";
import { messageHistorySql } from "../../src/lib/conversations/message-read";
import { readScopedRows, renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  ROOMS,
  conversationApi,
  insertMessages,
  messagesPath,
  neutral404,
  oversightRows,
  readHistory,
  resetConversationRows,
  setupConversationFixture,
} from "../helpers/conversation-fixture";
import { beforeBatch } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TASKS,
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

// TASK-115 (AC-24, `HM-R2`, `HM-R3`, DEC-036): personal saves, the source link
// of a task and the task chips of a message. Each shows only what the actor
// may read now, in both directions, and hidden is the same as absent.

const SAVED = "/api/v1/messages/saved";
const savePath = (messageId: string) => `/api/v1/messages/${messageId}/save`;
const sourcePath = (taskId: string) => `/api/v1/tasks/${taskId}/source`;
const NO_SAVES = { HYBRID_MESSAGES: "rooms,taskLinking,messageSearch" };
const NO_LINKS = { HYBRID_MESSAGES: "rooms,saves,messageSearch" };

let fixture: CoordinationApiFixture;
let staff: CoordinationApiMember;
let dual: CoordinationApiMember;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
  ({ deliveryStaff: staff, dualStaff: dual } = fixture);
}, 60_000);

beforeEach(async () => {
  await env.DB.batch(["personal_access_token", "mutation_receipt", "outbox_event"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await resetConversationRows(fixture);
  await insertMessages([
    { id: "root", room: ROOMS.delivery, sequence: 1, body: "Private  root\ntext" },
    { id: "reply", room: ROOMS.delivery, sequence: 2, root: "root" },
    { id: "plain", room: ROOMS.delivery, sequence: 3 },
    { id: "archived-root", room: ROOMS.archived, sequence: 1 },
    { id: "design-root", room: ROOMS.design, sequence: 1, sender: COORD_USERS.designStaff },
    { id: "shared-root", room: ROOMS.shared, sequence: 1 },
    { id: "dm-root", room: ROOMS.dmStaff, sequence: 1 },
  ]);
});

const all = async (text: string, ...values: unknown[]) => (await env.DB.prepare(text).bind(...values).all()).results;
const join = (teamId: string, userId: string) => run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", teamId, userId);
const link = (taskId: string, messageId: string) => run("INSERT INTO message_task_source (task_id, message_id) VALUES (?, ?)", taskId, messageId);
const insertSave = (userId: string, messageId: string, at: string) => run("INSERT INTO message_save (actor_id, message_id, created_at) VALUES (?, ?, ?)", userId, messageId, at);
const saveRows = () => all("SELECT actor_id AS who, message_id AS message, created_at AS at FROM message_save ORDER BY actor_id, message_id");

function change(member: CoordinationApiMember, method: "PUT" | "DELETE", messageId: string, options: { body?: unknown; overrides?: Partial<Env> } = {}) {
  return callWorker(savePath(messageId), {
    method,
    body: options.body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN },
    workerEnv: { ...env, ...options.overrides },
  });
}

async function ok<T>(response: Response, schema: { parse: (value: unknown) => T }): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return schema.parse(JSON.parse(text));
}
const saved = async (member: CoordinationApiMember, query = "") => ok(await conversationApi(member, `${SAVED}${query}`), savedMessageListResponseSchema);

/** Runs `act` and proves that no row of any table changed. */
async function withoutEffect<T>(act: () => Promise<T>): Promise<T> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

describe("saving a message", () => {
  it("writes one private row, keeps it on a repeat, and nothing else", async () => {
    const { message_save: none, ...others } = await everyRow();
    expect(none).toEqual([]);
    expect(await ok(await change(staff, "PUT", "reply"), messageSaveResponseSchema)).toEqual({ ok: true, saved: true });
    await run("UPDATE message_save SET created_at = '2026-12-05T00:00:00Z'");
    for (const body of [undefined, " ", {}]) {
      expect(await ok(await change(staff, "PUT", "reply", { body }), messageSaveResponseSchema)).toEqual({ ok: true, saved: true });
    }
    const { message_save: rows, ...after } = await everyRow();
    expect(rows).toEqual([{ actor_id: staff.userId, message_id: "reply", created_at: "2026-12-05T00:00:00Z" }]);
    // No audit row, event, receipt or alert.
    expect(after).toEqual(others);
    // Nobody else sees it.
    expect(await saved(dual)).toMatchObject({ items: [], count: 0 });
    expect((await readHistory(dual, ROOMS.delivery, "?rootId=root")).items[0]).toMatchObject({ id: "reply", saved: false });
    expect((await readHistory(staff, ROOMS.delivery, "?rootId=root")).items[0]).toMatchObject({ id: "reply", saved: true });
  });

  it("stays open in an archived room and a closed discussion", async () => {
    await insertMessages([{ id: "closed-root", room: ROOMS.closed, sequence: 1 }]);
    for (const id of ["archived-root", "closed-root"]) await ok(await change(staff, "PUT", id), messageSaveResponseSchema);
    expect((await saved(staff)).count).toBe(2);
  });

  it("is the same 404 for a hidden and an absent message, for the owner under oversight and after a loss inside the request", async () => {
    await withoutEffect(async () => {
      const absent = await neutral404(await change(staff, "PUT", "absent"));
      for (const [member, id] of [[staff, "design-root"], [staff, "dm-root"], [fixture.owner, "root"], [fixture.opsStaff, "shared-root"]] as const) {
        expect(await neutral404(await change(member, "PUT", id)), id).toEqual(absent);
      }
    });
    const race = beforeBatch(/^INSERT INTO "message_save"/, () => removeTeamMembership(COORD_TEAMS.delivery, staff.userId));
    await expectApiError(await change(staff, "PUT", "root", { overrides: { DB: race.DB } }), 404, "NOT_FOUND");
    expect(race.fired()).toBe(true);
    expect(await saveRows()).toEqual([]);
    const suspended = beforeBatch(/^INSERT INTO "message_save"/, () => setMemberStatus(dual.userId, "suspended"));
    await expectApiError(await change(dual, "PUT", "root", { overrides: { DB: suspended.DB } }), 404, "NOT_FOUND");
    expect(suspended.fired()).toBe(true);
    expect(await saveRows()).toEqual([]);
  });

  it("is removed with one answer, whether or not a save, a message or the room was there", async () => {
    const answerOf = async (response: Response) => ({
      status: response.status,
      text: await response.text(),
      headers: [...response.headers].filter(([name]) => name !== "x-request-id"),
    });
    await insertSave(staff.userId, "root", "2026-12-05T00:00:00Z");
    await insertSave(dual.userId, "root", "2026-12-05T00:00:00Z");
    await insertSave(staff.userId, "design-root", "2026-12-05T00:00:00Z");
    const first = await answerOf(await change(staff, "DELETE", "root"));
    expect([first.status, first.text]).toEqual([200, '{"ok":true,"saved":false}']);
    for (const id of ["root", "plain", "dm-root", "absent", "x".repeat(300)]) expect(await answerOf(await change(staff, "DELETE", id)), id).toEqual(first);
    // A save of a room the actor left goes too, and never the save of another person.
    expect(await answerOf(await change(staff, "DELETE", "design-root"))).toEqual(first);
    expect(await saveRows()).toEqual([{ who: dual.userId, message: "root", at: "2026-12-05T00:00:00Z" }]);
    expect(await all("SELECT id FROM audit_event UNION ALL SELECT id FROM outbox_event")).toEqual([]);
  });

  it("takes no field, and needs its flag before the body is judged", async () => {
    await insertSave(staff.userId, "root", "2026-12-05T00:00:00Z");
    await withoutEffect(async () => {
      for (const method of ["PUT", "DELETE"] as const) {
        for (const body of [{ note: "x" }, "[]", "null", "{"]) {
          // The request is judged before the message, which may be hidden or absent.
          for (const id of ["root", "design-root", "absent"]) await expectApiErrorStatus(await change(staff, method, id, { body }), 422);
          await expectApiError(await change(staff, method, "root", { body, overrides: NO_SAVES }), 404, "NOT_FOUND");
        }
        await expectApiError(await change(staff, method, "root", { overrides: NO_SAVES }), 404, "NOT_FOUND");
      }
      await expectApiError(await conversationApi(staff, SAVED, NO_SAVES), 404, "NOT_FOUND");
      await expectApiError(await conversationApi(staff, `${SAVED}?limit=0`, NO_SAVES), 404, "NOT_FOUND");
    });
  });
});

async function expectApiErrorStatus(response: Response, status: number) {
  expect([response.status, await response.json()]).toEqual([status, expect.objectContaining({ error: "VALIDATION_FAILED" })]);
}

describe("the saved list", () => {
  beforeEach(async () => {
    await insertSave(dual.userId, "root", "2026-12-05T00:00:00Z");
    await insertSave(dual.userId, "reply", "2026-12-06T00:00:00Z");
    await insertSave(dual.userId, "design-root", "2026-12-06T00:00:00Z");
    await insertSave(dual.userId, "shared-root", "2026-12-04T00:00:00Z");
    await insertSave(dual.userId, "dm-root", "2026-12-07T00:00:00Z");
    await insertSave(staff.userId, "plain", "2026-12-08T00:00:00Z");
  });

  it("holds the actor's messages, latest save first, with an excerpt and the room", async () => {
    const list = await saved(dual);
    expect(list.items.map(({ messageId }) => messageId)).toEqual(["reply", "design-root", "root", "shared-root"]);
    expect(list).toMatchObject({ count: 4, nextCursor: null });
    expect(list.items[0]?.rootId).toBe("root");
    expect(list.items[2]).toEqual({
      messageId: "root",
      rootId: null,
      conversation: { id: ROOMS.delivery, kind: "team", name: "Delivery channel" },
      sender: { id: staff.userId, name: staff.name },
      excerpt: "Private root text",
      createdAt: "2026-12-02T03:00:00Z",
      savedAt: "2026-12-05T00:00:00Z",
    });
    expect(list.items[3]?.conversation).toEqual({ id: ROOMS.shared, kind: "project", name: "Orbit Shared Launch" });
  });

  it("pages once through every save, also those of one second, and keeps the whole count", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof saved>> = await saved(dual, `?limit=1${cursor === null ? "" : `&cursor=${cursor}`}`);
      expect(page.count).toBe(4);
      seen.push(...page.items.map(({ messageId }) => messageId));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(["reply", "design-root", "root", "shared-root"]);
    const { nextCursor } = await saved(dual, "?limit=1");
    expect((await conversationApi(staff, `${SAVED}?cursor=${nextCursor}`)).status).toBe(422);
    for (const query of ["?limit=0", "?cursor=broken", "?unknown=1"]) expect((await conversationApi(dual, `${SAVED}${query}`)).status, query).toBe(422);
  });

  it("shows and counts nothing of a room the actor left, and the pointer comes back with the membership", async () => {
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    const list = await saved(dual);
    expect(list.items.map(({ messageId }) => messageId)).toEqual(["design-root", "shared-root"]);
    expect(list.count).toBe(2);
    await removeTeamMembership(COORD_TEAMS.design, dual.userId);
    expect(await saved(dual)).toEqual({ ok: true, items: [], nextCursor: null, count: 0 });
    await join(COORD_TEAMS.delivery, dual.userId);
    expect((await saved(dual)).count).toBe(3);
  });

  it("loses the room, or every room, inside the request in the page and the count alike", async () => {
    const race = beforeBatch(/FROM "message_save"/, () => removeTeamMembership(COORD_TEAMS.delivery, dual.userId));
    const list = await ok(await conversationApi(dual, SAVED, { DB: race.DB }), savedMessageListResponseSchema);
    expect(race.fired()).toBe(true);
    expect([list.items.map(({ messageId }) => messageId), list.count]).toEqual([["design-root", "shared-root"], 2]);
    const suspended = beforeBatch(/FROM "message_save"/, () => setMemberStatus(dual.userId, "suspended"));
    expect(await ok(await conversationApi(dual, SAVED, { DB: suspended.DB }), savedMessageListResponseSchema)).toEqual({ ok: true, items: [], nextCursor: null, count: 0 });
    expect(suspended.fired()).toBe(true);
  });

  it("shows the owner under oversight nothing of a save they once made", async () => {
    await insertSave(fixture.owner.userId, "root", "2026-12-05T00:00:00Z");
    await insertSave(fixture.owner.userId, "shared-root", "2026-12-05T00:00:00Z");
    const list = await saved(fixture.owner);
    expect([list.items.map(({ messageId }) => messageId), list.count]).toEqual([["shared-root"], 1]);
    expect((await readHistory(fixture.owner, ROOMS.delivery)).items.map((item) => item.saved)).toEqual([false, false]);
    expect((await readHistory(fixture.owner, ROOMS.shared)).items.map((item) => item.saved)).toEqual([true]);
  });
});

describe("the source of a task", () => {
  const read = (member: CoordinationApiMember, taskId: string, overrides: Partial<Env> = {}) => conversationApi(member, sourcePath(taskId), overrides);

  it("is a link without text for a member of its room", async () => {
    await link(COORD_TASKS.shared, "reply");
    await link(COORD_TASKS.delivery, "shared-root");
    expect(await ok(await read(staff, COORD_TASKS.shared), taskSourceResponseSchema)).toEqual({
      ok: true,
      source: { messageId: "reply", rootId: "root", conversation: { id: ROOMS.delivery, kind: "team", name: "Delivery channel" } },
    });
    expect(await ok(await read(fixture.owner, COORD_TASKS.delivery), taskSourceResponseSchema)).toMatchObject({
      source: { messageId: "shared-root", rootId: null, conversation: { kind: "project", name: "Orbit Shared Launch" } },
    });
  });

  it("answers byte for byte the same without a source and with one out of reach", async () => {
    const answerOf = async (response: Response) => [response.status, await response.text(), [...response.headers].filter(([name]) => name !== "x-request-id")];
    const none = await answerOf(await read(fixture.designStaff, COORD_TASKS.shared));
    expect(none.slice(0, 2)).toEqual([200, '{"ok":true,"source":null}']);
    await link(COORD_TASKS.shared, "root");
    // Design sees the task but not the Delivery channel; the owner only oversees it.
    for (const member of [fixture.designStaff, fixture.designCto, fixture.owner]) expect(await answerOf(await read(member, COORD_TASKS.shared))).toEqual(none);
    // Dual Staff loses the room and still sees the task.
    expect(await ok(await read(dual, COORD_TASKS.shared), taskSourceResponseSchema)).toMatchObject({ source: { messageId: "root" } });
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    expect(await answerOf(await read(dual, COORD_TASKS.shared))).toEqual(none);
    // Nor does the loss inside the request, or a direct message of the actor, differ.
    await join(COORD_TEAMS.delivery, dual.userId);
    const race = beforeBatch(/"message_task_source"/, () => removeTeamMembership(COORD_TEAMS.delivery, dual.userId));
    expect(await answerOf(await read(dual, COORD_TASKS.shared, { DB: race.DB }))).toEqual(none);
    expect(race.fired()).toBe(true);
    await run("UPDATE message_task_source SET message_id = 'dm-root'");
    expect(await answerOf(await read(staff, COORD_TASKS.shared))).toEqual(none);
    expect(await oversightRows()).toEqual([]);
  });

  it("is a 404 for a person suspended inside the request", async () => {
    await link(COORD_TASKS.shared, "root");
    const race = beforeBatch(/"message_task_source"/, () => setMemberStatus(dual.userId, "suspended"));
    await expectApiError(await read(dual, COORD_TASKS.shared, { DB: race.DB }), 404, "NOT_FOUND");
    expect(race.fired()).toBe(true);
  });

  it("does not change the task itself, for a member of the room, another viewer or a token", async () => {
    const { token } = await insertPat({ userId: staff.userId });
    const path = `/api/v1/tasks/${COORD_TASKS.shared}`;
    const answers = async () =>
      Promise.all([conversationApi(staff, path), conversationApi(fixture.designStaff, path), patApi(token, path)].map(async (answer) => [(await answer).status, await (await answer).text()]));
    const before = await answers();
    expect(before.map(([status]) => status)).toEqual([200, 200, 200]);
    await link(COORD_TASKS.shared, "reply");
    expect(await answers()).toEqual(before);
  });

  it("is the same 404 for a hidden and an absent task, also to a member of the source room, and while the flag is off", async () => {
    await link(COORD_TASKS.designPrivate, "root");
    const absent = await neutral404(await read(staff, "absent"));
    expect(await neutral404(await read(staff, COORD_TASKS.designPrivate))).toEqual(absent);
    expect(await neutral404(await read(staff, COORD_TASKS.shared, NO_LINKS))).toEqual(absent);
  });
});

describe("the task chips of a message", () => {
  const chips = async (member: CoordinationApiMember, room: string, query = "") =>
    Object.fromEntries((await readHistory(member, room, query)).items.map(({ id, tasks }) => [id, tasks]));
  const SHARED = { id: COORD_TASKS.shared, title: "Orbit shared task", status: "in_progress" };
  const DELIVERY = { id: COORD_TASKS.delivery, title: "Orbit delivery task", status: "ready" };
  const CANCELED = { id: COORD_TASKS.canceled, title: "Orbit canceled task", status: "canceled" };
  const SECRET = { id: COORD_TASKS.designPrivate, title: "Orbit secret task", status: "in_progress" };

  beforeEach(async () => {
    for (const taskId of [COORD_TASKS.shared, COORD_TASKS.delivery, COORD_TASKS.designPrivate]) await link(taskId, "root");
    await link(COORD_TASKS.canceled, "reply");
  });

  it("are the tasks the reader sees now, in the room and in the thread", async () => {
    expect(await chips(staff, ROOMS.delivery)).toEqual({ root: [DELIVERY, SHARED], plain: [] });
    expect(await chips(dual, ROOMS.delivery)).toEqual({ root: [DELIVERY, SECRET, SHARED], plain: [] });
    const thread = await readHistory(staff, ROOMS.delivery, "?rootId=root");
    expect(thread.thread?.root.tasks).toEqual([DELIVERY, SHARED]);
    expect(thread.items[0]?.tasks).toEqual([CANCELED]);
    // A reply hides a task of a hidden project as its root does.
    await run("UPDATE message_task_source SET message_id = 'reply' WHERE task_id = ?", COORD_TASKS.designPrivate);
    expect((await readHistory(staff, ROOMS.delivery, "?rootId=root")).items[0]?.tasks).toEqual([CANCELED]);
    expect((await readHistory(dual, ROOMS.delivery, "?rootId=root")).items[0]?.tasks).toHaveLength(2);
    await run("DELETE FROM project_team WHERE project_id = ? AND team_id = ?", COORD_PROJECTS.shared, COORD_TEAMS.delivery);
    for (const query of ["", "?rootId=root"]) {
      const text = await (await conversationApi(staff, messagesPath(ROOMS.delivery, query))).text();
      for (const hidden of ["shared task", COORD_TASKS.shared, "secret", COORD_TASKS.designPrivate]) expect(text).not.toContain(hidden);
    }
  });

  it("are empty under oversight and while the flag is off, and so are saves with theirs", async () => {
    for (const userId of [staff.userId, fixture.owner.userId]) {
      for (const id of ["root", "reply"]) await insertSave(userId, id, "2026-12-05T00:00:00Z");
    }
    /** Chips and save of the room's two roots, then of the thread's root and its reply. */
    const shown = async (member: CoordinationApiMember, overrides: Partial<Env> = {}) => {
      type Row = { tasks: unknown[]; saved: boolean };
      const [room, thread] = await Promise.all(
        ["", "?rootId=root"].map(async (query) => {
          const response = await conversationApi(member, messagesPath(ROOMS.delivery, query), overrides);
          expect(response.status).toBe(200);
          return response.json<{ items: Row[]; thread: { root: Row } | null }>();
        }),
      );
      return [...room!.items, thread!.thread!.root, ...thread!.items].map((row) => [row.tasks.length, row.saved]);
    };
    expect(await shown(staff)).toEqual([[2, true], [0, false], [2, true], [1, true]]);
    expect(await shown(staff, NO_LINKS)).toEqual([[0, true], [0, false], [0, true], [0, true]]);
    expect(await shown(staff, NO_SAVES)).toEqual([[2, false], [0, false], [2, false], [1, false]]);
    expect(await shown(fixture.owner)).toEqual([[0, false], [0, false], [0, false], [0, false]]);
  });

  it("leave with the project inside the request, in the room and in the thread", async () => {
    await link(COORD_TASKS.shared, "reply");
    const { shared } = COORD_PROJECTS;
    const during = async (query: string) => {
      const race = beforeBatch(/"message_task_source"/, () => run("DELETE FROM project_team WHERE project_id = ? AND team_id = ?", shared, COORD_TEAMS.delivery));
      const response = await conversationApi(staff, messagesPath(ROOMS.delivery, query), { DB: race.DB });
      expect(race.fired()).toBe(true);
      await run("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)", shared, COORD_TEAMS.delivery);
      const { thread, items } = await response.json<{ thread: { root: { tasks: unknown[] } } | null; items: { tasks: unknown[] }[] }>();
      return { root: thread?.root.tasks, items: items.map(({ tasks }) => tasks) };
    };
    // Before the loss both messages show the task.
    const before = await readHistory(staff, ROOMS.delivery, "?rootId=root");
    expect([before.thread?.root.tasks, before.items[0]?.tasks]).toEqual([[DELIVERY, SHARED], [CANCELED, SHARED]]);
    expect(await during("")).toEqual({ root: undefined, items: [[DELIVERY], []] });
    expect(await during("?rootId=root")).toEqual({ root: [DELIVERY], items: [[CANCELED]] });
  });

  it("need the active member in the statement itself, not only in the probe", async () => {
    const flags: ReadonlySet<ConversationFlag> = new Set(["taskLinking", "saves"]);
    const nowMs = Date.parse("2026-12-27T10:30:00Z");
    const owner = fixture.owner.userId;
    await insertSave(owner, "root", "2026-12-05T00:00:00Z");
    await run(
      `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at)
       VALUES ('recorded', ?, 'web', 'conversation.oversight_read', 'conversation', ?, 1, 'recorded', '{}', '2026-12-27T10:00:00Z')`,
      owner,
      ROOMS.delivery,
    );
    const rowsFor = async (actorId: string) => {
      const { messages } = messageHistorySql({ actorId, actorIsOwner: true, conversationId: ROOMS.delivery, query: { limit: 30 }, flags, nowMs });
      const [rows] = await readScopedRows<[{ id: string; tasks_json: string; is_saved: number }[]]>(env.DB, [messages]);
      return rows.map(({ id, tasks_json, is_saved }) => [id, tasks_json, is_saved]);
    };
    expect(await rowsFor(owner)).toEqual([["root", "[]", 0], ["plain", "[]", 0]]);
    await setMemberStatus(staff.userId, "suspended");
    expect(await rowsFor(staff.userId)).toEqual([]);
  });
});

it("refuses a personal token on every new route, on or off, with no effect", async () => {
  const { token } = await insertPat({ userId: staff.userId });
  expect((await patApi(token, "/api/v1/me")).status).toBe(200);
  await insertSave(staff.userId, "root", "2026-12-05T00:00:00Z");
  await withoutEffect(async () => {
    for (const HYBRID_MESSAGES of ["", env.HYBRID_MESSAGES]) {
      for (const [method, path] of [
        ["GET", SAVED],
        ["PUT", savePath("plain")],
        ["DELETE", savePath("root")],
        ["GET", sourcePath(COORD_TASKS.shared)],
        ["GET", `/api/v1/projects/${COORD_PROJECTS.shared}/task-audience?sourceMessageId=root`],
      ] as const) {
        const response = await callWorker(path, { method, headers: { Authorization: `Bearer ${token}` }, workerEnv: { ...env, HYBRID_MESSAGES } });
        await expectApiError(response, 403, "FORBIDDEN");
      }
    }
  });
});

it("reads saves, chips and their tasks through an index, within the parameter limit", async () => {
  const plan = async (statement: Parameters<typeof renderScopedStatement>[0]) => {
    const { sql, params } = renderScopedStatement(statement);
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
    return results.map(({ detail }) => detail);
  };
  const flags: ReadonlySet<ConversationFlag> = new Set(["taskLinking", "saves"]);
  const history = messageHistorySql({
    actorId: fixture.owner.userId,
    actorIsOwner: true,
    conversationId: ROOMS.delivery,
    query: { limit: 50, rootId: "root", around: "reply" },
    flags,
    nowMs: Date.now(),
  });
  const { page, count } = savedMessagesSql(dual.userId, { after: { sortValue: "2026-12-06T00:00:00Z", id: "root" }, fetchLimit: 51 });
  const details = (await Promise.all([history.messages, page, count].map(plan))).flat();
  const scans = details.filter((detail) => /^SCAN /.test(detail) && !/^SCAN (?:CONSTANT ROW|picked|\(subquery)/.test(detail));
  expect(scans).toEqual([]);
  for (const index of ["message_task_source_message_id_idx", "message_save_actor_id_created_at_message_id_idx"]) {
    expect(details.some((detail) => detail.includes(index)), index).toBe(true);
  }
  expect((await plan(page)).filter((detail) => detail.includes("TEMP B-TREE"))).toEqual([]);
});
