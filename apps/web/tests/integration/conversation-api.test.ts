/// <reference types="vite/client" />
import {
  conversationCapabilitiesResponseSchema,
  conversationDetailResponseSchema,
  conversationListResponseSchema,
  type ConversationDetail,
} from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import wranglerSource from "../../wrangler.jsonc?raw";
import { messageExcerpt } from "../../src/lib/conversations/room-read";
import { expectApiError } from "../helpers/api-envelope";
import { ROOMS, conversationApi, insertMessages, messagesPath, neutral404, oversightRows, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-112 flags, room list and room detail (AC-21, `HM-L1-05`, `HM-R1`,
// `HM-R2`, DEC-036). Reads of messages are in `conversation-api-history` and
// `conversation-api-oversight`.

const LIST = "/api/v1/conversations";
const CAPABILITIES = `${LIST}/capabilities`;
const ROOM_ROUTES = [LIST, `${LIST}/${ROOMS.delivery}`, messagesPath(ROOMS.delivery), messagesPath(ROOMS.delivery, "?rootId=top-1")];
const ALL_ON = { ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: true };
const ALL_OFF = { ok: true, rooms: false, dms: false, saves: false, taskLinking: false, messageSearch: false };

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
}, 60_000);

beforeEach(async () => {
  await resetConversationRows(fixture);
  await insertMessages([{ id: "top-1", room: ROOMS.delivery, sequence: 1 }]);
});

async function capabilities(value?: string) {
  const overrides = value === undefined ? {} : { HYBRID_MESSAGES: value };
  const response = await conversationApi(fixture.opsStaff, CAPABILITIES, overrides);
  expect(response.status).toBe(200);
  return conversationCapabilitiesResponseSchema.parse(await response.json());
}

async function list(member: CoordinationApiMember, query = "") {
  const response = await conversationApi(member, `${LIST}${query}`);
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(200);
  return conversationListResponseSchema.parse(JSON.parse(text));
}

async function detail(member: CoordinationApiMember, roomId: string): Promise<ConversationDetail> {
  const response = await conversationApi(member, `${LIST}/${roomId}`);
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(200);
  return conversationDetailResponseSchema.parse(JSON.parse(text)).conversation;
}

describe("flags", () => {
  it("are off in wrangler.jsonc and all on in this suite", async () => {
    expect(wranglerSource).toMatch(/^\s*"HYBRID_MESSAGES": ""$/m);
    expect(await capabilities()).toEqual(ALL_ON);
  });

  it.each([
    ["an empty value", "", ALL_OFF],
    ["one name", "rooms", { ...ALL_OFF, rooms: true }],
    ["names with spaces", " saves , messageSearch ", { ...ALL_OFF, saves: true, messageSearch: true }],
    ["unknown names, `dms` and another case", "dms,Rooms,all,*,taskLinking", { ...ALL_OFF, taskLinking: true }],
  ])("read %s", async (_case, value, expected) => {
    expect(await capabilities(value)).toEqual(expected);
  });

  it("are off when the variable is missing", async () => {
    const response = await conversationApi(fixture.opsStaff, CAPABILITIES, { HYBRID_MESSAGES: undefined });
    expect(await response.json()).toEqual(ALL_OFF);
  });

  it("answer 404 on every room route without `rooms`, before the query is judged, and record nothing", async () => {
    const before = await everyRow();
    for (const value of ["", "saves,taskLinking,messageSearch"]) {
      for (const member of [fixture.deliveryStaff, fixture.owner]) {
        for (const path of [...ROOM_ROUTES, `${LIST}?unknown=1`, messagesPath(ROOMS.delivery, "?limit=0")]) {
          await expectApiError(await conversationApi(member, path, { HYBRID_MESSAGES: value }), 404, "NOT_FOUND");
        }
      }
    }
    expect(await everyRow()).toEqual(before);
    for (const path of ROOM_ROUTES) {
      expect((await conversationApi(fixture.deliveryStaff, path)).status, path).toBe(200);
    }
  });

  it("never open a route to a personal token or to nobody", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId });
    for (const path of [CAPABILITIES, ...ROOM_ROUTES]) {
      await expectApiError(await patApi(token, path), 403, "FORBIDDEN");
      const headers = { Authorization: `Bearer ${token}`, Cookie: fixture.owner.cookie };
      await expectApiError(await callWorker(path, { headers, workerEnv: { ...env, HYBRID_MESSAGES: "" } }), 403, "FORBIDDEN");
      // The credential is judged before the flag, so nobody learns from outside whether it is on.
      for (const HYBRID_MESSAGES of ["", env.HYBRID_MESSAGES]) {
        const workerEnv = { ...env, HYBRID_MESSAGES };
        await expectApiError(await callWorker(path, { workerEnv }), 401, "AUTH_REQUIRED");
        await expectApiError(await callWorker(path, { headers: { Authorization: `Bearer ${token}` }, workerEnv }), 403, "FORBIDDEN");
      }
    }
    expect(await oversightRows()).toEqual([]);
  });
});

