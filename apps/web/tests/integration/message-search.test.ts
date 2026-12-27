import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { messageSearchResponseSchema, type MessageSearchResponse } from "@dotteam/shared/contracts/conversations";
import { SEARCH_QUERY_LENGTH_MESSAGE, searchQuerySchema } from "@dotteam/shared/contracts/search";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { messageHitExcerpt, messageSearchSql } from "../../src/lib/search/message-search";
import { searchCountsSql, searchItemsSql } from "../../src/lib/search/search-read";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  ROOMS,
  conversationApi,
  insertMessages,
  messagesPath,
  neutral404,
  oversightRows,
  resetConversationRows,
  setupConversationFixture,
  watchRoomRead,
} from "../helpers/conversation-fixture";
import { beforeBatch } from "../helpers/conversation-race";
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
import { ZERO_SEARCH_COUNTS, searchAs, searchPath } from "../helpers/search-fixture";

// TASK-119 (AC-26, `HM-R2`, `HM-R3`): `GET /search?type=message`. Hits, count
// and excerpts come only from rooms the actor belongs to now, whatever their
// number; the present search stays as it was.

const EMPTY = { ok: true, items: [], nextCursor: null, count: 0 };
const FLAG_OFF = { HYBRID_MESSAGES: "rooms,saves,taskLinking" };
/** The statements of message search, and of nothing before them in the request. */
const SEARCH_STATEMENT = /"member_room"/;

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
    { id: "root", room: ROOMS.delivery, sequence: 1, body: "Private  comet\nplan", at: "2026-12-02T03:00:00Z" },
    { id: "reply", room: ROOMS.delivery, sequence: 2, root: "root", body: "COMET reply", at: "2026-12-06T03:00:00Z" },
    { id: "other", room: ROOMS.delivery, sequence: 3, body: "Nothing here", at: "2026-12-06T04:00:00Z" },
    { id: "archived", room: ROOMS.archived, sequence: 1, body: "Archived comet", at: "2026-12-03T03:00:00Z" },
    { id: "design", room: ROOMS.design, sequence: 1, sender: COORD_USERS.designStaff, body: "Design comet", at: "2026-12-05T03:00:00Z" },
    { id: "shared", room: ROOMS.shared, sequence: 1, body: "Shared comet", at: "2026-12-04T03:00:00Z" },
    { id: "secret", room: ROOMS.designPrivate, sequence: 1, sender: COORD_USERS.designStaff, body: "Secret comet", at: "2026-12-04T03:00:00Z" },
    { id: "closed", room: ROOMS.closed, sequence: 1, body: "Closed comet", at: "2026-12-01T03:00:00Z" },
    { id: "dm-staff", room: ROOMS.dmStaff, sequence: 1, body: "Direct comet", at: "2026-12-07T03:00:00Z" },
    { id: "dm-owner", room: ROOMS.dmOwner, sequence: 1, body: "Direct comet", at: "2026-12-07T03:00:00Z" },
  ]);
});

afterEach(() => vi.restoreAllMocks());

const path = (params: Record<string, string | undefined> = {}) => searchPath({ type: "message", q: "comet", ...params });

async function parsed(response: Response): Promise<MessageSearchResponse> {
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return messageSearchResponseSchema.parse(JSON.parse(text));
}
const find = async (member: CoordinationApiMember, params?: Record<string, string | undefined>, overrides?: Partial<Env>) =>
  parsed(await conversationApi(member, path(params), overrides));
/** The found ids and the count, which must cover the same rooms. */
async function found(member: CoordinationApiMember, params?: Record<string, string | undefined>, overrides?: Partial<Env>) {
  const { items, count } = await find(member, params, overrides);
  expect(count).toBe(items.length);
  return items.map(({ messageId }) => messageId);
}

