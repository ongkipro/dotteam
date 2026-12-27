import {
  CONVERSATION_NAME_TAKEN_MESSAGE,
  conversationCommandResponseSchema,
  openConversationResponseSchema,
  type ConversationCommandResponse,
  type OpenConversationResponse,
} from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_NOT_SAVED_MESSAGE, retryAfterSeconds } from "../../src/lib/conversations/room-commands";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { ROOMS, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { fillRateWindow, run, withinOneWindow } from "../helpers/db-mutation-conversation-fixture";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-194 room commands (`api.conversation-rooms`, AC-21, `HM-R2`, DEC-036):
// open, rename and archive. Every refusal and every opening of an existing
// room is compared over all rows of all tables. Races are made with a barrier
// or a change right before the guarded write, never with timing.

const OPEN = "/api/v1/conversations";
const roomPath = (id: string) => `${OPEN}/${id}`;
const archivePath = (id: string) => `${OPEN}/${id}/archive`;
const channel = (name: string, teamId: string = COORD_TEAMS.delivery) => ({ kind: "team", teamId, name });
const discussion = (projectId: string) => ({ kind: "project", projectId });

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
}, 60_000);

const reset = async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM mutation_receipt"), env.DB.prepare("DELETE FROM outbox_event")]);
  await resetConversationRows(fixture);
};
beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

interface SendOptions {
  key?: string | null;
  env?: Partial<Env>;
}

/** One command as `member`; a new key unless one is given, none for `null`. */
function send(member: CoordinationApiMember, method: "POST" | "PATCH", path: string, body: unknown, options: SendOptions = {}): Promise<Response> {
  const { key = crypto.randomUUID() } = options;
  return callWorker(path, {
    method,
    body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
    workerEnv: { ...env, ...options.env },
  });
}
const open = (member: CoordinationApiMember, body: unknown, options?: SendOptions) => send(member, "POST", OPEN, body, options);
const rename = (member: CoordinationApiMember, id: string, name: string, expectedVersion = 1, options?: SendOptions) =>
  send(member, "PATCH", roomPath(id), { name, expectedVersion }, options);
const archive = (member: CoordinationApiMember, id: string, expectedVersion = 1, options?: SendOptions) =>
  send(member, "POST", archivePath(id), { expectedVersion }, options);

async function bodyOf(response: Response, status: number): Promise<unknown> {
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(status);
  return JSON.parse(text);
}
const opened = async (response: Response, status: 200 | 201): Promise<OpenConversationResponse> =>
  openConversationResponseSchema.parse(await bodyOf(response, status));
const changed = async (response: Response): Promise<ConversationCommandResponse> =>
  conversationCommandResponseSchema.parse(await bodyOf(response, 200));

/** Runs `act` and proves that no row of any table changed. */
async function withoutEffect<T>(act: () => Promise<T>): Promise<T> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

/** The real D1, but `gate` runs right before the first batch after a statement that matches `pattern`. */
function beforeBatch(pattern: RegExp, gate: () => Promise<unknown>): { DB: D1Database; fired: () => boolean } {
  let pending = false;
  let done = false;
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          pending ||= pattern.test(query);
          return target.prepare(query);
        };
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (pending && !done) {
            done = true;
            await gate();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { DB, fired: () => done };
}
const GUARDED_WRITE = /INSERT INTO "?mutation_receipt"?/;

/** `count` databases whose guarded writes start only when all of them are ready to. */
function writeTogether(count: number): { DB: D1Database; fired: () => boolean }[] {
  let release: () => void = () => undefined;
  const allReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = 0;
  return Array.from({ length: count }, () =>
    beforeBatch(GUARDED_WRITE, () => {
      waiting += 1;
      if (waiting === count) release();
      return allReady;
    }),
  );
}

const all = async <Row>(text: string, ...values: unknown[]) => (await env.DB.prepare(text).bind(...values).all<Row>()).results;
const roomsNamed = (key: string) => all<{ id: string }>("SELECT id FROM conversation WHERE name_normalized = ?", key);
const quota = async () =>
  (await all<{ n: number }>("SELECT request_count AS n FROM conversation_rate_limit WHERE bucket_kind = 'team_room_create'")).map(({ n }) => n);
