import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { messageHistorySql } from "../../src/lib/conversations/message-read";
import { readScopedRows } from "../../src/lib/coordination/scoped-statements";
import { expectApiError } from "../helpers/api-envelope";
import {
  ROOMS,
  changeBeforeRoomRead,
  conversationApi,
  insertMessages,
  messagesPath,
  oversightRows,
  readHistory,
  resetConversationRows,
  setupConversationFixture,
  watchRoomRead,
} from "../helpers/conversation-fixture";
import { COORD_TEAMS, COORD_USERS, removeTeamMembership, type CoordinationApiFixture } from "../helpers/coordination-fixture";
import { everyRow } from "../helpers/integrations-security-fixture";
import { isolationApi } from "../helpers/isolation-fixture";

// TASK-112 recorded oversight and lost access (AC-21, `HM-R3`, DEC-036):
// a message leaves only for a room member or with its audit row.

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  fixture = await setupConversationFixture();
}, 60_000);

beforeEach(async () => {
  await resetConversationRows(fixture);
  await insertMessages([
    { id: "root", room: ROOMS.delivery, sequence: 1, body: "Private root" },
    { id: "reply", room: ROOMS.delivery, sequence: 2, root: "root", body: "Private reply" },
    { id: "design-root", room: ROOMS.design, sequence: 1 },
    { id: "dm-staff-root", room: ROOMS.dmStaff, sequence: 1 },
    { id: "dm-owner-root", room: ROOMS.dmOwner, sequence: 1 },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DROP TRIGGER IF EXISTS refuse_oversight").run();
});

const HISTORY = messagesPath(ROOMS.delivery);
const THREAD = messagesPath(ROOMS.delivery, "?rootId=root");
const run = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .run();

describe("oversight", () => {
  it("records identifiers only, once per hour for history and thread together", async () => {
    // One hour for the whole test, whenever it runs.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T10:59:59.900Z"));
    const history = await readHistory(fixture.owner, ROOMS.delivery);
    expect(history.items.map(({ text }) => text)).toEqual(["Private root"]);
    const row = {
      actor_id: fixture.owner.userId,
      transport: "web",
      resource_type: "conversation",
      resource_id: ROOMS.delivery,
      resource_version: 1,
      payload_json: "{}",
      occurred_at: "2026-12-27T10:59:59Z",
    };
    expect(await oversightRows()).toEqual([row]);
    const thread = await readHistory(fixture.owner, ROOMS.delivery, "?rootId=root");
    expect(thread.items.map(({ text }) => text)).toEqual(["Private reply"]);
    // No choice of their own to show, unlike a member without one.
    expect(thread.thread?.subscription).toBeNull();
    await readHistory(fixture.owner, ROOMS.delivery);
    expect(await oversightRows()).toEqual([row]);

    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T11:00:00.000Z"));
    await readHistory(fixture.owner, ROOMS.delivery, "?rootId=root");
    await readHistory(fixture.owner, ROOMS.delivery);
    expect(await oversightRows()).toEqual([row, { ...row, occurred_at: "2026-12-27T11:00:00Z" }]);
    // Another room has its own record.
    await readHistory(fixture.owner, ROOMS.design);
    expect((await oversightRows()).map(({ resource_id }) => resource_id).sort()).toEqual([ROOMS.delivery, ROOMS.delivery, ROOMS.design]);
  });

  it("writes one row for reads at the same time", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T10:30:00Z"));
    const answers = await Promise.all(Array.from({ length: 8 }, (_, index) => conversationApi(fixture.owner, index % 2 === 0 ? HISTORY : THREAD)));
    expect(answers.map(({ status }) => status)).toEqual(Array(8).fill(200));
    expect(await oversightRows()).toHaveLength(1);
  });

  it("records an empty room too, and nothing but the audit row changes", async () => {
    await run("DELETE FROM message WHERE conversation_id = ?", ROOMS.design);
    const before = await everyRow();
    expect(before.audit_event).toEqual([]);
    expect((await readHistory(fixture.owner, ROOMS.design)).items).toEqual([]);
    const after = await everyRow();
    expect(after.audit_event).toHaveLength(1);
    expect({ ...after, audit_event: [] }).toEqual(before);
  });

  it("does not apply to a member, to the owner in the team or to a project discussion", async () => {
    await readHistory(fixture.deliveryStaff, ROOMS.delivery);
    await readHistory(fixture.deliveryDirector, ROOMS.delivery, "?rootId=root");
    await readHistory(fixture.owner, ROOMS.shared);
    await run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", COORD_TEAMS.delivery, fixture.owner.userId);
    const thread = await readHistory(fixture.owner, ROOMS.delivery, "?rootId=root");
    expect(thread.thread?.subscription).toEqual({ choice: null, version: 0 });
    expect(await oversightRows()).toEqual([]);
  });

  it("leaves no row when the root or the window message is not there", async () => {
    const before = await everyRow();
    for (const query of ["?rootId=design-root", "?rootId=reply", "?rootId=absent", "?around=design-root", "?rootId=root&after=root"]) {
      await expectApiError(await conversationApi(fixture.owner, messagesPath(ROOMS.delivery, query)), 404, "NOT_FOUND");
    }
    await expectApiError(await conversationApi(fixture.owner, messagesPath("absent")), 404, "NOT_FOUND");
    expect(await everyRow()).toEqual(before);
  });

  it("gives nobody a direct message, neither its people nor the owner, and records nothing", async () => {
    const before = await everyRow();
    for (const member of [fixture.deliveryStaff, fixture.opsStaff, fixture.owner]) {
      for (const [room, root] of [[ROOMS.dmStaff, "dm-staff-root"], [ROOMS.dmOwner, "dm-owner-root"]] as const) {
        await expectApiError(await conversationApi(member, messagesPath(room)), 404, "NOT_FOUND");
        await expectApiError(await conversationApi(member, messagesPath(room, `?rootId=${root}`)), 404, "NOT_FOUND");
      }
    }
    expect(await everyRow()).toEqual(before);
  });

  it("answers 503 without a message when the record cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await run(
      `CREATE TRIGGER refuse_oversight BEFORE INSERT ON audit_event WHEN NEW.action = 'conversation.oversight_read'
       BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`,
    );
    for (const path of [HISTORY, THREAD]) {
      const response = await conversationApi(fixture.owner, path);
      expect(await response.clone().text()).not.toContain("Private");
      await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    }
    expect(await oversightRows()).toEqual([]);
    // Members do not depend on it.
    expect((await readHistory(fixture.deliveryStaff, ROOMS.delivery)).items).toHaveLength(1);
  });
});

