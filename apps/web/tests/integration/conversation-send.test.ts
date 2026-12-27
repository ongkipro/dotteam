import {
  CONVERSATION_RATE_LIMITS,
  MESSAGE_MENTIONS_MAX,
  MESSAGE_MENTIONS_TOO_MANY_MESSAGE,
  MESSAGE_MENTION_NOT_ELIGIBLE_MESSAGE,
  MESSAGE_TEXT_EMPTY_MESSAGE,
  MESSAGE_TEXT_MAX_CODE_POINTS,
  MESSAGE_TEXT_TOO_LONG_MESSAGE,
  sendMessageResponseSchema,
  type SendMessageResponse,
} from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { ROOMS, insertMessages, messagesPath, readHistory, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import { GUARDED_WRITE, beforeBatch, writeTogether } from "../helpers/conversation-race";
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
import { fillRateWindow, run, withinOneWindow } from "../helpers/db-mutation-conversation-fixture";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-189 sending (`api.messages`, AC-22, `HM-R2`, `HM-L1-04`, DEC-036):
// posts, replies and mentions through the Worker. Every refusal and replay is
// compared over all rows of all tables; races use a barrier or a change right
// before one batch, never timing.

const { max: SENDS } = CONVERSATION_RATE_LIMITS.message_send;
/** A root and its reply in the Delivery channel, a root in the Design channel and one in the Shared discussion. */
const ROOT = "send-root";
const REPLY = "send-reply";
const OTHER_ROOT = "send-other-root";
const SHARED_ROOT = "send-shared-root";

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
}, 60_000);

const reset = async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM mutation_receipt"), env.DB.prepare("DELETE FROM outbox_event")]);
  await resetConversationRows(fixture);
  await insertMessages([
    { id: ROOT, room: ROOMS.delivery, sequence: 1 },
    { id: REPLY, room: ROOMS.delivery, sequence: 2, root: ROOT },
    { id: OTHER_ROOT, room: ROOMS.design, sequence: 1, sender: COORD_USERS.designStaff },
    { id: SHARED_ROOT, room: ROOMS.shared, sequence: 1 },
  ]);
};
beforeEach(reset);

interface SendOptions {
  /** A new key unless one is given; none for `null`. */
  key?: string | null;
  env?: Partial<Env>;
}

function send(member: CoordinationApiMember, room: string, body: unknown, options: SendOptions = {}): Promise<Response> {
  const { key = crypto.randomUUID() } = options;
  return callWorker(messagesPath(room), {
    method: "POST",
    body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
    workerEnv: { ...env, ...options.env },
  });
}

async function sent(response: Response): Promise<SendMessageResponse> {
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(201);
  return sendMessageResponseSchema.parse(JSON.parse(text));
}

/** Runs `act` and proves that no row of any table changed. */
async function withoutEffect<T>(act: () => Promise<T>): Promise<T> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

const all = async <Row>(text: string, ...values: unknown[]) => (await env.DB.prepare(text).bind(...values).all<Row>()).results;
const mentionsOf = async (messageId: string) =>
  (await all<{ user_id: string }>("SELECT user_id FROM message_mention WHERE message_id = ? ORDER BY user_id", messageId)).map(({ user_id }) => user_id);
const quota = () =>
  all("SELECT bucket_kind AS bucket, actor_id AS actor, scope_id AS room, request_count AS n FROM conversation_rate_limit ORDER BY actor_id, scope_id");
const join = (teamId: string, userId: string) => run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", teamId, userId);
const notEligible = { fieldErrors: { mentionUserIds: [MESSAGE_MENTION_NOT_ELIGIBLE_MESSAGE] } };