/** Leaves `left` places in the leader's window. */
async function leaveQuota(userId: string, left: number): Promise<void> {
  await fillRateWindow("team_room_create", userId, userId);
  await run("UPDATE conversation_rate_limit SET request_count = request_count - ?", left);
}

describe("opening a channel", () => {
  it("creates it once with its audit row, event and quota, and replays the same answer", async () => {
    const { deliveryDirector: director } = fixture;
    const key = "open-1";
    const response = await open(director, channel("  Launch   Plan "), { key });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await opened(response, 201);
    const { id } = body.conversation;
    expect(body).toEqual({
      ok: true,
      mutationId: expect.stringMatching(/./),
      conversation: {
        id,
        kind: "team",
        name: "Launch   Plan",
        team: { id: COORD_TEAMS.delivery, name: "Team delivery" },
        access: "member",
        readOnlyReason: null,
        version: 1,
        members: expect.arrayContaining([{ id: director.userId, name: director.name }]),
        allowedActions: { post: true, rename: true, archive: true },
      },
    });
    expect(await all("SELECT kind, team_id, name, name_normalized, project_id, archived_at, created_by_user_id, version, last_mutation_id FROM conversation WHERE id = ?", id)).toEqual([
      {
        kind: "team",
        team_id: COORD_TEAMS.delivery,
        name: "Launch   Plan",
        name_normalized: "launch plan",
        project_id: null,
        archived_at: null,
        created_by_user_id: director.userId,
        version: 1,
        last_mutation_id: body.mutationId,
      },
    ]);
    const event = { mutation_id: body.mutationId, resource_type: "conversation", resource_id: id, resource_version: 1 };
    expect(await all("SELECT mutation_id, resource_type, resource_id, resource_version, action, actor_id, transport FROM audit_event")).toEqual([
      { ...event, action: "conversation.created", actor_id: director.userId, transport: "web" },
    ]);
    expect(await all("SELECT event_type FROM outbox_event")).toEqual([{ event_type: "conversation.created" }]);
    expect(await quota()).toEqual([1]);

    await withoutEffect(async () => {
      expect(await opened(await open(director, channel("Launch   Plan"), { key }), 201)).toEqual(body);
      await expectApiError(await open(director, channel("Launch two"), { key }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
  });

  it("lets the owner open one for any team, under oversight and without a recorded read", async () => {
    const { conversation } = await opened(await open(fixture.owner, channel("Launch", COORD_TEAMS.design)), 201);
    expect(conversation).toMatchObject({ access: "oversight", allowedActions: { post: false, rename: true, archive: true } });
    expect(await all("SELECT action FROM audit_event")).toEqual([{ action: "conversation.created" }]);
  });

  it("refuses the 11th in an hour, but not a replay, an existing channel, a discussion or another leader", async () => {
    const { deliveryDirector: director } = fixture;
    await withinOneWindow("team_room_create", async () => {
      await reset();
      const bodies: OpenConversationResponse[] = [];
      for (let index = 1; index <= 10; index += 1) {
        bodies.push(await opened(await open(director, channel(`Room ${index}`), { key: `room-${index}` }), 201));
      }
      expect(await quota()).toEqual([10]);
      await withoutEffect(async () => {
        const refused = await open(director, channel("Room 11"));
        const wait = Number(refused.headers.get("Retry-After"));
        await expectApiError(refused, 429, "RATE_LIMITED");
        const left = 3600 - (Math.floor(Date.now() / 1000) % 3600);
        expect(wait).toBeGreaterThanOrEqual(left);
        expect(wait).toBeLessThanOrEqual(left + 60);
        expect(await opened(await open(director, channel("Room 10"), { key: "room-10" }), 201)).toEqual(bodies[9]);
        // A new key, and the name in another spelling.
        expect(await opened(await open(director, channel(" room   3")), 200)).toEqual({ ...bodies[2], mutationId: null });
      });
      await opened(await open(director, discussion(COORD_PROJECTS.delivery)), 201);
      await opened(await open(fixture.owner, channel("Room 11")), 201);
      expect((await quota()).sort((a, b) => a - b)).toEqual([1, 10]);
    });
  });

  it("commits exactly 10 of 12 parallel new channels", async () => {
    const statuses = await withinOneWindow("team_room_create", async () => {
      await reset();
      const databases = writeTogether(12);
      const responses = await Promise.all(databases.map(({ DB }, index) => open(fixture.deliveryDirector, channel(`Burst ${index}`), { env: { DB } })));
      expect(databases.every(({ fired }) => fired())).toBe(true);
      return responses.map(({ status }) => status).sort();
    });
    expect(statuses).toEqual([...Array<number>(10).fill(201), 429, 429]);
    expect(await quota()).toEqual([10]);
    expect(await all("SELECT id FROM conversation WHERE name LIKE 'Burst %'")).toHaveLength(10);
  });

  it("says how long the window of the request still lasts", () => {
    const hour = 3_600_000;
    expect(retryAfterSeconds("team_room_create", 5 * hour, 5 * hour)).toBe(3600);
    expect(retryAfterSeconds("team_room_create", 5 * hour, 6 * hour - 1)).toBe(1);
    // The window ended during the request, so the next one is open now, not in an hour.
    expect(retryAfterSeconds("team_room_create", 6 * hour - 1, 6 * hour + 5)).toBe(1);
    expect(retryAfterSeconds("message_send", 90_000, 100_500)).toBe(20);
  });
});

describe("opening what exists", () => {
  it("returns an archived channel and the discussion of a closed project as read-only, with nothing written", async () => {
    const none = { post: false, rename: false, archive: false };
    await withinOneWindow("team_room_create", async () => {
      await reset();
      await fillRateWindow("team_room_create", COORD_USERS.deliveryDirector, COORD_USERS.deliveryDirector);
      await withoutEffect(async () => {
        for (const [body, id, readOnlyReason] of [
          [channel("ARCHIVED channel"), ROOMS.archived, "CONVERSATION_ARCHIVED"],
          [discussion(COORD_PROJECTS.archive), ROOMS.closed, "PROJECT_CLOSED"],
        ] as const) {
          const answer = await opened(await open(fixture.deliveryDirector, body), 200);
          expect(answer).toMatchObject({ mutationId: null, conversation: { id, readOnlyReason, allowedActions: none } });
        }
        const shared = await opened(await open(fixture.designCto, discussion(COORD_PROJECTS.shared)), 200);
        expect(shared).toMatchObject({ mutationId: null, conversation: { id: ROOMS.shared, readOnlyReason: null } });
      });
    });
  });

  it.each([
    ["a channel", () => channel("Raced"), null],
    ["a channel at the last place of the window", () => channel("Raced"), 1],
    ["a discussion", () => discussion(COORD_PROJECTS.delivery), null],
  ] as const)("gives two parallel openers of %s one room", async (_case, body, left) => {
    const { rooms, responses } = await withinOneWindow("team_room_create", async () => {
      await reset();
      if (left !== null) await leaveQuota(COORD_USERS.deliveryDirector, left);
      const before = await all("SELECT id FROM conversation");
      const databases = writeTogether(2);
      const answers = await Promise.all(databases.map(({ DB }) => open(fixture.deliveryDirector, body(), { env: { DB } })));
      expect(databases.every(({ fired }) => fired())).toBe(true);
      return { rooms: before, responses: answers };
    });
    const [existing, created] = responses.toSorted((a, b) => a.status - b.status);
    const winner = await opened(created!, 201);
    expect(await opened(existing!, 200)).toEqual({ ...winner, mutationId: null });
    expect(await all("SELECT id FROM conversation")).toHaveLength(rooms.length + 1);
    expect(await all("SELECT mutation_id FROM audit_event")).toEqual([{ mutation_id: winner.mutationId }]);
    if (left !== null) expect(await quota()).toContain(10);
  });

  it("gives two parallel requests with one key the same answer", async () => {
    const databases = writeTogether(2);
    const [first, second] = await Promise.all(
      databases.map(({ DB }) => open(fixture.deliveryDirector, channel("Raced"), { key: "one", env: { DB } })),
    );
    expect(await opened(first!, 201)).toEqual(await opened(second!, 201));
    expect(await roomsNamed("raced")).toHaveLength(1);
    expect(await quota()).toEqual([1]);
  });

  it("answers the discussion that was opened while its project closed", async () => {
    const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
      await run("INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES ('meanwhile', 'project', ?, ?)", COORD_PROJECTS.delivery, fixture.owner.userId);
      await run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.delivery);
    });
    const answer = await opened(await open(fixture.deliveryDirector, discussion(COORD_PROJECTS.delivery), { env: { DB } }), 200);
    expect(fired()).toBe(true);
    expect(answer).toMatchObject({ mutationId: null, conversation: { id: "meanwhile", readOnlyReason: "PROJECT_CLOSED" } });
  });

  it("tells nothing of the room to a leader who lost the team before it is read again", async () => {
    const { DB, fired } = beforeBatch(/CROSS JOIN "user"/, () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector));
    const response = await open(fixture.deliveryDirector, channel("Delivery channel"), { env: { DB } });
    expect(fired()).toBe(true);
    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { body: [CONVERSATION_NOT_SAVED_MESSAGE] } });
  });
});