describe("a hit", () => {
  it("names the message, its thread, room, author and time, newest first, also from an archived channel and a closed project", async () => {
    const page = await find(staff);
    expect(page.items.map(({ messageId }) => messageId)).toEqual(["reply", "shared", "archived", "root", "closed"]);
    expect(page).toMatchObject({ count: 5, nextCursor: null });
    const sender = { id: staff.userId, name: staff.name };
    expect(page.items[0]).toEqual({
      kind: "message",
      messageId: "reply",
      rootId: "root",
      conversation: { id: ROOMS.delivery, kind: "team", name: "Delivery channel" },
      sender,
      excerpt: "COMET reply",
      createdAt: "2026-12-06T03:00:00Z",
    });
    expect(page.items[1]).toEqual({
      kind: "message",
      messageId: "shared",
      rootId: null,
      conversation: { id: ROOMS.shared, kind: "project", name: "Orbit Shared Launch" },
      sender,
      excerpt: "Shared comet",
      createdAt: "2026-12-04T03:00:00Z",
    });
    expect(page.items[3]?.excerpt).toBe("Private comet plan");
  });

  it("opens in its room and thread through the ids it carries", async () => {
    const [reply] = (await find(staff)).items;
    const window = await conversationApi(staff, messagesPath(reply!.conversation.id, `?rootId=${reply!.rootId}&around=${reply!.messageId}`));
    expect(await window.json()).toMatchObject({ items: [{ id: "reply" }], thread: { root: { id: "root" } } });
  });

  it("matches literally, and finds text that was sent in another width, case or spacing", async () => {
    const send = await callWorker(messagesPath(ROOMS.delivery), {
      method: "POST",
      body: { text: "Ｒｅｖｉｅｗ   100%\nof <b>snake_case</b>" },
      headers: { Cookie: staff.cookie, Origin: AUTH_ORIGIN, "Idempotency-Key": crypto.randomUUID() },
      workerEnv: env,
    });
    expect(send.status).toBe(201);
    for (const q of ["review 100%", "  REVIEW\n100% ", "ｒｅｖｉｅｗ", "0%", "e_c", "<b>"]) {
      // Plain text as written: markup stays text.
      expect((await find(staff, { q })).items.map(({ excerpt }) => excerpt), q).toEqual(["Ｒｅｖｉｅｗ 100% of <b>snake_case</b>"]);
    }
    for (const q of ["%%", "e%c", "r_view", "review 100% of the"]) expect(await find(staff, { q }), q).toEqual(EMPTY);
  });
});

