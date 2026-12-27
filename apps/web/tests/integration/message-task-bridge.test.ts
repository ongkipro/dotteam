import {
  TASK_AUDIENCE_IDS_MAX,
  TASK_AUDIENCE_TOO_LARGE_MESSAGE,
  TASK_SOURCE_PAIR_MESSAGE,
  taskAudienceResponseSchema,
} from "@dotteam/shared/contracts/conversations";
import { taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256PayloadDigest } from "../../src/lib/payload-digest";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { ROOMS, conversationApi, insertMessages, neutral404, resetConversationRows, setupConversationFixture } from "../helpers/conversation-fixture";
import { GUARDED_WRITE, beforeBatch, writeTogether } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  setMemberStatus,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { run } from "../helpers/db-mutation-conversation-fixture";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-115 (AC-24, `HM-L1-03`, `HM-R2`): the audience of a task made from a
// message, and its creation. The source is the Delivery channel (Director,
// Staff, Dual Staff), the destination the Shared project, which Delivery,
// Design and the owner see. A refusal is compared over all rows of all tables,
// and a race changes the database right before one batch of the request.

const SOURCE = "source-root";
const { shared, delivery, designPrivate } = COORD_PROJECTS;
const OFF = { HYBRID_MESSAGES: "rooms,saves,messageSearch" };
/** The statement that reads the actor and the stored receipt, which follows the snapshot. */
const RECEIPT_READ = /FROM "mutation_receipt"/;

let fixture: CoordinationApiFixture;
let staff: CoordinationApiMember;
let director: CoordinationApiMember;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupConversationFixture();
  ({ deliveryStaff: staff, deliveryDirector: director } = fixture);
}, 60_000);