describe("the messages statement alone", () => {
  // The probe refuses the same reads first, so only this shows that the statement with the text holds by itself (`HM-R3`).
  const AT = "2026-12-27T10:30:00Z";
  const NEXT_HOUR = "2026-12-27T11:00:00Z";
  const rowsFor = async (actorId: string, room: string, rootId?: string, at = AT) => {
    const query = { limit: 30, ...(rootId !== undefined && { rootId }) };
    const { messages } = messageHistorySql({ actorId, actorIsOwner: true, conversationId: room, query, nowMs: Date.parse(at) });
    const [rows] = await readScopedRows<[{ id: string }[]]>(env.DB, [messages]);
    return rows.map(({ id }) => id);
  };
  const record = (actorId: string, room: string) =>
    run(
      `INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at)
       VALUES (?, ?, 'web', 'conversation.oversight_read', 'conversation', ?, 1, ?, '{}', '2026-12-27T10:00:00Z')`,
      crypto.randomUUID(), actorId, room, crypto.randomUUID(),
    );
  const setMember = (userId: string, column: "role" | "status", value: string) => run(`UPDATE member SET ${column} = ? WHERE user_id = ?`, value, userId);

  it("needs the active owner's own record of this room and hour", async () => {
    const owner = fixture.owner.userId;
    expect(await rowsFor(owner, ROOMS.delivery)).toEqual([]);
    await record(owner, ROOMS.delivery);
    expect(await rowsFor(owner, ROOMS.delivery)).toEqual(["root"]);
    expect(await rowsFor(owner, ROOMS.delivery, "root")).toEqual(["root", "reply"]);

    expect(await rowsFor(owner, ROOMS.delivery, undefined, NEXT_HOUR)).toEqual([]);
    expect(await rowsFor(owner, ROOMS.design)).toEqual([]);
    await setMember(COORD_USERS.opsStaff, "role", "owner");
    expect(await rowsFor(COORD_USERS.opsStaff, ROOMS.delivery)).toEqual([]);
    for (const [column, lost, kept] of [["status", "suspended", "active"], ["role", "director", "owner"]] as const) {
      await setMember(owner, column, lost);
      expect(await rowsFor(owner, ROOMS.delivery), lost).toEqual([]);
      expect(await rowsFor(owner, ROOMS.delivery, "root"), lost).toEqual([]);
      await setMember(owner, column, kept);
    }
    expect(await rowsFor(owner, ROOMS.delivery)).toEqual(["root"]);
  });

  it("gives nothing of a direct message or for a root that is none of this room, whatever is recorded", async () => {
    const owner = fixture.owner.userId;
    for (const room of [ROOMS.delivery, ROOMS.dmOwner, ROOMS.dmStaff]) await record(owner, room);
    for (const actorId of [owner, COORD_USERS.deliveryStaff]) {
      expect(await rowsFor(actorId, ROOMS.dmOwner)).toEqual([]);
      expect(await rowsFor(actorId, ROOMS.dmOwner, "dm-owner-root")).toEqual([]);
      expect(await rowsFor(actorId, ROOMS.dmStaff)).toEqual([]);
      for (const root of ["reply", "design-root", "absent"]) expect(await rowsFor(actorId, ROOMS.delivery, root), root).toEqual([]);
    }
  });

  it("needs an active member of the team", async () => {
    const staff = COORD_USERS.deliveryStaff;
    expect(await rowsFor(COORD_USERS.opsStaff, ROOMS.delivery)).toEqual([]);
    expect(await rowsFor(staff, ROOMS.delivery, "root")).toEqual(["root", "reply"]);
    await setMember(staff, "status", "suspended");
    expect(await rowsFor(staff, ROOMS.delivery)).toEqual([]);
    expect(await rowsFor(staff, ROOMS.delivery, "root")).toEqual([]);
  });
});