describe("who finds a message", () => {
  it("is a member of its room now: not the owner of the workspace, another team or a person of a direct message", async () => {
    const before = await everyRow();
    // The owner is in no team; every project discussion is theirs.
    expect((await found(fixture.owner)).sort()).toEqual(["closed", "secret", "shared"]);
    expect(await found(fixture.designStaff)).toEqual(["design", "shared", "secret"]);
    expect(await found(dual)).toEqual(["reply", "design", "shared", "secret", "archived", "root", "closed"]);
    // Ops Staff is in one of the direct messages.
    expect(await find(fixture.opsStaff)).toEqual(EMPTY);
    for (const member of [staff, fixture.opsStaff, fixture.owner]) expect(await find(member, { q: "direct" })).toEqual(EMPTY);
    // Nothing is recorded, as nothing was read under oversight.
    expect(await oversightRows()).toEqual([]);
    expect(await everyRow()).toEqual(before);
  });

  it("is the owner too, in the channels of a team they belong to", async () => {
    await run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", COORD_TEAMS.delivery, fixture.owner.userId);
    expect((await found(fixture.owner)).sort()).toEqual(["archived", "closed", "reply", "root", "secret", "shared"]);
    expect(await oversightRows()).toEqual([]);
  });

  it("changes with the team and the project on the next request, and an old cursor brings nothing back", async () => {
    const { nextCursor } = await find(dual, { limit: "1" });
    await removeTeamMembership(COORD_TEAMS.delivery, dual.userId);
    expect(await found(dual)).toEqual(["design", "shared", "secret"]);
    expect((await find(dual, { cursor: nextCursor ?? "" })).items.map(({ messageId }) => messageId)).toEqual(["design", "shared", "secret"]);
    await run("DELETE FROM project_team WHERE project_id = ? AND team_id = ?", COORD_PROJECTS.shared, COORD_TEAMS.design);
    expect(await found(dual)).toEqual(["design", "secret"]);
  });

  it("is refused at the gate once suspended", async () => {
    await setMemberStatus(dual.userId, "suspended");
    await expectApiError(await conversationApi(dual, path()), 403, "FORBIDDEN");
    await expectApiError(await callWorker(path(), { workerEnv: env }), 401, "AUTH_REQUIRED");
  });

  it("is decided inside the statements, for the items and the count alike", async () => {
    const removed = beforeBatch(SEARCH_STATEMENT, () => removeTeamMembership(COORD_TEAMS.delivery, dual.userId));
    expect(await found(dual, {}, { DB: removed.DB })).toEqual(["design", "shared", "secret"]);
    expect(removed.fired()).toBe(true);
    for (const member of [dual, fixture.owner]) {
      const suspended = beforeBatch(SEARCH_STATEMENT, () => setMemberStatus(member.userId, "suspended"));
      expect(await find(member, {}, { DB: suspended.DB })).toEqual(EMPTY);
      expect(suspended.fired()).toBe(true);
    }
  });

  it("is read in one batch of two statements, so items and count share one state", async () => {
    const { DB, calls } = watchRoomRead();
    expect(await found(staff, {}, { DB })).toHaveLength(5);
    expect(calls).toEqual(["prepare", "prepare", "batch 2"]);
  });

  it("answers 503 without a hit or a count when the batch fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = beforeBatch(SEARCH_STATEMENT, () => Promise.reject(new Error("synthetic batch failure")));
    const response = await conversationApi(staff, path(), { DB: broken.DB });
    expect(broken.fired()).toBe(true);
    const body = await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(Object.keys(body).sort()).toEqual(["error", "message", "ok", "requestId"]);
  });

  it("finds the right messages in more than 100 rooms, with the same number of parameters", async () => {
    const statements = Array.from({ length: 130 }, (_, index) => {
      const id = `many-${String(index).padStart(3, "0")}`;
      return [
        env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?1, ?1, ?1)").bind(id),
        // The last five teams are not the actor's.
        ...(index < 125 ? [env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(id, staff.userId)] : []),
        env.DB.prepare(
          "INSERT INTO conversation (id, kind, team_id, name, name_normalized, created_by_user_id) VALUES (?1, 'team', ?1, 'Many', 'many', ?2)",
        ).bind(id, fixture.owner.userId),
      ];
    }).flat();
    const rooms = Array.from({ length: 130 }, (_, index) => `many-${String(index).padStart(3, "0")}`);
    try {
      await env.DB.batch(statements);
      await insertMessages(rooms.map((room) => ({ id: `in-${room}`, room, sequence: 1, body: "Quasar note" })));
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await find(staff, { q: "quasar", limit: "50", cursor });
        expect(page.count).toBe(125);
        seen.push(...page.items.map(({ messageId }) => messageId));
        cursor = page.nextCursor ?? undefined;
        expect(seen.length).toBeLessThanOrEqual(125);
      } while (cursor !== undefined);
      // All of one second, so the id decides.
      expect(seen).toEqual(rooms.slice(0, 125).map((room) => `in-${room}`).reverse());
    } finally {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM message WHERE conversation_id LIKE 'many-%'"),
        env.DB.prepare("DELETE FROM conversation WHERE id LIKE 'many-%'"),
        env.DB.prepare("DELETE FROM team_membership WHERE team_id LIKE 'many-%'"),
        env.DB.prepare("DELETE FROM team WHERE id LIKE 'many-%'"),
      ]);
    }
    const { page, count } = messageSearchSql(staff.userId, { q: "quasar", after: { sortValue: "2026-12-02T03:00:00Z", id: "x" }, fetchLimit: 101 });
    expect([page, count].map((statement) => renderScopedStatement(statement).params.length)).toEqual([6, 3]);
  });
});