beforeEach(async () => {
  await env.DB.batch(["personal_access_token", "mutation_receipt", "outbox_event"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await resetConversationRows(fixture);
  await run("UPDATE project SET owner_user_id = ?, archived_at = NULL, archived_by_user_id = NULL", fixture.owner.userId);
  await insertMessages([
    { id: SOURCE, room: ROOMS.delivery, sequence: 1, body: "Confidential source text" },
    { id: "source-reply", room: ROOMS.delivery, sequence: 2, root: SOURCE },
    { id: "design-root", room: ROOMS.design, sequence: 1 },
    { id: "shared-root", room: ROOMS.shared, sequence: 1 },
    { id: "dm-root", room: ROOMS.dmStaff, sequence: 1 },
    { id: "secret-root", room: ROOMS.designPrivate, sequence: 1 },
  ]);
});

const audiencePath = (projectId: string, messageId: string) => `/api/v1/projects/${projectId}/task-audience?sourceMessageId=${encodeURIComponent(messageId)}`;
const tasksPath = (projectId: string = shared) => `/api/v1/projects/${projectId}/tasks`;
const all = async <Row = Record<string, unknown>>(text: string, ...values: unknown[]) => (await env.DB.prepare(text).bind(...values).all<Row>()).results;
const join = (teamId: string, userId: string) => run("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)", teamId, userId);
const linked = () => all<{ task: string; message: string }>("SELECT task_id AS task, message_id AS message FROM message_task_source ORDER BY rowid");

async function audience(member: CoordinationApiMember = staff, projectId: string = shared, messageId = SOURCE) {
  const response = await conversationApi(member, audiencePath(projectId, messageId));
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return taskAudienceResponseSchema.parse(JSON.parse(text));
}
const revision = async (...of: Parameters<typeof audience>) => (await audience(...of)).audienceRevision;

const revisionOf = ({ person, projectId, messageId }: Way) => revision(fixture[person], projectId, messageId);

interface PostOptions {
  key?: string | null;
  projectId?: string;
  overrides?: Partial<Env>;
  query?: string;
}
function post(member: CoordinationApiMember, body: unknown, { key = crypto.randomUUID(), projectId, overrides, query = "" }: PostOptions = {}): Promise<Response> {
  return callWorker(`${tasksPath(projectId)}${query}`, {
    method: "POST",
    body,
    headers: { Cookie: member.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json", ...(key === null ? {} : { "Idempotency-Key": key }) },
    workerEnv: { ...env, ...overrides },
  });
}
const fromMessage = (audienceRevision: string, more: object = {}) => ({ title: "Written by hand", sourceMessageId: SOURCE, audienceRevision, ...more });

const postOn = ({ person, projectId, messageId }: Way, audienceRevision: string, options: PostOptions = {}) =>
  post(fixture[person], fromMessage(audienceRevision, { sourceMessageId: messageId }), { projectId, ...options });

async function created(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(201);
  return { text, ...taskCommandResponseSchema.parse(JSON.parse(text)) };
}

/** Runs `act` and proves that no row of any table changed. */
async function withoutEffect<T>(act: () => Promise<T>): Promise<T> {
  const before = await everyRow();
  const result = await act();
  expect(await everyRow()).toEqual(before);
  return result;
}

interface RaceOptions extends PostOptions {
  way?: Way;
  member?: CoordinationApiMember;
}
/** Posts while `change` commits before the batch that follows `pattern`, and proves that nothing else was written. */
async function raced(pattern: RegExp, change: () => Promise<unknown>, { way = CHANNEL_TO_SHARED, member = fixture[way.person], ...options }: RaceOptions = {}) {
  const confirmed = await revision(member, way.projectId, way.messageId);
  let after: Awaited<ReturnType<typeof everyRow>> | undefined;
  const race = beforeBatch(pattern, async () => {
    await change();
    after = await everyRow();
  });
  const body = fromMessage(confirmed, { sourceMessageId: way.messageId });
  const response = await post(member, body, { projectId: way.projectId, ...options, overrides: { DB: race.DB } });
  expect(race.fired()).toBe(true);
  expect(await everyRow()).toEqual(after);
  return response;
}

const swap = (teamId: string, left: string, joined: string) => async () => {
  await removeTeamMembership(teamId, left);
  await join(teamId, joined);
};
interface Way {
  person: "deliveryStaff" | "dualStaff";
  projectId: string;
  messageId: string;
}
const CHANNEL_TO_SHARED: Way = { person: "deliveryStaff", projectId: shared, messageId: SOURCE };
/** Delivery Staff is in the source room only, not a viewer of the destination. */
const CHANNEL_TO_DESIGN: Way = { person: "dualStaff", projectId: designPrivate, messageId: SOURCE };
/** The room is the discussion of another project, whose Design people do not see the destination. */
const DISCUSSION_TO_DELIVERY: Way = { person: "deliveryStaff", projectId: delivery, messageId: "shared-root" };

type Change = readonly [label: string, change: () => Promise<unknown>, way: Way];
const onWay = (rows: readonly (readonly [label: string, change: () => Promise<unknown>, way?: Way])[]): readonly Change[] =>
  rows.map(([label, change, way = CHANNEL_TO_SHARED]) => [label, change, way]);
/** Each keeps the number of people in both lists. */
const SWAPS = onWay([
  ["one person of both lists is swapped", swap(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector, COORD_USERS.opsStaff)],
  ["only a source member is swapped", swap(COORD_TEAMS.delivery, COORD_USERS.dualStaff, COORD_USERS.designStaff)],
  ["only a project viewer is swapped", swap(COORD_TEAMS.design, COORD_USERS.designStaff, COORD_USERS.opsStaff)],
  ["a member of another project's discussion is swapped", swap(COORD_TEAMS.design, COORD_USERS.designStaff, COORD_USERS.opsStaff), DISCUSSION_TO_DELIVERY],
]);
const CHANGES = onWay([
  ...SWAPS,
  // One list shrinks and the other stays.
  ["only a source member leaves", () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.dualStaff)],
  ["only a project viewer leaves", () => removeTeamMembership(COORD_TEAMS.design, COORD_USERS.designStaff)],
  ["only a source member is suspended", () => setMemberStatus(COORD_USERS.deliveryStaff, "suspended"), CHANNEL_TO_DESIGN],
  ["only a project viewer is suspended", () => setMemberStatus(COORD_USERS.designStaff, "suspended")],
  ["only a member of another project's discussion is suspended", () => setMemberStatus(COORD_USERS.designStaff, "suspended"), DISCUSSION_TO_DELIVERY],
  ["a person of both lists is suspended", () => setMemberStatus(COORD_USERS.dualStaff, "suspended")],
  ["a person joins the source room", () => join(COORD_TEAMS.delivery, COORD_USERS.designStaff)],
  ["someone outside becomes an owner", () => run("UPDATE member SET role = 'owner' WHERE user_id = ?", COORD_USERS.opsStaff)],
  ["a team joins the project", () => run("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)", shared, COORD_TEAMS.ops)],
  ["the project changes hands", () => run("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.designCto, shared)],
  ["the project is archived", () => run("UPDATE project SET archived_at = '2026-12-20T00:00:00Z', archived_by_user_id = owner_user_id WHERE id = ?", shared)],
  ["the lifecycle changes", () => run("UPDATE project SET lifecycle = 'on_hold' WHERE id = ?", shared)],
]);

describe("the audience", () => {
  it("is two counts and the digest of the canonical string, without a person or a text", async () => {
    const answer = await audience();
    const viewers = [fixture.owner.userId, ...Object.values(COORD_USERS).filter((id) => id !== COORD_USERS.opsStaff)].sort();
    const members = [COORD_USERS.deliveryDirector, COORD_USERS.deliveryStaff, COORD_USERS.dualStaff].sort();
    const canonical = `v1|${shared}|${fixture.owner.userId}|active||${ROOMS.delivery}|${viewers.join(",")}|${members.join(",")}`;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
    expect(answer).toEqual({
      ok: true,
      project: { id: shared, name: "Orbit Shared Launch" },
      projectViewerCount: 6,
      source: { id: ROOMS.delivery, kind: "team", name: "Delivery channel" },
      sourceMemberCount: 3,
      audienceRevision: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    });
    // Every reader gets the same revision, for a reply of the same room too.
    expect(await revision(director)).toBe(answer.audienceRevision);
    expect(await revision(staff, shared, "source-reply")).toBe(answer.audienceRevision);
    expect(await revision(staff, delivery)).not.toBe(answer.audienceRevision);
    const text = JSON.stringify(answer);
    for (const hidden of [...viewers, "Confidential", "Synthetic"]) expect(text).not.toContain(hidden);
  });

  it("reads the members of a discussion from its own project, not from the destination", async () => {
    const answer = await audience(staff, delivery, "shared-root");
    expect(answer).toMatchObject({ project: { id: delivery }, projectViewerCount: 4, source: { id: ROOMS.shared, kind: "project" }, sourceMemberCount: 6 });
  });

  it("counts the viewers of a project discussion as its members and names it after the project", async () => {
    expect(await audience(fixture.owner, shared, "shared-root")).toMatchObject({
      source: { id: ROOMS.shared, kind: "project", name: "Orbit Shared Launch" },
      projectViewerCount: 6,
      sourceMemberCount: 6,
    });
  });

  it.each(CHANGES)("has another revision when %s", async (_label, change, way) => {
    const before = await revisionOf(way);
    await change();
    expect(await revisionOf(way)).not.toBe(before);
  });

  it("answers a hidden and an absent project or message alike, also to the owner under oversight", async () => {
    await withoutEffect(async () => {
      const absent = await neutral404(await conversationApi(staff, audiencePath("absent", "absent")));
      for (const [member, projectId, messageId] of [
        [staff, designPrivate, SOURCE],
        [staff, "absent", SOURCE],
        [staff, shared, "design-root"],
        [staff, shared, "dm-root"],
        [staff, shared, "secret-root"],
        [staff, shared, "absent"],
        [fixture.owner, shared, SOURCE],
        [fixture.designStaff, shared, SOURCE],
        [staff, "x".repeat(200), SOURCE],
      ] as const) {
        expect(await neutral404(await conversationApi(member, audiencePath(projectId, messageId))), `${projectId} ${messageId}`).toEqual(absent);
      }
    });
  });

  it("needs its one query field, and the flag before anything else", async () => {
    await withoutEffect(async () => {
      // The hidden project too: the request is judged before it.
      for (const projectId of [shared, designPrivate]) {
        for (const query of ["", "?sourceMessageId=", `?sourceMessageId=${SOURCE}&actor=x`]) {
          const path = `/api/v1/projects/${projectId}/task-audience${query}`;
          const response = await conversationApi(staff, path);
          expect([response.status, await response.json()]).toEqual([422, expect.objectContaining({ error: "VALIDATION_FAILED" })]);
          expect((await conversationApi(staff, path, OFF)).status).toBe(404);
        }
      }
      await expectApiError(await conversationApi(staff, audiencePath(shared, SOURCE), OFF), 404, "NOT_FOUND");
      // Without a session it is 401 whatever the flag; a token is refused in `message-task-bridge-links.test.ts`.
      for (const overrides of [{}, OFF]) {
        expect((await callWorker(audiencePath(shared, SOURCE), { workerEnv: { ...env, ...overrides } })).status).toBe(401);
      }
    });
  });
});

describe("a task from a message", () => {
  it("commits with its source, whose id alone reaches the audit row and the event", async () => {
    const { task, text } = await created(await post(staff, fromMessage(await revision())));
    expect(task).toMatchObject({ title: "Written by hand", description: "", status: "backlog", assignee: null });
    expect(text).not.toContain(SOURCE);
    expect(await linked()).toEqual([{ task: task.id, message: SOURCE }]);
    const { message, message_task_source: links, ...others } = await everyRow();
    expect([message, links].map((rows) => rows?.length)).toEqual([6, 1]);
    const audit = others.audit_event as { action: string; payload_json: string }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]?.action).toBe("task.created");
    const everything = JSON.stringify(others);
    expect(everything).not.toContain("Confidential");
    // Neither the revision nor the people behind it are stored.
    expect(everything).not.toContain(await revision());
    expect(others.mutation_receipt).toHaveLength(1);
    expect(others.outbox_event).toHaveLength(1);

    // Against the same task without a source, both rows hold the message id more, and nothing else.
    const plain = await created(await post(staff, { title: "Written by hand" }));
    const payloadOf = async (table: "audit_event" | "outbox_event", taskId: string) => {
      const [row] = await all<{ payload_json: string }>(`SELECT payload_json FROM ${table} WHERE resource_id = ?`, taskId);
      return JSON.parse(row!.payload_json.replaceAll(taskId, "task")) as { children: unknown[] };
    };
    for (const table of ["audit_event", "outbox_event"] as const) {
      const expected = await payloadOf(table, plain.task.id);
      expect(await payloadOf(table, task.id), table).toEqual({
        ...expected,
        children: [...expected.children, { kind: "insert", table: "message_task_source", values: { message_id: SOURCE } }],
      });
    }
  });

  it("takes every field of a leader within the parameter limit, and notifies as before", async () => {
    const more = { description: "D", priority: 1, startDate: "2099-01-04", dueDate: "2099-01-08", assigneeUserId: COORD_USERS.dualStaff, reviewerUserId: COORD_USERS.deliveryStaff };
    const { task } = await created(await post(director, fromMessage(await revision(), more)));
    expect(task).toMatchObject({ assignee: { id: COORD_USERS.dualStaff }, reviewer: { id: COORD_USERS.deliveryStaff } });
    expect(await all("SELECT kind, recipient_user_id AS who, message_id FROM notification")).toEqual([{ kind: "task_assigned", who: COORD_USERS.dualStaff, message_id: null }]);
  });

  it("can be made more than once from one source, and from a reply, an archived room and a discussion", async () => {
    await insertMessages([{ id: "archived-root", room: ROOMS.archived, sequence: 1 }]);
    for (const sourceMessageId of [SOURCE, SOURCE, "source-reply", "archived-root", "shared-root"]) {
      await created(await post(staff, fromMessage(await revision(staff, shared, sourceMessageId), { sourceMessageId })));
    }
    expect((await linked()).map(({ message }) => message)).toEqual([SOURCE, SOURCE, "source-reply", "archived-root", "shared-root"]);
  });

  it.each(CHANGES)("is refused with 409 when %s after the audience was read", async (_label, change, way) => {
    const confirmed = await revisionOf(way);
    await change();
    await withoutEffect(async () => expectApiError(await postOn(way, confirmed), 409, "VERSION_CONFLICT"));
    // Confirmed again, the same task is accepted.
    await created(await postOn(way, await revisionOf(way)));
  });

  it("keeps the audiences of two destinations apart", async () => {
    const other = await revision(staff, delivery);
    await withoutEffect(async () => expectApiError(await post(staff, fromMessage(other)), 409, "VERSION_CONFLICT"));
  });
});

describe("a change inside the request", () => {
  it.each(CHANGES)("between the snapshot and the commit is a 409 when %s", async (_label, change, way) => {
    await expectApiError(await raced(GUARDED_WRITE, change, { way }), 409, "VERSION_CONFLICT");
    expect(await linked()).toEqual([]);
  });

  it.each(SWAPS)("between the snapshot and the receipt lookup is a 409 when %s", async (_label, change, way) => {
    await expectApiError(await raced(RECEIPT_READ, change, { way }), 409, "VERSION_CONFLICT");
  });

  it("that takes the source room or the project from the actor is the neutral 404", async () => {
    const absent = await neutral404(await conversationApi(staff, audiencePath("absent", "absent")));
    for (const pattern of [GUARDED_WRITE, RECEIPT_READ]) {
      expect(await neutral404(await raced(pattern, () => removeTeamMembership(COORD_TEAMS.delivery, staff.userId)))).toEqual(absent);
      await join(COORD_TEAMS.delivery, staff.userId);
      // The room stays; only the project is gone.
      expect(await neutral404(await raced(pattern, () => run("DELETE FROM project_team WHERE project_id = ?", shared)))).toEqual(absent);
      await run("INSERT INTO project_team (project_id, team_id) VALUES (?1, ?2), (?1, ?3)", shared, COORD_TEAMS.delivery, COORD_TEAMS.design);
    }
  });

  it("that takes only the source room is the 404 too, before the changed audience and a stored receipt", async () => {
    await join(COORD_TEAMS.delivery, fixture.owner.userId);
    // Dual Staff still sees the project through Design; the owner still oversees the room, too.
    for (const member of [fixture.dualStaff, fixture.owner]) {
      const absent = await neutral404(await conversationApi(member, audiencePath("absent", "absent")));
      const leave = () => removeTeamMembership(COORD_TEAMS.delivery, member.userId);
      await created(await post(member, fromMessage(await revision()), { key: "lost" }));
      for (const [pattern, key] of [[GUARDED_WRITE, undefined], [RECEIPT_READ, undefined], [RECEIPT_READ, "lost"]] as const) {
        expect(await neutral404(await raced(pattern, leave, { member, key })), `${pattern} ${key}`).toEqual(absent);
        expect((await conversationApi(member, `/api/v1/projects/${shared}`)).status).toBe(200);
        await join(COORD_TEAMS.delivery, member.userId);
      }
    }
  });

  it("that closes the project is a 422 before the audience", async () => {
    const response = await raced(GUARDED_WRITE, () => run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", shared));
    await expectApiError(response, 422, "VALIDATION_FAILED", { fieldErrors: { body: [expect.any(String)] }, reason: "PROJECT_CLOSED" });
  });

  it("makes one task of two requests with one key that are written together", async () => {
    const body = fromMessage(await revision());
    const answers = await Promise.all(writeTogether(2).map(({ DB }) => post(staff, body, { key: "twice", overrides: { DB } })));
    const [first, second] = await Promise.all(answers.map(created));
    expect(second!.text).toBe(first!.text);
    expect(await linked()).toEqual([{ task: first!.task.id, message: SOURCE }]);
  });
});

describe("a repeated key", () => {
  it("returns the committed task although the audience changed since", async () => {
    const body = fromMessage(await revision());
    const first = await created(await post(staff, body, { key: "lost" }));
    // One after another; the fourth makes the same change as the third.
    for (const [label, change] of SWAPS.slice(0, 3)) {
      await change();
      const again = await withoutEffect(() => post(staff, body, { key: "lost" }));
      expect((await created(again)).text, label).toBe(first.text);
    }
    // A new key is a new request, which needs the audience of now.
    await expectApiError(await post(staff, body), 409, "VERSION_CONFLICT");
  });

  it("returns nothing once the source room or the project is lost", async () => {
    const body = fromMessage(await revision());
    await created(await post(staff, body, { key: "lost" }));
    await removeTeamMembership(COORD_TEAMS.delivery, staff.userId);
    await join(COORD_TEAMS.design, staff.userId);
    await withoutEffect(async () => {
      // The task itself is still visible; its source room is not.
      await expectApiError(await post(staff, body, { key: "lost" }), 404, "NOT_FOUND");
      await expectApiError(await post(staff, { ...body, title: "Other" }, { key: "lost" }), 404, "NOT_FOUND");
    });
    await join(COORD_TEAMS.delivery, staff.userId);
    await run("DELETE FROM team_membership WHERE team_id = ?", COORD_TEAMS.design);
    await run("DELETE FROM project_team WHERE project_id = ?", shared);
    await withoutEffect(async () => {
      await expectApiError(await post(staff, body, { key: "lost" }), 404, "NOT_FOUND");
      await expectApiError(await post(staff, { ...body, title: "Other" }, { key: "lost" }), 404, "NOT_FOUND");
    });
  });

  it("is an idempotency conflict for another title, revision or source, with or without one", async () => {
    const body = fromMessage(await revision());
    await created(await post(staff, body, { key: "one" }));
    await created(await post(staff, { title: "Plain" }, { key: "plain" }));
    await withoutEffect(async () => {
      for (const [key, other] of [
        ["one", { ...body, title: "Other" }],
        ["one", { ...body, audienceRevision: "0".repeat(64) }],
        ["one", { ...body, sourceMessageId: "source-reply" }],
        ["one", { title: body.title }],
        ["plain", { ...body, title: "Plain" }],
      ] as const) {
        await expectApiError(await post(staff, other, { key }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      }
      await expectApiError(await post(staff, body, { key: "one", projectId: delivery }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
    });
  });

  it("keeps the digest of a request without a source, whatever the flag", async () => {
    const digest = await sha256PayloadDigest({
      operation: "task.created",
      resourceType: "task",
      values: { project_id: shared, title: "Plain Task", title_normalized: "plain task", description: "", priority: 2 },
      children: [{ kind: "insert", table: "task_activity", values: { kind: "created", from_status: null, to_status: null, reason: null } }],
    });
    for (const [key, overrides] of [["on", {}], ["off", OFF]] as const) {
      await created(await post(staff, { title: "Plain Task" }, { key, overrides }));
      expect(await all("SELECT payload_digest FROM mutation_receipt WHERE idempotency_key = ?", key)).toEqual([{ payload_digest: digest }]);
    }
    expect(await linked()).toEqual([]);
  });
});

describe("refusals of a source", () => {
  it("are 404 while `taskLinking` is off, before the key and the shape, for either field alone too", async () => {
    const body = fromMessage(await revision());
    await created(await post(staff, body, { key: "stored" }));
    await withoutEffect(async () => {
      const absent = await neutral404(await conversationApi(staff, "/api/v1/unknown"));
      for (const value of [body, { title: "T", sourceMessageId: SOURCE }, { title: "T", audienceRevision: "x" }, { sourceMessageId: null }]) {
        for (const key of ["off", "stored", null]) {
          for (const HYBRID_MESSAGES of ["", OFF.HYBRID_MESSAGES]) {
            expect(await neutral404(await post(staff, value, { key, overrides: { HYBRID_MESSAGES } }))).toEqual(absent);
          }
        }
      }
    });
  });

  it("are 422 for one field without the other and for a malformed one, before the room or project is judged", async () => {
    const audienceRevision = await revision();
    await withoutEffect(async () => {
      for (const [sourceMessageId, projectId] of [[SOURCE, shared], ["design-root", shared], ["absent", shared], [SOURCE, designPrivate], [SOURCE, "absent"]] as const) {
        await expectApiError(await post(staff, { title: "T", sourceMessageId }, { projectId }), 422, "VALIDATION_FAILED", { fieldErrors: { audienceRevision: [TASK_SOURCE_PAIR_MESSAGE] } });
        expect((await post(staff, { title: "T", sourceMessageId, audienceRevision: "short" }, { projectId })).status).toBe(422);
      }
      await expectApiError(await post(staff, { title: "T", audienceRevision }), 422, "VALIDATION_FAILED", { fieldErrors: { sourceMessageId: [TASK_SOURCE_PAIR_MESSAGE] } });
      await expectApiError(await post(staff, { sourceMessageId: SOURCE, audienceRevision }), 422, "VALIDATION_FAILED", { fieldErrors: { title: [expect.any(String)] } });
    });
  });

  it("are the same 404 for a hidden and an absent message or project, whatever else is wrong", async () => {
    const audienceRevision = await revision();
    const used = "used-key";
    await created(await post(staff, { title: "Plain" }, { key: used }));
    await withoutEffect(async () => {
      const absent = await neutral404(await conversationApi(staff, "/api/v1/unknown"));
      for (const [member, projectId, sourceMessageId] of [
        [staff, shared, "absent"],
        [staff, shared, "design-root"],
        [staff, shared, "dm-root"],
        [staff, shared, "secret-root"],
        [staff, designPrivate, SOURCE],
        [staff, "absent", SOURCE],
        [fixture.owner, shared, SOURCE],
      ] as const) {
        // A key of another request and a field only a leader may send come after the 404.
        for (const [key, more] of [[crypto.randomUUID(), {}], [used, {}], [crypto.randomUUID(), { priority: 1 }]] as const) {
          const answer = await post(member, fromMessage(audienceRevision, { sourceMessageId, ...more }), { projectId, key });
          expect(await neutral404(answer), `${projectId} ${sourceMessageId}`).toEqual(absent);
        }
      }
    });
  });

  it("keep the authority over leader fields and the closed project before the audience", async () => {
    await run("UPDATE project SET lifecycle = 'completed' WHERE id = ?", shared);
    await withoutEffect(async () => {
      const wrong = "0".repeat(64);
      await expectApiError(await post(staff, fromMessage(wrong, { priority: 1 })), 403, "FORBIDDEN");
      expect(await (await post(staff, fromMessage(wrong))).json()).toMatchObject({ error: "VALIDATION_FAILED", reason: "PROJECT_CLOSED" });
    });
  });

  it("are 422 for a token of either field, on or off, and 403 on the audience", async () => {
    const body = fromMessage(await revision());
    const { token } = await insertPat({ userId: staff.userId });
    const send = (value: unknown, HYBRID_MESSAGES: string) =>
      callWorker(tasksPath(), {
        method: "POST",
        body: value,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        workerEnv: { ...env, HYBRID_MESSAGES },
      });
    // The first use of a token is recorded; the ones after it are not.
    expect((await patApi(token, "/api/v1/me")).status).toBe(200);
    await withoutEffect(async () => {
      for (const flags of ["", OFF.HYBRID_MESSAGES, env.HYBRID_MESSAGES]) {
        for (const [value, fields] of [
          [body, ["sourceMessageId", "audienceRevision"]],
          [{ title: "T", sourceMessageId: SOURCE }, ["sourceMessageId"]],
          [{ title: "T", audienceRevision: body.audienceRevision }, ["audienceRevision"]],
        ] as const) {
          const response = await send(value, flags);
          expect(response.status).toBe(422);
          const { fieldErrors } = await response.json<{ fieldErrors: object }>();
          expect(Object.keys(fieldErrors).sort()).toEqual([...fields].sort());
        }
      }
      await expectApiError(await patApi(token, audiencePath(shared, SOURCE)), 403, "FORBIDDEN");
    });
    expect((await send({ title: "From a terminal" }, env.HYBRID_MESSAGES)).status).toBe(201);
  });
});

describe(`more than ${TASK_AUDIENCE_IDS_MAX} people`, () => {
  it("are 422 on both routes, and a committed task still replays", async () => {
    const body = fromMessage(await revision());
    const first = await created(await post(staff, body, { key: "before" }));
    const crowd = (from: number, to: number) => JSON.stringify(Array.from({ length: to - from }, (_, index) => `crowd-${from + index}`));
    const addCrowd = async (ids: string) => {
      await run("INSERT INTO user (id, name, email) SELECT value, value, value || '@dotteam.test' FROM json_each(?)", ids);
      await run("INSERT INTO member (id, user_id, role, status) SELECT 'member-' || value, value, 'staff', 'active' FROM json_each(?)", ids);
    };
    const joinCrowd = (teamId: string, ids: string) => run("INSERT INTO team_membership (team_id, user_id) SELECT ?, value FROM json_each(?)", teamId, ids);
    const most = crowd(0, TASK_AUDIENCE_IDS_MAX - 6);
    const rest = crowd(TASK_AUDIENCE_IDS_MAX - 6, TASK_AUDIENCE_IDS_MAX - 5);
    try {
      await addCrowd(most);
      await addCrowd(rest);
      await joinCrowd(COORD_TEAMS.delivery, most);
      const full = await audience();
      expect(full.projectViewerCount).toBe(TASK_AUDIENCE_IDS_MAX);
      await created(await post(staff, fromMessage(full.audienceRevision)));

      await joinCrowd(COORD_TEAMS.design, rest);
      const tooLarge = { fieldErrors: { sourceMessageId: [TASK_AUDIENCE_TOO_LARGE_MESSAGE] } };
      await withoutEffect(async () => {
        await expectApiError(await conversationApi(staff, audiencePath(shared, SOURCE)), 422, "VALIDATION_FAILED", tooLarge);
        await expectApiError(await post(staff, fromMessage(full.audienceRevision)), 422, "VALIDATION_FAILED", tooLarge);
        expect((await created(await post(staff, body, { key: "before" }))).text).toBe(first.text);
        await expectApiError(await post(staff, { ...body, title: "Other" }, { key: "before" }), 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
      });

      // Only the source room is too large: four people see the other project.
      const more = crowd(TASK_AUDIENCE_IDS_MAX, TASK_AUDIENCE_IDS_MAX + 4);
      await addCrowd(more);
      await joinCrowd(COORD_TEAMS.delivery, more);
      await run("DELETE FROM team_membership WHERE team_id = ? AND user_id GLOB 'crowd-*'", COORD_TEAMS.design);
      await withoutEffect(async () => {
        await expectApiError(await conversationApi(fixture.dualStaff, audiencePath(designPrivate, SOURCE)), 422, "VALIDATION_FAILED", tooLarge);
        await expectApiError(await postOn(CHANNEL_TO_DESIGN, full.audienceRevision), 422, "VALIDATION_FAILED", tooLarge);
      });
    } finally {
      await run("DELETE FROM team_membership WHERE user_id GLOB 'crowd-*'");
      await run("DELETE FROM member WHERE user_id GLOB 'crowd-*'");
      await run("DELETE FROM user WHERE id GLOB 'crowd-*'");
    }
  });
});

describe("a dry run", () => {
  const DRY = { query: "?dryRun=1" };

  it("answers like the real request without writing or naming the source", async () => {
    const body = fromMessage(await revision());
    const response = await withoutEffect(() => post(staff, body, DRY));
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ ok: true, dryRun: true, wouldWrite: { action: "task.created", resourceId: null } });
    expect(text).not.toContain(SOURCE);

    const { task } = await created(await post(staff, body, { key: "real" }));
    await SWAPS[0]![1]();
    const replay = await withoutEffect(() => post(staff, body, { ...DRY, key: "real" }));
    expect(await replay.json()).toMatchObject({ ok: true, dryRun: true, wouldWrite: { resourceId: task.id, changes: [] } });
  });

  it("makes the same 404, 409 and 422 checks", async () => {
    const body = fromMessage(await revision());
    await created(await post(staff, body, { key: "taken" }));
    await SWAPS[0]![1]();
    await withoutEffect(async () => {
      for (const [value, options, status, error] of [
        [body, {}, 409, "VERSION_CONFLICT"],
        [{ ...body, title: "Other" }, { key: "taken" }, 409, "IDEMPOTENCY_CONFLICT"],
        [{ ...body, sourceMessageId: "design-root" }, {}, 404, "NOT_FOUND"],
        [body, { projectId: designPrivate }, 404, "NOT_FOUND"],
        [body, { overrides: OFF }, 404, "NOT_FOUND"],
        [{ title: "T", sourceMessageId: SOURCE }, {}, 422, "VALIDATION_FAILED"],
      ] as const) {
        const real = await post(staff, value, options);
        const dry = await post(staff, value, { ...options, ...DRY });
        expect([real.status, dry.status]).toEqual([status, status]);
        const [realBody, dryBody] = [await real.json<object>(), await dry.json<object>()];
        expect({ ...dryBody, requestId: null }).toEqual({ ...realBody, requestId: null });
        expect(dryBody).toMatchObject({ error });
      }
    });
  });

  it("notices a swap right before the write it does not send", async () => {
    // The re-read after the withheld batch explains the refusal, so the change comes before the receipt lookup.
    await expectApiError(await raced(RECEIPT_READ, SWAPS[1]![1], DRY), 409, "VERSION_CONFLICT");
  });
});

it("shows `task.created` in Activity without a source", async () => {
  await setMemberRole(COORD_USERS.deliveryDirector, "director");
  const { task } = await created(await post(director, fromMessage(await revision(), { priority: 1 })));
  for (const member of [fixture.owner, director, fixture.designCto]) {
    const response = await conversationApi(member, "/api/v1/activity?limit=100");
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const { items } = JSON.parse(text) as { items: { action: string; changes: { field: string }[] }[] };
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ action: "task.created", changes: expect.arrayContaining([expect.objectContaining({ field: "title" })]) });
    expect(items[0]!.changes.map(({ field }) => field).sort()).toEqual(["priority", "title"]);
    for (const hidden of [SOURCE, ROOMS.delivery, "Delivery channel", "Confidential", "message"]) expect(text).not.toContain(hidden);
  }
  // Task detail and the task's own activity do not change either, for a member of the source room too.
  for (const member of [director, fixture.designCto]) {
    for (const path of [`/api/v1/tasks/${task.id}`, `/api/v1/tasks/${task.id}/activity`]) {
      const response = await conversationApi(member, path);
      const text = await response.text();
      expect(response.status, text).toBe(200);
      for (const hidden of [SOURCE, ROOMS.delivery, "Delivery channel", "Confidential"]) expect(text).not.toContain(hidden);
    }
  }
});