describe("room list", () => {
  const ids = (page: Awaited<ReturnType<typeof list>>) => page.items.map(({ id }) => id).sort();

  it("holds the rooms the actor reads and never a direct message", async () => {
    const delivery = [ROOMS.delivery, ROOMS.archived, ROOMS.shared, ROOMS.closed];
    const design = [ROOMS.design, ROOMS.shared, ROOMS.designPrivate];
    expect(ids(await list(fixture.deliveryStaff))).toEqual([...delivery].sort());
    expect(ids(await list(fixture.deliveryDirector))).toEqual([...delivery].sort());
    expect(ids(await list(fixture.designCto))).toEqual([...design].sort());
    expect(ids(await list(fixture.dualStaff))).toEqual([...new Set([...delivery, ...design])].sort());
    expect(ids(await list(fixture.opsStaff))).toEqual([]);
    expect(ids(await list(fixture.owner))).toEqual([...new Set([...delivery, ...design])].sort());
  });

  it("filters by team or project; a hidden one gives the empty list of an absent one", async () => {
    expect(ids(await list(fixture.dualStaff, `?teamId=${COORD_TEAMS.design}`))).toEqual([ROOMS.design]);
    expect(ids(await list(fixture.dualStaff, `?projectId=${COORD_PROJECTS.shared}`))).toEqual([ROOMS.shared]);
    const hidden = await list(fixture.deliveryStaff, `?teamId=${COORD_TEAMS.design}`);
    expect(hidden).toEqual(await list(fixture.deliveryStaff, "?teamId=absent"));
    expect(hidden).toEqual({ ok: true, items: [], nextCursor: null });
    expect(ids(await list(fixture.deliveryStaff, `?projectId=${COORD_PROJECTS.designPrivate}`))).toEqual([]);
  });

  it("refuses both filters, an unknown field and a bad page with 422", async () => {
    for (const [query, field] of [
      [`?teamId=a&projectId=b`, "projectId"],
      ["?limit=0", "limit"],
      ["?cursor=broken", "cursor"],
    ] as const) {
      const response = await conversationApi(fixture.deliveryStaff, `${LIST}${query}`);
      expect(response.status, query).toBe(422);
      expect(await response.json()).toMatchObject({ error: "VALIDATION_FAILED", fieldErrors: { [field]: [expect.any(String)] } });
    }
    await expectApiError(await conversationApi(fixture.deliveryStaff, `${LIST}?kind=dm`), 422, "VALIDATION_FAILED");
  });

  it("shows members the newest top-level message and the owner under oversight nothing of it, without a record", async () => {
    await insertMessages([
      { id: "top-2", room: ROOMS.delivery, sequence: 2, body: "Newest\n top level", at: "2026-12-03T03:00:00Z", sender: COORD_USERS.dualStaff },
      { id: "reply-1", room: ROOMS.delivery, sequence: 3, root: "top-1", body: "A later reply", at: "2026-12-04T03:00:00Z" },
      { id: "shared-1", room: ROOMS.shared, sequence: 1, body: "Project text", at: "2026-12-02T09:00:00Z" },
    ]);
    const preview = {
      sender: { id: COORD_USERS.dualStaff, name: fixture.dualStaff.name },
      excerpt: "Newest top level",
      createdAt: "2026-12-03T03:00:00Z",
    };
    const team = { id: COORD_TEAMS.delivery, name: "Team delivery" };
    const channel = { id: ROOMS.delivery, name: "Delivery channel", kind: "team", team, readOnlyReason: null };
    const forStaff = await list(fixture.deliveryStaff);
    expect(forStaff.items[0]).toEqual({ ...channel, access: "member", preview, unread: { messages: 1, replies: 0 } });
    expect(forStaff.items[1]).toMatchObject({ id: ROOMS.shared, name: "Orbit Shared Launch", preview: { excerpt: "Project text" } });
    expect(forStaff.items.find(({ id }) => id === ROOMS.archived)).toMatchObject({ readOnlyReason: "CONVERSATION_ARCHIVED", preview: null });
    expect(forStaff.items.find(({ id }) => id === ROOMS.closed)).toMatchObject({ readOnlyReason: "PROJECT_CLOSED" });

    const forOwner = await list(fixture.owner);
    expect(forOwner.items.find(({ id }) => id === ROOMS.delivery)).toEqual({ ...channel, access: "oversight", preview: null, unread: null });
    // The owner sees every project, so its discussion is a member's; the busiest channel sorts by its creation.
    expect(forOwner.items[0]).toMatchObject({ id: ROOMS.shared, access: "member", preview: { excerpt: "Project text" } });
    expect(forOwner.items.slice(1).map(({ id }) => id)).toEqual(
      [ROOMS.delivery, ROOMS.design, ROOMS.archived, ROOMS.designPrivate, ROOMS.closed].sort().reverse(),
    );
    expect(JSON.stringify(forOwner)).not.toContain("Newest");
    expect(await oversightRows()).toEqual([]);

    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(COORD_TEAMS.delivery, fixture.owner.userId).run();
    expect((await list(fixture.owner)).items[0]).toEqual({ ...channel, access: "member", preview, unread: { messages: 2, replies: 0 } });
  });

  it("pages through every room once, and a cursor belongs to its actor and filter", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(fixture.dualStaff, `?limit=2${cursor === null ? "" : `&cursor=${cursor}`}`);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual((await list(fixture.dualStaff)).items.map(({ id }) => id));
    expect(seen).toHaveLength(6);
    const { nextCursor } = await list(fixture.dualStaff, "?limit=2");
    for (const [member, query] of [
      [fixture.deliveryStaff, `?limit=2&cursor=${nextCursor}`],
      [fixture.dualStaff, `?limit=2&teamId=${COORD_TEAMS.design}&cursor=${nextCursor}`],
    ] as const) {
      expect((await conversationApi(member, `${LIST}${query}`)).status).toBe(422);
    }
  });

  it("collapses whitespace before it cuts an excerpt", async () => {
    // 201 code points that collapse to 200, and words that fit only after a long gap collapses.
    const fits = `Intro\n\n${"a".repeat(194)}`;
    expect(messageExcerpt(fits)).toBe(`Intro ${"a".repeat(194)}`);
    const gap = `Start${" ".repeat(400)}end`;
    await insertMessages([{ id: "gap", room: ROOMS.delivery, sequence: 2, body: gap, at: "2026-12-03T03:00:00Z" }]);
    expect((await list(fixture.deliveryStaff)).items[0]?.preview?.excerpt).toBe("Start end");
    // Text past the part that is read is never dropped silently.
    const long = `Start${" ".repeat(1200)}end`;
    await insertMessages([{ id: "long-gap", room: ROOMS.delivery, sequence: 3, body: long, at: "2026-12-04T03:00:00Z" }]);
    expect((await list(fixture.deliveryStaff)).items[0]?.preview?.excerpt).toBe("Start…");
  });

  it("cuts an excerpt at 200 code points, never inside one", () => {
    expect(messageExcerpt("😀".repeat(200))).toBe("😀".repeat(200));
    expect(messageExcerpt("😀".repeat(201))).toBe(`${"😀".repeat(199)}…`);
    expect(messageExcerpt(`a\n\n\tb${" ".repeat(300)}c`)).toBe("a b c");
  });
});