describe("the request", () => {
  it("is refused in the order token 403, flag 404, query 422", async () => {
    const { token } = await insertPat({ userId: staff.userId });
    // The scope of the present search opens the same path.
    expect((await patApi(token, searchPath({ q: "orbit" }))).status).toBe(200);
    for (const query of [path(), path({ q: "x" }), path({ unknown: "1" }), path({ cursor: "broken" })]) {
      await expectApiError(await patApi(token, query), 403, "FORBIDDEN");
      const off = await callWorker(query, { headers: { Authorization: `Bearer ${token}` }, workerEnv: { ...env, HYBRID_MESSAGES: "" } });
      await expectApiError(off, 403, "FORBIDDEN");
    }
    for (const HYBRID_MESSAGES of ["", env.HYBRID_MESSAGES]) {
      for (const query of [path(), path({ q: "x" }), path({ unknown: "1" })]) {
        await expectApiError(await callWorker(query, { workerEnv: { ...env, HYBRID_MESSAGES } }), 401, "AUTH_REQUIRED");
      }
    }
    const unknownRoute = await neutral404(await conversationApi(staff, "/api/v1/not-a-route"));
    for (const HYBRID_MESSAGES of ["", FLAG_OFF.HYBRID_MESSAGES]) {
      for (const query of [path(), path({ q: "x" }), path({ unknown: "1" }), path({ cursor: "broken" })]) {
        expect(await neutral404(await conversationApi(staff, query, { HYBRID_MESSAGES }))).toEqual(unknownRoute);
      }
      // The present search does not depend on the flag.
      expect((await conversationApi(staff, searchPath({ q: "orbit" }), { HYBRID_MESSAGES })).status).toBe(200);
    }
    // The flag of message search is the only one it needs.
    expect(await found(staff, {}, { HYBRID_MESSAGES: "messageSearch" })).toHaveLength(5);
  });

  it("takes the query bounds of the present search and no other field", async () => {
    const refused = async (params: Record<string, string | undefined>, fieldErrors: Record<string, string[]>) =>
      expectApiError(await conversationApi(staff, path(params)), 422, "VALIDATION_FAILED", { fieldErrors });
    for (const q of ["c", "  c  ", "c".repeat(121)]) await refused({ q }, { q: [SEARCH_QUERY_LENGTH_MESSAGE] });
    await refused({ q: undefined }, { q: [SEARCH_QUERY_LENGTH_MESSAGE] });
    for (const limit of ["0", "101", "x"]) await refused({ limit }, { limit: [expect.any(String)] });
    // Real values the actor may see, so only the field itself is wrong.
    const others = { projectId: COORD_PROJECTS.shared, teamId: COORD_TEAMS.delivery, conversationId: ROOMS.delivery, includeClosed: "true" };
    for (const [name, value] of Object.entries(others)) {
      const response = await conversationApi(staff, path({ [name]: value }));
      expect(await expectApiError(response, 422, "VALIDATION_FAILED"), name).not.toHaveProperty("fieldErrors.q");
    }
    expect(await find(staff, { q: "c".repeat(120), limit: "100" })).toEqual(EMPTY);
  });

  it("pages once through every hit of one second, with a cursor of this person, query and kind of search", async () => {
    await run("UPDATE message SET created_at = '2026-12-02T03:00:00Z'");
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await find(staff, { limit: "2", cursor });
      expect(page.count).toBe(5);
      seen.push(...page.items.map(({ messageId }) => messageId));
      cursor = page.nextCursor ?? undefined;
      expect(seen.length).toBeLessThanOrEqual(5);
    } while (cursor !== undefined);
    expect(seen).toEqual(["shared", "root", "reply", "closed", "archived"]);

    const { nextCursor } = await find(staff, { limit: "2" });
    const present = await searchAs(staff, { q: "orbit", limit: "1" });
    const invalid = { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } };
    for (const [member, params] of [
      [dual, { cursor: nextCursor! }],
      [staff, { q: "come", cursor: nextCursor! }],
      [staff, { type: undefined, cursor: nextCursor! }],
      [staff, { q: "orbit", cursor: present.nextCursor! }],
    ] as const) {
      await expectApiError(await conversationApi(member, path(params)), 422, "VALIDATION_FAILED", invalid);
    }
  });
});