it("reads a room or thread in exactly one batch, with nothing after it", async () => {
  // Access that changes between two calls would give an empty list or an unrecorded message.
  for (const path of [HISTORY, THREAD]) {
    for (const [member, statements] of [[fixture.deliveryStaff, 2], [fixture.owner, 3]] as const) {
      const watched = watchRoomRead();
      expect((await conversationApi(member, path, { DB: watched.DB })).status).toBe(200);
      expect(watched.calls).toEqual([...Array<string>(statements).fill("prepare"), `batch ${statements}`]);
    }
  }
});

describe("access lost after the session gate", () => {
  const ownerIs = (column: "role" | "status", value: string) => () =>
    run(`UPDATE member SET ${column} = ? WHERE user_id = ?`, value, fixture.owner.userId);

  it.each([
    ["suspended", "status", "suspended"],
    ["demoted", "role", "director"],
  ] as const)("an owner %s in between gets 404, with or without a record of this hour", async (_case, column, value) => {
    // One hour for both reads, so the record is of this hour.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T10:59:59.900Z"));
    for (const recorded of [false, true]) {
      for (const path of [HISTORY, THREAD]) {
        await resetOwner();
        if (recorded) expect((await conversationApi(fixture.owner, path)).status).toBe(200);
        const race = changeBeforeRoomRead(ownerIs(column, value));
        const response = await conversationApi(fixture.owner, path, { DB: race.DB });
        expect(race.fired()).toBe(true);
        await expectApiError(response, 404, "NOT_FOUND");
        expect(await oversightRows()).toHaveLength(recorded ? 1 : 0);
      }
    }
  });

  async function resetOwner(): Promise<void> {
    await run("UPDATE member SET role = 'owner', status = 'active' WHERE user_id = ?", fixture.owner.userId);
    await run("DELETE FROM audit_event");
  }

  it("a member removed in between gets 404, not an empty list", async () => {
    for (const [room, query] of [[ROOMS.delivery, ""], [ROOMS.delivery, "?rootId=root"], [ROOMS.archived, ""]] as const) {
      await run("INSERT OR IGNORE INTO team_membership (team_id, user_id) VALUES (?, ?)", COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
      const race = changeBeforeRoomRead(() => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff));
      await expectApiError(await conversationApi(fixture.deliveryStaff, messagesPath(room, query), { DB: race.DB }), 404, "NOT_FOUND");
      expect(race.fired()).toBe(true);
    }
  });

  it("a member suspended in between gets 404 although their team row stays", async () => {
    for (const path of [HISTORY, THREAD]) {
      await run("UPDATE member SET status = 'active' WHERE user_id = ?", COORD_USERS.deliveryStaff);
      const race = changeBeforeRoomRead(() => run("UPDATE member SET status = 'suspended' WHERE user_id = ?", COORD_USERS.deliveryStaff));
      await expectApiError(await conversationApi(fixture.deliveryStaff, path, { DB: race.DB }), 404, "NOT_FOUND");
      expect(race.fired()).toBe(true);
    }
  });

  it("someone promoted to owner in between gets 404 rather than an unrecorded read, and each owner has their own record", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T10:30:00Z"));
    const race = changeBeforeRoomRead(() => run("UPDATE member SET role = 'owner' WHERE user_id = ?", COORD_USERS.opsStaff));
    await expectApiError(await conversationApi(fixture.opsStaff, HISTORY, { DB: race.DB }), 404, "NOT_FOUND");
    expect(race.fired()).toBe(true);
    expect((await readHistory(fixture.opsStaff, ROOMS.delivery)).items).toHaveLength(1);
    expect((await oversightRows()).map(({ actor_id }) => actor_id)).toEqual([COORD_USERS.opsStaff]);
    // The record of one owner does not cover another in the same hour.
    await readHistory(fixture.owner, ROOMS.delivery);
    expect((await oversightRows()).map(({ actor_id }) => actor_id).sort()).toEqual([COORD_USERS.opsStaff, fixture.owner.userId].sort());
  });
});