describe("a sent message", () => {
  it("is stored once with its search key, mentions, audit row, event, count, Inbox row and follow, and its text nowhere else", async () => {
    const { deliveryStaff: staff } = fixture;
    const text = "Ｃonfidential   PLAN\nfor Café";
    const response = await send(staff, ROOMS.delivery, { text: `  ${text}\n`, mentionUserIds: [COORD_USERS.deliveryDirector] }, { key: "first" });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await sent(response);
    const { messageId, mutationId } = body;
    expect(body).toEqual({ ok: true, messageId, sequence: 3, mutationId });
    expect(await all("SELECT conversation_id, sequence, root_message_id, sender_user_id, body, body_normalized, last_mutation_id FROM message WHERE id = ?", messageId)).toEqual([
      {
        conversation_id: ROOMS.delivery,
        sequence: 3,
        root_message_id: null,
        sender_user_id: staff.userId,
        body: text,
        body_normalized: "confidential plan for café",
        last_mutation_id: mutationId,
      },
    ]);
    expect(await mentionsOf(messageId)).toEqual([COORD_USERS.deliveryDirector]);
    expect(await quota()).toEqual([{ bucket: "message_send", actor: staff.userId, room: ROOMS.delivery, n: 1 }]);
    expect(await all("SELECT action, resource_type, resource_id, actor_id, transport, mutation_id FROM audit_event")).toEqual([
      { action: "message.sent", resource_type: "message", resource_id: messageId, actor_id: staff.userId, transport: "web", mutation_id: mutationId },
    ]);
    expect(await all("SELECT event_type FROM outbox_event")).toEqual([{ event_type: "message.sent" }]);
    const { message, ...others } = await everyRow();
    expect(message).toHaveLength(5);
    expect(others.mutation_receipt).toHaveLength(1);
    expect(others.notification?.filter((row) => (row as { message_id: unknown }).message_id !== null)).toEqual([
      expect.objectContaining({ recipient_user_id: COORD_USERS.deliveryDirector, kind: "message_mentioned", conversation_id: ROOMS.delivery, message_id: messageId, actor_user_id: staff.userId, project_id: null, read_at: null }),
    ]);
    expect(others.thread_subscription).toEqual([
      expect.objectContaining({ actor_id: staff.userId, conversation_id: ROOMS.delivery, root_id: messageId, choice: "follow", version: 1, last_read_sequence: 0 }),
    ]);
    expect(JSON.stringify(others).normalize("NFKC").toLowerCase()).not.toContain("confidential");
  });

  it("leaves only ids in its receipt and its audit row", async () => {
    const { deliveryStaff: staff, deliveryDirector: director } = fixture;
    const { messageId, mutationId } = await sent(
      await send(staff, ROOMS.delivery, { text: "Ids only", rootId: ROOT, mentionUserIds: [director.userId] }, { key: "ids" }),
    );
    const written = { mutation_id: mutationId, resource_type: "message", resource_id: messageId, resource_version: 1, actor_id: staff.userId };
    const anyText = expect.any(String) as string;
    const receipts = await all<{ result_json: string }>("SELECT * FROM mutation_receipt");
    expect(receipts).toEqual([
      {
        ...written,
        id: anyText,
        idempotency_key: "ids",
        operation: "message.sent",
        payload_digest: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        result_json: anyText,
        created_at: anyText,
      },
    ]);
    expect(JSON.parse(receipts[0]!.result_json)).toEqual({ mutationId, resourceType: "message", resourceId: messageId, version: 1 });
    const audits = await all<{ payload_json: string }>("SELECT * FROM audit_event");
    expect(audits).toEqual([{ ...written, id: anyText, transport: "web", action: "message.sent", payload_json: anyText, occurred_at: anyText }]);
    expect(JSON.parse(audits[0]!.payload_json)).toEqual({
      values: { conversation_id: ROOMS.delivery, root_message_id: ROOT },
      children: [
        { kind: "set", table: "conversation_rate_limit" },
        { kind: "insert", table: "message_mention", values: { user_id: director.userId } },
        { kind: "set", table: "notification" },
        { kind: "set", table: "thread_subscription" },
      ],
    });
  });

  it("is a reply with `rootId`, which the thread shows with its mentions", async () => {
    const { messageId } = await sent(await send(fixture.deliveryStaff, ROOMS.delivery, { text: "Agreed", rootId: ROOT, mentionUserIds: [COORD_USERS.deliveryDirector] }));
    const { items } = await readHistory(fixture.deliveryDirector, ROOMS.delivery, `?rootId=${ROOT}`);
    expect(items.map(({ id }) => id)).toEqual([REPLY, messageId]);
    expect(items[1]).toMatchObject({ rootId: ROOT, text: "Agreed", mentions: [{ id: COORD_USERS.deliveryDirector, name: fixture.deliveryDirector.name }] });
  });

  it("replays its answer and refuses another text, root, mention or room for its key", async () => {
    const { deliveryStaff: staff } = fixture;
    const request = { text: "Once", rootId: ROOT, mentionUserIds: [COORD_USERS.deliveryDirector] };
    const body = await sent(await send(staff, ROOMS.delivery, request, { key: "once" }));
    await withoutEffect(async () => {
      expect(await sent(await send(staff, ROOMS.delivery, request, { key: "once" }))).toEqual(body);
      // The same request after trim and without duplicates.
      const spelled = { ...request, text: " Once ", mentionUserIds: [COORD_USERS.deliveryDirector, COORD_USERS.deliveryDirector] };
      expect(await sent(await send(staff, ROOMS.delivery, spelled, { key: "once" }))).toEqual(body);
      for (const [room, other] of [
        [ROOMS.delivery, { ...request, text: "Twice" }],
        [ROOMS.delivery, { ...request, rootId: undefined }],
        [ROOMS.delivery, { ...request, mentionUserIds: [] }],
        [ROOMS.shared, request],
      ] as const) {
        await expectApiError(await send(staff, room, other, { key: "once" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
    });
  });

  it("has one effect when it is sent twice in parallel", async () => {
    const databases = writeTogether(2);
    const request = { text: "Doubled", mentionUserIds: [COORD_USERS.deliveryDirector] };
    const [first, second] = await Promise.all(databases.map(({ DB }) => send(fixture.deliveryStaff, ROOMS.delivery, request, { key: "double", env: { DB } })));
    expect(databases.every(({ fired }) => fired())).toBe(true);
    const body = await sent(first!);
    expect(await sent(second!)).toEqual(body);
    expect(await all("SELECT id FROM message WHERE body = 'Doubled'")).toEqual([{ id: body.messageId }]);
    expect(await mentionsOf(body.messageId)).toEqual([COORD_USERS.deliveryDirector]);
    expect(await all("SELECT resource_id FROM audit_event")).toEqual([{ resource_id: body.messageId }]);
    expect(await quota()).toMatchObject([{ n: 1 }]);
  });
});

describe("the request", () => {
  it("takes 4,000 code points and refuses blank text and 4,001", async () => {
    const longest = "😀".repeat(MESSAGE_TEXT_MAX_CODE_POINTS);
    const { messageId } = await sent(await send(fixture.deliveryStaff, ROOMS.delivery, { text: longest }));
    expect(await all("SELECT body FROM message WHERE id = ?", messageId)).toEqual([{ body: longest }]);
    await withoutEffect(async () => {
      for (const [text, message] of [["", MESSAGE_TEXT_EMPTY_MESSAGE], [" \n\t ", MESSAGE_TEXT_EMPTY_MESSAGE], [`${longest}x`, MESSAGE_TEXT_TOO_LONG_MESSAGE]] as const) {
        await expectApiError(await send(fixture.deliveryStaff, ROOMS.delivery, { text }), 422, "VALIDATION_FAILED", { fieldErrors: { text: [message] } });
      }
    });
  });

  it("counts the text after trim", async () => {
    const longest = "😀".repeat(MESSAGE_TEXT_MAX_CODE_POINTS);
    const { messageId } = await sent(await send(fixture.deliveryStaff, ROOMS.delivery, { text: `  ${longest}\n` }));
    expect(await all("SELECT body FROM message WHERE id = ?", messageId)).toEqual([{ body: longest }]);
  });

  it("counts different mentions: 20 people named twice are stored once each, 21 are refused", async () => {
    const people = Array.from({ length: MESSAGE_MENTIONS_MAX + 1 }, (_, index) => `send-crowd-${String(index).padStart(2, "0")}`);
    const crowd = JSON.stringify(people);
    await run("INSERT OR IGNORE INTO user (id, name, email) SELECT value, value, value || '@example.test' FROM json_each(?)", crowd);
    await run("INSERT OR IGNORE INTO member (id, user_id, role, status) SELECT 'member-' || value, value, 'staff', 'active' FROM json_each(?)", crowd);
    await run("INSERT INTO team_membership (team_id, user_id) SELECT ?, value FROM json_each(?)", COORD_TEAMS.delivery, crowd);
    try {
      const twenty = people.slice(0, MESSAGE_MENTIONS_MAX);
      const { messageId } = await sent(await send(fixture.deliveryStaff, ROOMS.delivery, { text: "All", mentionUserIds: [...twenty, ...twenty] }));
      expect(await mentionsOf(messageId)).toEqual(twenty);
      await withoutEffect(async () => {
        await expectApiError(await send(fixture.deliveryStaff, ROOMS.delivery, { text: "All", mentionUserIds: people }), 422, "VALIDATION_FAILED", {
          fieldErrors: { mentionUserIds: [MESSAGE_MENTIONS_TOO_MANY_MESSAGE] },
        });
      });
    } finally {
      await run("DELETE FROM notification WHERE recipient_user_id IN (SELECT value FROM json_each(?))", crowd);
      await run("DELETE FROM message_mention");
      await run("DELETE FROM team_membership WHERE user_id IN (SELECT value FROM json_each(?))", crowd);
      await run("DELETE FROM member WHERE user_id IN (SELECT value FROM json_each(?))", crowd);
      await run("DELETE FROM user WHERE id IN (SELECT value FROM json_each(?))", crowd);
    }
  });

  it("is refused with 422 before the room is looked at", async () => {
    await withoutEffect(async () => {
      for (const [body, field] of [
        [{ text: "x", senderId: "someone" }, "senderId"],
        [{ text: "x", rootId: null }, "rootId"],
        [{ text: "x", rootId: "x".repeat(129) }, "rootId"],
        [{ text: "x", mentionUserIds: "someone" }, "mentionUserIds"],
        [{ text: 1 }, "text"],
        [{}, "text"],
        [{ text: " \n " }, "text"],
        [{ text: `${"😀".repeat(MESSAGE_TEXT_MAX_CODE_POINTS)}x` }, "text"],
        [{ text: "x", mentionUserIds: Array.from({ length: MESSAGE_MENTIONS_MAX + 1 }, (_, index) => `person-${index}`) }, "mentionUserIds"],
        ["not json", "body"],
      ] as const) {
        await expectApiError(await send(fixture.deliveryStaff, "absent", body), 422, "VALIDATION_FAILED", {
          fieldErrors: { [field]: [expect.any(String) as string] },
        });
      }
      for (const key of [null, "bad key"]) {
        await expectApiError(await send(fixture.deliveryStaff, "absent", { text: "x" }, { key }), 422, "VALIDATION_FAILED", {
          fieldErrors: { idempotencyKey: [expect.any(String) as string] },
        });
      }
    });
  });
});

describe("the rate limit", () => {
  it("lets exactly 30 of 40 parallel sends through and blocks nobody else and no other room", async () => {
    const { deliveryStaff: staff } = fixture;
    await withinOneWindow("message_send", async () => {
      await reset();
      const databases = writeTogether(40);
      const responses = await Promise.all(databases.map(({ DB }, index) => send(staff, ROOMS.delivery, { text: `Burst ${index}` }, { env: { DB } })));
      expect(databases.every(({ fired }) => fired())).toBe(true);
      const refused = responses.filter(({ status }) => status !== 201);
      expect(refused).toHaveLength(40 - SENDS);
      for (const response of refused) {
        const wait = Number(response.headers.get("Retry-After"));
        expect(wait).toBeGreaterThanOrEqual(1);
        expect(wait).toBeLessThanOrEqual(60);
        await expectApiError(response, 429, "RATE_LIMITED");
      }
      const numbers = await all<{ sequence: number }>("SELECT sequence FROM message WHERE body LIKE 'Burst %' ORDER BY sequence");
      expect(numbers.map(({ sequence }) => sequence)).toEqual(Array.from({ length: SENDS }, (_, index) => index + 3));
      expect(await all("SELECT id FROM audit_event")).toHaveLength(SENDS);
      await sent(await send(fixture.deliveryDirector, ROOMS.delivery, { text: "Another person" }));
      await sent(await send(staff, ROOMS.shared, { text: "Another room" }));
      expect(await quota()).toEqual([
        { bucket: "message_send", actor: fixture.deliveryDirector.userId, room: ROOMS.delivery, n: 1 },
        { bucket: "message_send", actor: staff.userId, room: ROOMS.delivery, n: SENDS },
        { bucket: "message_send", actor: staff.userId, room: ROOMS.shared, n: 1 },
      ]);
    });
  });

  it("returns the receipt of the 30th send when the window is full, and refuses a new one", async () => {
    const { deliveryStaff: staff } = fixture;
    const last = await withinOneWindow("message_send", async () => {
      await reset();
      await fillRateWindow("message_send", staff.userId, ROOMS.delivery);
      await run("UPDATE conversation_rate_limit SET request_count = request_count - 1");
      const body = await sent(await send(staff, ROOMS.delivery, { text: "Thirtieth" }, { key: "30th" }));
      await withoutEffect(async () => {
        await expectApiError(await send(staff, ROOMS.delivery, { text: "One more" }), 429, "RATE_LIMITED");
        expect(await sent(await send(staff, ROOMS.delivery, { text: "Thirtieth" }, { key: "30th" }))).toEqual(body);
      });
      return body;
    });
    expect(last.sequence).toBe(3);
  });
});

describe("who may send", () => {
  it("answers a hidden, a direct and an unknown room alike", async () => {
    await withoutEffect(async () => {
      for (const room of [ROOMS.design, ROOMS.designPrivate, ROOMS.dmStaff, ROOMS.dmOwner, "absent", "x".repeat(129)]) {
        for (const body of [{ text: "x" }, { text: "x", rootId: OTHER_ROOT, mentionUserIds: [COORD_USERS.opsStaff] }]) {
          await expectApiError(await send(fixture.deliveryStaff, room, body), 404, "NOT_FOUND");
        }
      }
      await expectApiError(await send(fixture.owner, ROOMS.dmOwner, { text: "x" }), 404, "NOT_FOUND");
    });
  });

  it("refuses the owner outside the team with 403, and takes one who joined it or posts in a discussion", async () => {
    const { owner } = fixture;
    await withoutEffect(async () => {
      for (const room of [ROOMS.delivery, ROOMS.archived]) {
        for (const body of [{ text: "x" }, { text: "x", rootId: REPLY, mentionUserIds: ["absent"] }]) {
          await expectApiError(await send(owner, room, body), 403, "FORBIDDEN");
        }
      }
    });
    await sent(await send(owner, ROOMS.shared, { text: "In the discussion" }));
    await join(COORD_TEAMS.delivery, owner.userId);
    await sent(await send(owner, ROOMS.delivery, { text: "In the team" }, { key: "owner" }));
    await removeTeamMembership(COORD_TEAMS.delivery, owner.userId);
    await withoutEffect(async () => {
      await expectApiError(await send(owner, ROOMS.delivery, { text: "In the team" }, { key: "owner" }), 403, "FORBIDDEN");
    });
  });

  it("denies the next request after offboarding and withholds the receipt", async () => {
    const { deliveryStaff: staff } = fixture;
    await sent(await send(staff, ROOMS.delivery, { text: "Before" }, { key: "before" }));
    await removeTeamMembership(COORD_TEAMS.delivery, staff.userId);
    await withoutEffect(async () => {
      for (const key of ["before", "after"]) {
        await expectApiError(await send(staff, ROOMS.delivery, { text: "Before" }, { key }), 404, "NOT_FOUND");
      }
      await expectApiError(await send(staff, ROOMS.delivery, { text: "Other" }, { key: "before" }), 404, "NOT_FOUND");
    });
    await join(COORD_TEAMS.delivery, staff.userId);
    await setMemberStatus(staff.userId, "suspended");
    await withoutEffect(async () => {
      await expectApiError(await send(staff, ROOMS.delivery, { text: "Before" }, { key: "before" }), 403, "FORBIDDEN");
    });
  });
});

describe("the state of the room, the reply and the mentions", () => {
  it.each([
    [
      "the channel is archived",
      ROOMS.delivery,
      () => run("UPDATE conversation SET archived_at = '2026-12-02T03:00:00Z', archived_by_user_id = created_by_user_id WHERE id = ?", ROOMS.delivery),
    ],
    ["the project is closed", ROOMS.shared, () => run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.shared)],
    ["the mentioned person left", ROOMS.delivery, () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector)],
  ] as const)("still replays the receipt after %s, and refuses a new send", async (_change, room, change) => {
    const request = { text: "Once", mentionUserIds: [COORD_USERS.deliveryDirector] };
    const body = await sent(await send(fixture.deliveryStaff, room, request, { key: "kept" }));
    await change();
    await withoutEffect(async () => {
      expect(await sent(await send(fixture.deliveryStaff, room, request, { key: "kept" }))).toEqual(body);
      expect((await send(fixture.deliveryStaff, room, request)).status).toBe(422);
    });
  });

  it("refuses an archived channel and the discussion of a closed project, before anything else in the message", async () => {
    for (const room of [ROOMS.archived, ROOMS.closed]) {
      await fillRateWindow("message_send", fixture.deliveryStaff.userId, room);
    }
    await withoutEffect(async () => {
      for (const body of [{ text: "x" }, { text: "x", rootId: "absent", mentionUserIds: ["absent"] }]) {
        await expectApiError(await send(fixture.deliveryStaff, ROOMS.archived, body), 422, "TRANSITION_REJECTED", { reason: "CONVERSATION_ARCHIVED" });
        await expectApiError(await send(fixture.deliveryStaff, ROOMS.closed, body), 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" });
      }
    });
  });

  it("answers a reply to a reply, to another room and to nothing alike, before the mentions", async () => {
    await withoutEffect(async () => {
      for (const rootId of [REPLY, SHARED_ROOT, OTHER_ROOT, "absent"]) {
        await expectApiError(await send(fixture.deliveryStaff, ROOMS.delivery, { text: "x", rootId, mentionUserIds: ["absent"] }), 404, "NOT_FOUND");
      }
    });
  });

  it("refuses every ineligible mention with the same words, before the rate limit", async () => {
    await setMemberStatus(COORD_USERS.dualStaff, "suspended");
    await fillRateWindow("message_send", fixture.deliveryStaff.userId, ROOMS.delivery);
    await withoutEffect(async () => {
      const answers = new Set<string>();
      for (const person of [fixture.owner.userId, COORD_USERS.opsStaff, COORD_USERS.dualStaff, "absent"]) {
        const response = await send(fixture.deliveryStaff, ROOMS.delivery, { text: "x", mentionUserIds: [COORD_USERS.deliveryDirector, person] });
        const { requestId, ...answer } = await response.clone().json<Record<string, unknown>>();
        expect(requestId).toEqual(expect.any(String));
        answers.add(JSON.stringify(answer));
        await expectApiError(response, 422, "VALIDATION_FAILED", notEligible);
      }
      expect(answers.size).toBe(1);
      // An eligible one gets as far as the full window.
      await expectApiError(await send(fixture.deliveryStaff, ROOMS.delivery, { text: "x", mentionUserIds: [COORD_USERS.deliveryDirector] }), 429, "RATE_LIMITED");
    });
  });
});

describe("a change right before the write", () => {
  it("refuses the owner who leaves the team with 403 and writes nothing", async () => {
    await join(COORD_TEAMS.delivery, fixture.owner.userId);
    let before: unknown;
    const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
      await removeTeamMembership(COORD_TEAMS.delivery, fixture.owner.userId);
      before = await everyRow();
    });
    const response = await send(fixture.owner, ROOMS.delivery, { text: "Raced" }, { env: { DB } });
    expect(fired()).toBe(true);
    await expectApiError(response, 403, "FORBIDDEN");
    expect(await everyRow()).toEqual(before);
  });

  const staffLeaves = () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryStaff);
  const staffSuspended = () => setMemberStatus(COORD_USERS.deliveryStaff, "suspended");
  const directorLeaves = () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector);
  const archived = () =>
    run("UPDATE conversation SET archived_at = '2026-12-02T03:00:00Z', archived_by_user_id = created_by_user_id WHERE id = ?", ROOMS.delivery);
  const closed = () => run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.shared);
  const full = () => fillRateWindow("message_send", COORD_USERS.deliveryStaff, ROOMS.delivery);

  it.each([
    ["the sender leaves the team", staffLeaves, ROOMS.delivery, 404, "NOT_FOUND", {}],
    ["the sender is suspended", staffSuspended, ROOMS.delivery, 403, "FORBIDDEN", {}],
    ["the channel is archived", archived, ROOMS.delivery, 422, "TRANSITION_REJECTED", { reason: "CONVERSATION_ARCHIVED" }],
    ["the project closes", closed, ROOMS.shared, 422, "TRANSITION_REJECTED", { reason: "PROJECT_CLOSED" }],
    ["the mentioned person leaves", directorLeaves, ROOMS.delivery, 422, "VALIDATION_FAILED", notEligible],
    ["the window fills", full, ROOMS.delivery, 429, "RATE_LIMITED", {}],
  ] as const)("writes nothing when %s", async (_change, change, room, status, code, details) => {
    let before: unknown;
    const { DB, fired } = beforeBatch(GUARDED_WRITE, async () => {
      await change();
      before = await everyRow();
    });
    const response = await send(fixture.deliveryStaff, room, { text: "Raced", mentionUserIds: [COORD_USERS.deliveryDirector] }, { env: { DB } });
    expect(fired()).toBe(true);
    await expectApiError(response, status, code, details);
    expect(await everyRow()).toEqual(before);
  });

  it("gives no receipt to a sender who loses the room right after the write", async () => {
    await join(COORD_TEAMS.delivery, fixture.owner.userId);
    for (const [member, status, code] of [
      [fixture.deliveryStaff, 404, "NOT_FOUND"],
      [fixture.owner, 403, "FORBIDDEN"],
    ] as const) {
      const { DB, fired } = beforeBatch(/^SELECT "message"\."sequence"/, () => removeTeamMembership(COORD_TEAMS.delivery, member.userId));
      const response = await send(member, ROOMS.delivery, { text: "Kept" }, { env: { DB } });
      expect(fired()).toBe(true);
      await expectApiError(response, status, code);
      expect(await all("SELECT id FROM message WHERE body = 'Kept' AND sender_user_id = ?", member.userId)).toHaveLength(1);
    }
  });
});