describe("who may open", () => {
  it("answers another team and an unknown one alike to a leader, and an unknown one with 404 to the owner", async () => {
    // A full window and an existing name change nothing.
    await withinOneWindow("team_room_create", async () => {
      await reset();
      await fillRateWindow("team_room_create", COORD_USERS.deliveryDirector, COORD_USERS.deliveryDirector);
      await fillRateWindow("team_room_create", fixture.owner.userId, fixture.owner.userId);
      await withoutEffect(async () => {
        for (const teamId of [COORD_TEAMS.design, "absent"]) {
          await expectApiError(await open(fixture.deliveryDirector, channel("Design channel", teamId)), 403, "FORBIDDEN");
        }
        await expectApiError(await open(fixture.owner, channel("Launch", "absent")), 404, "NOT_FOUND");
        await expectApiError(await open(fixture.deliveryStaff, channel("Launch")), 403, "FORBIDDEN");
        await expectApiError(await open(fixture.deliveryStaff, channel("Delivery channel")), 403, "FORBIDDEN");
      });
    });
  });

  it("answers a hidden project like an unknown one, a visible one without authority with 403 and a closed one with 422", async () => {
    await run("DELETE FROM conversation WHERE id = ?", ROOMS.closed);
    await withoutEffect(async () => {
      for (const member of [fixture.deliveryDirector, fixture.deliveryStaff]) {
        for (const projectId of [COORD_PROJECTS.designPrivate, COORD_PROJECTS.ops, "absent"]) {
          await expectApiError(await open(member, discussion(projectId)), 404, "NOT_FOUND");
        }
      }
      for (const projectId of [COORD_PROJECTS.shared, COORD_PROJECTS.delivery, COORD_PROJECTS.archive]) {
        await expectApiError(await open(fixture.deliveryStaff, discussion(projectId)), 403, "FORBIDDEN");
      }
      for (const member of [fixture.deliveryDirector, fixture.owner]) {
        await expectApiError(await open(member, discussion(COORD_PROJECTS.archive)), 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" });
      }
    });
  });

  it("withholds the receipt from a leader who lost the authority", async () => {
    await opened(await open(fixture.deliveryDirector, channel("Launch"), { key: "kept" }), 201);
    await opened(await open(fixture.deliveryDirector, discussion(COORD_PROJECTS.delivery), { key: "kept-2" }), 201);
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    await withoutEffect(async () => {
      await expectApiError(await open(fixture.deliveryDirector, channel("Launch"), { key: "kept" }), 403, "FORBIDDEN");
      await expectApiError(await open(fixture.deliveryDirector, discussion(COORD_PROJECTS.delivery), { key: "kept-2" }), 403, "FORBIDDEN");
    });
  });
});

describe("rename and archive", () => {
  it("renames once and replays the answer, with the room as it is now", async () => {
    const { deliveryDirector: director } = fixture;
    const body = await changed(await rename(director, ROOMS.delivery, " New  name ", 1, { key: "rename" }));
    expect(body).toMatchObject({ version: 2, conversation: { id: ROOMS.delivery, name: "New  name", version: 2, readOnlyReason: null } });
    expect(await all("SELECT name, name_normalized, version, last_mutation_id FROM conversation WHERE id = ?", ROOMS.delivery)).toEqual([
      { name: "New  name", name_normalized: "new name", version: 2, last_mutation_id: body.mutationId },
    ]);
    expect(await all("SELECT action, resource_id, resource_version, actor_id FROM audit_event")).toEqual([
      { action: "conversation.renamed", resource_id: ROOMS.delivery, resource_version: 2, actor_id: director.userId },
    ]);
    const archived = await changed(await archive(fixture.owner, ROOMS.delivery, 2, { key: "archive" }));
    await withoutEffect(async () => {
      expect(await changed(await rename(director, ROOMS.delivery, "New  name", 1, { key: "rename" }))).toEqual({
        ...body,
        conversation: { ...archived.conversation, access: "member" },
      });
      await expectApiError(await rename(director, ROOMS.delivery, "Other", 1, { key: "rename" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
  });

  it("archives a channel, also for the owner outside its team, and leaves its messages", async () => {
    await run(
      "INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized) VALUES ('kept', ?, 1, ?, 'Kept', 'kept')",
      ROOMS.delivery,
      COORD_USERS.deliveryStaff,
    );
    const body = await changed(await archive(fixture.owner, ROOMS.delivery, 1, { key: "archive" }));
    expect(body).toMatchObject({
      version: 2,
      conversation: { access: "oversight", readOnlyReason: "CONVERSATION_ARCHIVED", allowedActions: { post: false, rename: false, archive: false } },
    });
    expect(await all("SELECT archived_at IS NOT NULL AS archived, archived_by_user_id, name FROM conversation WHERE id = ?", ROOMS.delivery)).toEqual([
      { archived: 1, archived_by_user_id: fixture.owner.userId, name: "Delivery channel" },
    ]);
    expect(await all("SELECT id FROM message")).toEqual([{ id: "kept" }]);
    // Only the command is recorded: its answer holds no message, so it is no oversight read.
    expect(await all("SELECT action FROM audit_event")).toEqual([{ action: "conversation.archived" }]);
    // The retry comes later, so it would archive at another instant.
    const later = Date.now() + 5_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    await withoutEffect(async () => {
      expect(await changed(await archive(fixture.owner, ROOMS.delivery, 1, { key: "archive" }))).toEqual(body);
    });
  });

  const COMMANDS = [
    ["rename", (member: CoordinationApiMember, id: string, version?: number, options?: SendOptions) => rename(member, id, "Changed", version, options)],
    ["archive", archive],
  ] as const;

  it.each(COMMANDS)("%s withholds the receipt from a leader who lost the authority or the team", async (_name, command) => {
    const director = fixture.deliveryDirector;
    await changed(await command(director, ROOMS.delivery, 1, { key: "kept" }));
    await setMemberRole(director.userId, "staff");
    await withoutEffect(async () => {
      await expectApiError(await command(director, ROOMS.delivery, 1, { key: "kept" }), 403, "FORBIDDEN");
    });
    await setMemberRole(director.userId, "director");
    await removeTeamMembership(COORD_TEAMS.delivery, director.userId);
    await withoutEffect(async () => {
      await expectApiError(await command(director, ROOMS.delivery, 1, { key: "kept" }), 404, "NOT_FOUND");
    });
  });

  it.each(COMMANDS)("%s refuses a used key with another version or another room", async (_name, command) => {
    await changed(await command(fixture.owner, ROOMS.delivery, 1, { key: "used" }));
    await withoutEffect(async () => {
      for (const [id, version] of [[ROOMS.delivery, 2], [ROOMS.design, 1]] as const) {
        await expectApiError(await command(fixture.owner, id, version, { key: "used" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
    });
  });

  it("lets a CTO open, rename and archive channels of the own team only", async () => {
    const cto = fixture.designCto;
    await opened(await open(cto, channel("CTO channel", COORD_TEAMS.design)), 201);
    expect(await changed(await rename(cto, ROOMS.design, "Renamed"))).toMatchObject({ version: 2, conversation: { name: "Renamed" } });
    expect(await changed(await archive(cto, ROOMS.design, 2))).toMatchObject({ version: 3, conversation: { readOnlyReason: "CONVERSATION_ARCHIVED" } });
    await withoutEffect(async () => {
      await expectApiError(await open(cto, channel("Launch")), 403, "FORBIDDEN");
      await expectApiError(await rename(cto, ROOMS.delivery, "Renamed"), 404, "NOT_FOUND");
    });
  });

  it.each(COMMANDS)("%s answers a hidden, a direct and an unknown room alike, and a member without authority with 403", async (_name, command) => {
    await withoutEffect(async () => {
      for (const id of [ROOMS.design, ROOMS.designPrivate, ROOMS.dmStaff, ROOMS.dmOwner, "absent", "x".repeat(129)]) {
        await expectApiError(await command(fixture.deliveryDirector, id), 404, "NOT_FOUND");
        // Also with a stale version, which must not tell that the room exists.
        await expectApiError(await command(fixture.deliveryDirector, id, 7), 404, "NOT_FOUND");
      }
      await expectApiError(await command(fixture.owner, ROOMS.dmOwner), 404, "NOT_FOUND");
      for (const id of [ROOMS.delivery, ROOMS.archived, ROOMS.shared, ROOMS.closed]) {
        await expectApiError(await command(fixture.deliveryStaff, id, 7), 403, "FORBIDDEN");
      }
    });
  });

  it.each(COMMANDS)("%s refuses a stale version, then an archived channel and every discussion", async (_name, command) => {
    await withoutEffect(async () => {
      for (const id of [ROOMS.delivery, ROOMS.archived, ROOMS.shared, ROOMS.closed]) {
        await expectApiError(await command(fixture.deliveryDirector, id, 2), 409, "VERSION_CONFLICT");
      }
      await expectApiError(await command(fixture.deliveryDirector, ROOMS.archived), 422, "TRANSITION_REJECTED", { reason: "CONVERSATION_ARCHIVED" });
      for (const member of [fixture.deliveryDirector, fixture.owner]) {
        for (const id of [ROOMS.shared, ROOMS.closed]) {
          await expectApiError(await command(member, id), 422, "TRANSITION_REJECTED", { reason: "PROJECT_DISCUSSION" });
        }
      }
    });
  });

  it("refuses a name another channel of the team has, in any spelling, and takes one of another team", async () => {
    await withoutEffect(async () => {
      await expectApiError(await rename(fixture.deliveryDirector, ROOMS.delivery, "archived  CHANNEL"), 422, "VALIDATION_FAILED", {
        fieldErrors: { name: [CONVERSATION_NAME_TAKEN_MESSAGE] },
      });
    });
    expect((await changed(await rename(fixture.deliveryDirector, ROOMS.delivery, "Design channel"))).conversation.name).toBe("Design channel");
  });

  it("commits one of two parallel renames of a version", async () => {
    const databases = writeTogether(2);
    const responses = await Promise.all(databases.map(({ DB }, index) => rename(fixture.deliveryDirector, ROOMS.delivery, `Raced ${index}`, 1, { env: { DB } })));
    const [won, lost] = responses.toSorted((a, b) => a.status - b.status);
    const { conversation } = await changed(won!);
    await expectApiError(lost!, 409, "VERSION_CONFLICT");
    expect(await all("SELECT name, version FROM conversation WHERE id = ?", ROOMS.delivery)).toEqual([{ name: conversation.name, version: 2 }]);
  });
});

describe("a change right before the write", () => {
  const leave = () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
  const demote = () => setMemberRole(COORD_USERS.deliveryDirector, "staff");
  const suspend = () => run("UPDATE member SET status = 'suspended' WHERE user_id = ?", COORD_USERS.deliveryDirector);
  const close = () => run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.delivery);
  const openChannel = (options: SendOptions) => open(fixture.deliveryDirector, channel("Launch"), options);
  const openDiscussion = (options: SendOptions) => open(fixture.deliveryDirector, discussion(COORD_PROJECTS.delivery), options);
  const renameIt = (options: SendOptions) => rename(fixture.deliveryDirector, ROOMS.delivery, "Launch", 1, options);
  const archiveIt = (options: SendOptions) => archive(fixture.deliveryDirector, ROOMS.delivery, 1, options);

  it.each([
    ["leaves the team", "open a channel", leave, openChannel, 403, "FORBIDDEN", {}],
    ["leaves the team", "open a discussion", leave, openDiscussion, 404, "NOT_FOUND", {}],
    ["leaves the team", "rename", leave, renameIt, 404, "NOT_FOUND", {}],
    ["leaves the team", "archive", leave, archiveIt, 404, "NOT_FOUND", {}],
    ["loses the role", "open a channel", demote, openChannel, 403, "FORBIDDEN", {}],
    ["loses the role", "open a discussion", demote, openDiscussion, 403, "FORBIDDEN", {}],
    ["loses the role", "rename", demote, renameIt, 403, "FORBIDDEN", {}],
    ["loses the role", "archive", demote, archiveIt, 403, "FORBIDDEN", {}],
    ["is suspended", "rename", suspend, renameIt, 403, "FORBIDDEN", {}],
    ["sees the project close", "open a discussion", close, openDiscussion, 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" }],
  ] as const)("a leader who %s cannot %s", async (_change, _command, change, command, status, code, details) => {
    let before: unknown;
    const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
      await change();
      before = await everyRow();
    });
    const response = await command({ env: { DB } });
    expect(fired()).toBe(true);
    await expectApiError(response, status, code, details);
    expect(await everyRow()).toEqual(before);
  });
});

describe("the gate and the request", () => {
  const commands = () =>
    [
      ["POST", OPEN, channel("Launch")],
      ["POST", OPEN, discussion(COORD_PROJECTS.delivery)],
      ["PATCH", roomPath(ROOMS.delivery), { name: "Launch", expectedVersion: 1 }],
      ["POST", archivePath(ROOMS.delivery), { expectedVersion: 1 }],
    ] as const;

  it("answers 404 without `rooms`, before the request is judged", async () => {
    await withoutEffect(async () => {
      for (const HYBRID_MESSAGES of ["", "saves,taskLinking,messageSearch"]) {
        for (const [method, path, body] of commands()) {
          for (const sent of [body, { unknown: 1 }]) {
            await expectApiError(await send(fixture.owner, method, path, sent, { env: { HYBRID_MESSAGES } }), 404, "NOT_FOUND");
          }
        }
      }
    });
  });

  it("is closed to a personal token, with the flag on or off, and to nobody's session", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId });
    await withoutEffect(async () => {
      for (const [method, path, body] of commands()) {
        await expectApiError(await patApi(token, path, { method, body }), 403, "FORBIDDEN");
        const headers = { "Content-Type": "application/json", "Idempotency-Key": "token", Origin: AUTH_ORIGIN };
        const off = { ...env, HYBRID_MESSAGES: "" };
        await expectApiError(await callWorker(path, { method, body, headers: { ...headers, Authorization: `Bearer ${token}` }, workerEnv: off }), 403, "FORBIDDEN");
        await expectApiError(await callWorker(path, { method, body, headers }), 401, "AUTH_REQUIRED");
      }
    });
  });

  it("refuses a wrong request with 422 before it looks at the room or the authority", async () => {
    const absent = roomPath("absent");
    await withoutEffect(async () => {
      for (const [method, path, body, field] of [
        ["POST", OPEN, { kind: "dm", userId: "x" }, "kind"],
        ["POST", OPEN, { ...channel("Launch"), projectId: "x" }, "projectId"],
        ["POST", OPEN, { ...discussion(COORD_PROJECTS.delivery), name: "Launch" }, "name"],
        ["POST", OPEN, channel("  "), "name"],
        ["POST", OPEN, channel("x".repeat(121)), "name"],
        ["POST", OPEN, channel("two\nlines"), "name"],
        ["POST", OPEN, "not json", "body"],
        ["PATCH", absent, { name: "Launch" }, "expectedVersion"],
        ["PATCH", absent, { name: "", expectedVersion: 1 }, "name"],
        ["PATCH", absent, { name: "Launch", expectedVersion: 1, archived: true }, "archived"],
        ["POST", archivePath("absent"), { expectedVersion: 0 }, "expectedVersion"],
        ["POST", archivePath("absent"), { expectedVersion: 1, name: "x" }, "name"],
      ] as const) {
        await expectApiError(await send(fixture.deliveryStaff, method, path, body), 422, "VALIDATION_FAILED", {
          fieldErrors: { [field]: [expect.any(String) as string] },
        });
      }
      for (const [method, path, body] of commands()) {
        for (const key of [null, "bad key"]) {
          await expectApiError(await send(fixture.deliveryStaff, method, path, body, { key }), 422, "VALIDATION_FAILED", {
            fieldErrors: { idempotencyKey: [expect.any(String) as string] },
          });
        }
      }
    });
  });
});