describe("offboarding and restore", () => {
  const LIST = "/api/v1/conversations";

  it("denies the next request of the same session", async () => {
    const staff = fixture.deliveryStaff;
    await readHistory(staff, ROOMS.delivery);
    const removed = await isolationApi(fixture.owner, "DELETE", `/api/v1/teams/${COORD_TEAMS.delivery}/members/${staff.userId}`, { expectedVersion: 1 });
    expect(removed.status, await removed.text()).toBe(200);
    for (const path of [HISTORY, THREAD, `${LIST}/${ROOMS.delivery}`]) {
      await expectApiError(await conversationApi(staff, path), 404, "NOT_FOUND");
    }
    expect(await (await conversationApi(staff, LIST)).json()).toEqual({ ok: true, items: [], nextCursor: null });

    await readHistory(fixture.dualStaff, ROOMS.delivery);
    await run("UPDATE member SET status = 'suspended' WHERE user_id = ?", COORD_USERS.dualStaff);
    for (const path of [LIST, HISTORY, THREAD]) {
      await expectApiError(await conversationApi(fixture.dualStaff, path), 403, "FORBIDDEN");
    }
  });

  it("a restored snapshot brings back a revoked member until the revocation is applied again", async () => {
    const staff = fixture.deliveryStaff;
    const revoke = async () => {
      const response = await isolationApi(fixture.owner, "DELETE", `/api/v1/teams/${COORD_TEAMS.delivery}/members/${staff.userId}`, { expectedVersion: 1 });
      expect(response.status, await response.text()).toBe(200);
    };
    await run("UPDATE team SET version = 1");
    const snapshot = await everyRow();
    await revoke();
    await expectApiError(await conversationApi(staff, HISTORY), 404, "NOT_FOUND");

    await restore(snapshot);
    expect(await everyRow()).toEqual(snapshot);
    // Why traffic stays closed until then: the snapshot still has the membership.
    expect((await readHistory(staff, ROOMS.delivery)).items).toHaveLength(1);
    await revoke();
    for (const path of [HISTORY, THREAD]) {
      await expectApiError(await conversationApi(staff, path), 404, "NOT_FOUND");
    }
    expect((await readHistory(fixture.deliveryDirector, ROOMS.delivery)).items).toHaveLength(1);
  });

  /** Replaces every row of the database with those of `snapshot`. */
  async function restore(snapshot: Awaited<ReturnType<typeof everyRow>>): Promise<void> {
    const tables = Object.fromEntries(Object.entries(snapshot).filter(([name]) => name !== "R2 objects"));
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = on"),
      ...Object.keys(tables).map((table) => env.DB.prepare(`DELETE FROM "${table}"`)),
      ...Object.entries(tables).flatMap(([table, rows]) =>
        (rows as Record<string, unknown>[]).map((row) =>
          env.DB.prepare(
            `INSERT INTO "${table}" (${Object.keys(row).map((column) => `"${column}"`).join()}) VALUES (${Object.keys(row).map(() => "?").join()})`,
          ).bind(...Object.values(row)),
        ),
      ),
    ]);
  }
});