describe("the gate", () => {
  const body = { text: "x" };

  it("answers 404 without `rooms`, before the request is judged", async () => {
    await withoutEffect(async () => {
      for (const HYBRID_MESSAGES of ["", "saves,taskLinking,messageSearch"]) {
        for (const request of [body, { unknown: 1 }]) {
          await expectApiError(await send(fixture.deliveryStaff, ROOMS.delivery, request, { env: { HYBRID_MESSAGES } }), 404, "NOT_FOUND");
        }
      }
    });
  });

  it("is closed to a personal token, with the flag on or off, and to nobody's session", async () => {
    const { token } = await insertPat({ userId: fixture.deliveryStaff.userId });
    const path = messagesPath(ROOMS.delivery);
    const headers = { "Content-Type": "application/json", "Idempotency-Key": "token", Origin: AUTH_ORIGIN };
    await withoutEffect(async () => {
      await expectApiError(await patApi(token, path, { method: "POST", body }), 403, "FORBIDDEN");
      const off = { ...env, HYBRID_MESSAGES: "" };
      await expectApiError(await callWorker(path, { method: "POST", body, headers: { ...headers, Authorization: `Bearer ${token}` }, workerEnv: off }), 403, "FORBIDDEN");
      await expectApiError(await callWorker(path, { method: "POST", body, headers }), 401, "AUTH_REQUIRED");
    });
  });
});