describe("room detail", () => {
  const names = (room: ConversationDetail) => room.members.map(({ id }) => id);

  it("gives the members of a channel by name and what each reader may do", async () => {
    // The owner is no member of the team, and a suspended person is none either.
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(COORD_USERS.dualStaff).run();
    const staff = await detail(fixture.deliveryStaff, ROOMS.delivery);
    expect(staff).toEqual({
      id: ROOMS.delivery,
      name: "Delivery channel",
      kind: "team",
      team: { id: COORD_TEAMS.delivery, name: "Team delivery" },
      access: "member",
      readOnlyReason: null,
      version: 1,
      members: [
        { id: COORD_USERS.deliveryDirector, name: fixture.deliveryDirector.name },
        { id: COORD_USERS.deliveryStaff, name: fixture.deliveryStaff.name },
      ],
      allowedActions: { post: true, rename: false, archive: false },
    });
    expect((await detail(fixture.deliveryDirector, ROOMS.delivery)).allowedActions).toEqual({ post: true, rename: true, archive: true });
    const oversight = await detail(fixture.owner, ROOMS.delivery);
    expect(oversight).toEqual({ ...staff, access: "oversight", allowedActions: { post: false, rename: true, archive: true } });
    expect(await oversightRows()).toEqual([]);
  });

  it("gives a project discussion everyone who sees the project, the owner too, and no administration", async () => {
    const room = await detail(fixture.owner, ROOMS.designPrivate);
    expect(room).toMatchObject({
      kind: "project",
      name: "Orbit Design Secret",
      project: { id: COORD_PROJECTS.designPrivate },
      access: "member",
      allowedActions: { post: true, rename: false, archive: false },
    });
    expect(names(room).sort()).toEqual([fixture.owner.userId, COORD_USERS.designCto, COORD_USERS.designStaff, COORD_USERS.dualStaff].sort());
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(COORD_USERS.dualStaff).run();
    expect(names(await detail(fixture.owner, ROOMS.designPrivate)).sort()).toEqual(
      [fixture.owner.userId, COORD_USERS.designCto, COORD_USERS.designStaff].sort(),
    );
  });

  it("lets a CTO administer the channel of their team, and makes an owner in the team a member who posts", async () => {
    const all = { post: true, rename: true, archive: true };
    expect(await detail(fixture.designCto, ROOMS.design)).toMatchObject({ access: "member", allowedActions: all });
    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(COORD_TEAMS.delivery, fixture.owner.userId).run();
    const forOwner = await detail(fixture.owner, ROOMS.delivery);
    expect(forOwner).toMatchObject({ access: "member", allowedActions: all });
    expect(names(forOwner)).toContain(fixture.owner.userId);
    expect(names(await detail(fixture.deliveryStaff, ROOMS.delivery))).toContain(fixture.owner.userId);
  });

  it("allows nothing in an archived channel or the discussion of a closed project", async () => {
    const none = { post: false, rename: false, archive: false };
    expect(await detail(fixture.deliveryDirector, ROOMS.archived)).toMatchObject({ readOnlyReason: "CONVERSATION_ARCHIVED", allowedActions: none });
    expect(await detail(fixture.owner, ROOMS.closed)).toMatchObject({ readOnlyReason: "PROJECT_CLOSED", allowedActions: none });
  });

  it("answers a hidden room, a direct message and an absent room with the same 404, and records nothing", async () => {
    const before = await everyRow();
    const absent = await neutral404(await conversationApi(fixture.deliveryStaff, `${LIST}/absent`));
    for (const [member, roomId] of [
      [fixture.opsStaff, ROOMS.delivery],
      [fixture.designCto, ROOMS.delivery],
      [fixture.deliveryStaff, ROOMS.designPrivate],
      [fixture.deliveryStaff, ROOMS.dmStaff],
      [fixture.deliveryStaff, ROOMS.dmOwner],
      [fixture.owner, ROOMS.dmStaff],
      [fixture.owner, ROOMS.dmOwner],
      [fixture.owner, "absent"],
      [fixture.designCto, "absent"],
    ] as const) {
      expect(await neutral404(await conversationApi(member, `${LIST}/${roomId}`)), roomId).toEqual(absent);
    }
    expect(await everyRow()).toEqual(before);
  });
});