describe("the present search", () => {
  it("returns, counts and reads no message", async () => {
    const reads: string[] = [];
    const DB = new Proxy(env.DB, {
      get(target, property) {
        if (property === "prepare") {
          return (query: string) => {
            reads.push(query);
            return target.prepare(query);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    for (const type of [undefined, "all", "project", "task", "milestone", "update", "handover"]) {
      const response = await conversationApi(dual, searchPath({ q: "comet", type }), { DB });
      expect(await response.json(), type).toEqual({ ok: true, items: [], counts: ZERO_SEARCH_COUNTS, nextCursor: null });
    }
    expect(reads.filter((query) => query.includes('"search_hit"'))).toHaveLength(14);
    expect(reads.filter((query) => /"(?:message|conversation)"/.test(query))).toEqual([]);
    const query = searchQuerySchema.parse({ q: "comet" });
    const scope = { userId: dual.userId, role: "staff" as const, teamIds: [COORD_TEAMS.delivery] };
    // Five kinds and no sixth arm, which D1 would refuse.
    for (const statement of [searchItemsSql(scope, query, { after: null, fetchLimit: 26 }), searchCountsSql(scope, query)]) {
      expect(renderScopedStatement(statement).sql.match(/UNION ALL/g)).toHaveLength(4);
    }
  });
});

describe("storage", () => {
  it("leads by the scope indexes of the rooms and reads no table as a whole", async () => {
    const first = messageSearchSql(staff.userId, { q: "comet", after: null, fetchLimit: 51 });
    const next = messageSearchSql(staff.userId, { q: "comet", after: { sortValue: "2026-12-06T00:00:00Z", id: "x" }, fetchLimit: 51 });
    for (const statement of [first.page, next.page, first.count]) {
      const { sql, params } = renderScopedStatement(statement);
      expect(sql).not.toMatch(/\bLIKE\b|\bGLOB\b|\bMATCH\b/i);
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
      const plan = results.map(({ detail }) => detail);
      expect(plan.filter((detail) => /^SCAN (?!member_room$|hit$|CONSTANT ROW)/.test(detail)), plan.join("\n")).toEqual([]);
      for (const step of [
        /^SEARCH channel USING (?:COVERING )?INDEX conversation_team_id_name_normalized_uq \(team_id=\?\)/,
        /^SEARCH discussion USING (?:COVERING )?INDEX conversation_project_id_uq \(project_id>\?\)/,
        /^SEARCH found USING INDEX message_conversation_id_\w+ \(conversation_id=\?\)/,
      ]) {
        expect(plan.some((detail) => step.test(detail)), `${step}\n${plan.join("\n")}`).toBe(true);
      }
    }
  });

  it("has no virtual table", async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL%' OR name LIKE '%fts%'").all();
    expect(results).toEqual([]);
  });
});

describe("the excerpt", () => {
  const points = (text: string) => [...text].length;

  it("is the whole message on one line when it is short", () => {
    expect(messageHitExcerpt("  One\n\ttwo ", "two")).toBe("One two");
    expect(messageHitExcerpt("x".repeat(200), "xx")).toBe("x".repeat(200));
  });

  it("holds the hit at the start, in the middle and at the end of a long message, in 200 code points", () => {
    const filler = "lorem ipsum ".repeat(300);
    const start = messageHitExcerpt(`needle ${filler}`, "needle");
    expect([start.startsWith("needle lorem"), start.endsWith("…"), points(start)]).toEqual([true, true, 200]);
    const middle = messageHitExcerpt(`${filler}needle ${filler}`, "needle");
    expect([middle.indexOf("needle"), middle.startsWith("…"), middle.endsWith("…"), points(middle)]).toEqual([61, true, true, 200]);
    const end = messageHitExcerpt(`${filler}needle`, "needle");
    expect([end.startsWith("…"), end.endsWith("ipsum needle"), points(end)]).toEqual([true, true, 67]);
    // A character of two code units before the hit moves nothing.
    expect(messageHitExcerpt(`${"😀".repeat(400)}needle ${filler}`, "needle").indexOf("needle")).toBe(1 + 60 * 2);
    const longest = "n".repeat(120);
    expect(messageHitExcerpt(`${filler}${longest} ${filler}`, longest)).toContain(longest);
  });

  it("finds the hit behind text whose normalized form has another length, and keeps the text as written", () => {
    // Each of these grows, or shrinks, under NFKC and lowercase.
    for (const unit of ["ﷺ", "ﬃ", "İ", "e\u0301", "😀", "½"]) {
      const excerpt = messageHitExcerpt(`${unit.repeat(400)} Needle ${"tail ".repeat(100)}`, "needle");
      expect(excerpt, unit).toContain("Needle");
      expect(excerpt.includes(unit), unit).toBe(true);
      expect(points(excerpt), unit).toBeLessThanOrEqual(200);
      expect(/\p{Cs}/u.test(excerpt), unit).toBe(false);
    }
  });
});
