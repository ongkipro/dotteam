import { CONVERSATION_RATE_LIMITS, MESSAGE_MENTIONS_MAX } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { D1_MAX_BOUND_PARAMETERS } from "../../src/db/bound-parameters";
import { MAX_CHILD_STATEMENTS, validateGuardedChildren } from "../../src/db/guarded-columns";
import { prepareGuardedCreate, runGuardedCreate, runGuardedMutation } from "../../src/lib/guarded-mutation";
import { countRows } from "../helpers/db-mutation-coordination-fixture";
import {
  BODY,
  REPLY_X,
  ROOMS,
  ROOTS,
  SET_CHILDREN,
  failed,
  fillRateWindow,
  idOf,
  insertMessage,
  ready,
  run,
  seedConversationFixture,
  sendCommand,
  snapshotDatabase,
  withinOneWindow,
} from "../helpers/db-mutation-conversation-fixture";
import { EXEC_TEAMS, EXEC_USERS, removeTeamMember, selectRows, setRowColumn } from "../helpers/db-mutation-execution-fixture";

// TASK-188 `message` root (`HM-R2`, `HM-R4`, `HM-L1-04`): an append-only row
// with its number taken inside the insert, whose text stays out of every
// ledger table, and the fixed set-based children: rate count, notifications
// and the author's follow.

const { owner, director, staff, reviewer, teammate, suspended, outsider } = EXEC_USERS;
const SEND = CONVERSATION_RATE_LIMITS.message_send;

beforeEach(seedConversationFixture);

const send = (...input: Parameters<typeof sendCommand>) => runGuardedCreate(env.DB, sendCommand(...input));

const alerts = (messageId: string) =>
  selectRows<{ person: string; kind: string }>(
    "SELECT recipient_user_id AS person, kind FROM notification WHERE message_id = ? ORDER BY recipient_user_id",
    messageId,
  );

const mentions = async (messageId: string) =>
  (await selectRows<{ user_id: string }>("SELECT user_id FROM message_mention WHERE message_id = ? ORDER BY user_id", messageId)).map((row) => row.user_id);

const subscriptions = (rootId: string) =>
  selectRows("SELECT actor_id AS person, choice, version, last_read_sequence AS progress FROM thread_subscription WHERE root_id = ? ORDER BY actor_id", rootId);

const subscribe = (actorId: string, choice: "follow" | "mute" | null, progress = 0, room: "x" | "p" = "x") =>
  run(
    "INSERT INTO thread_subscription (actor_id, conversation_id, root_id, choice, version, last_read_sequence) VALUES (?, ?, ?, ?, ?, ?)",
    actorId,
    ROOMS[room],
    ROOTS[room],
    choice,
    choice === null ? 0 : 1,
    progress,
  );

describe("message root", () => {
  it("stores the row once, numbers it in its room and keeps the text out of every other table", async () => {
    const id = idOf(await send(staff, { rootId: ROOTS.x, mentions: [reviewer] }));
    expect(await selectRows("SELECT * FROM message WHERE id = ?", id)).toEqual([
      {
        id,
        conversation_id: ROOMS.x,
        sequence: 3,
        root_message_id: ROOTS.x,
        sender_user_id: staff,
        body: BODY,
        body_normalized: BODY.toLowerCase(),
        version: 1,
        last_mutation_id: expect.any(String),
        created_at: expect.any(String),
        updated_at: expect.any(String),
      },
    ]);
    expect(await selectRows("SELECT * FROM message_mention")).toEqual([{ message_id: id, user_id: reviewer }]);
    const { message, ...others } = await snapshotDatabase();
    expect(message).toHaveLength(6);
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      expect(others[table], table).toHaveLength(1);
    }
    expect(JSON.stringify(others).toLowerCase()).not.toContain("confidential");
    const [audit] = await selectRows<{ payload_json: string }>("SELECT payload_json FROM audit_event");
    expect(JSON.parse(audit?.payload_json ?? "")).toEqual({
      values: { conversation_id: ROOMS.x, root_message_id: ROOTS.x },
      children: [...SET_CHILDREN, { kind: "insert", table: "message_mention", values: { user_id: reviewer } }],
    });
    // Another room counts on its own.
    const inProject = idOf(await send(staff, { roomId: ROOMS.p }));
    expect(await selectRows("SELECT sequence FROM message WHERE id = ?", inProject)).toEqual([{ sequence: 2 }]);
  });

  it("numbers the first message of an empty room 1", async () => {
    await run("DELETE FROM message WHERE conversation_id = ?", ROOMS.p);
    const id = idOf(await send(staff, { roomId: ROOMS.p }));
    expect(await selectRows("SELECT id, sequence FROM message WHERE conversation_id = ?", ROOMS.p)).toEqual([{ id, sequence: 1 }]);
  });

  it("is append-only and never takes its number or its sender from the caller", async () => {
    const before = await snapshotDatabase();
    const update = { actorId: director, transport: "web", idempotencyKey: "edit", operation: "message.synthetic_edited", resourceTable: "message", resourceId: ROOTS.x, expectedVersion: 1, changes: { body: "x" } };
    expect(await runGuardedMutation(env.DB, update as never)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    // Nor does an update without changes add a child to a stored message.
    for (const child of [...SET_CHILDREN, { kind: "insert", table: "message_mention", values: { user_id: staff } }]) {
      expect(await runGuardedMutation(env.DB, { ...update, changes: {}, children: [child] } as never), child.table).toMatchObject({
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: "resourceTable" }],
      });
      // The child is refused on its own too, should the table ever get an update column.
      expect(validateGuardedChildren("message", [child], "children", true), child.table).toEqual([
        { field: "children[0].table", message: "is written only when a message is created" },
      ]);
    }
    const base = sendCommand(staff);
    for (const extra of [{ sequence: 99 }, { sender_user_id: director }]) {
      expect(await runGuardedCreate(env.DB, { ...base, values: { ...base.values, ...extra } as never })).toMatchObject({
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: [{ field: `values.${Object.keys(extra)[0]}` }],
      });
    }
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("counts the length in code points, as the column does", async () => {
    idOf(await send(staff, { body: "😀".repeat(4000) }));
    const before = await snapshotDatabase();
    expect(await send(staff, { body: "😀".repeat(4001) })).toMatchObject({ code: "VALIDATION_FAILED", fieldErrors: [{ field: "values.body" }] });
    expect(await snapshotDatabase()).toEqual(before);
    // NFKC makes the longest valid text 18 times as long.
    const command = sendCommand(staff, { body: "\uFDFA".repeat(4000) });
    idOf(await runGuardedCreate(env.DB, { ...command, values: { ...command.values, body_normalized: "\uFDFA".repeat(4000).normalize("NFKC") } }));
  });
});

describe("rate limit", () => {
  it("lets exactly 30 of 40 parallel sends through and stops the others by the condition", async () => {
    const outcome = await withinOneWindow("message_send", async () => {
      await seedConversationFixture();
      // All 40 pass the pre-check before one commits, so only the batch decides.
      const commits = (await Promise.all(Array.from({ length: 40 }, () => prepareGuardedCreate(env.DB, sendCommand(staff))))).map(ready);
      return Promise.all(commits.map((commit) => commit()));
    });
    expect(outcome.filter((result) => result.ok)).toHaveLength(SEND.max);
    expect(outcome.filter((result) => !result.ok)).toEqual(Array(40 - SEND.max).fill(failed("conversation_rate_open")));
    const numbers = await selectRows<{ sequence: number }>("SELECT sequence FROM message WHERE sender_user_id = ? ORDER BY sequence", staff);
    expect(numbers.map((row) => row.sequence)).toEqual(Array.from({ length: SEND.max }, (_, index) => index + 3));
    for (const table of ["audit_event", "outbox_event", "mutation_receipt"]) {
      expect(await countRows(table), table).toBe(SEND.max);
    }
    const windows = await selectRows<{ window_start: string; expires_at: string }>("SELECT * FROM conversation_rate_limit");
    expect(windows).toEqual([
      {
        bucket_kind: "message_send",
        actor_id: staff,
        scope_id: ROOMS.x,
        window_start: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/),
        request_count: SEND.max,
        expires_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/),
      },
    ]);
    expect(Date.parse(windows[0]?.expires_at ?? "") - Date.parse(windows[0]?.window_start ?? "")).toBe(60_000);
  });

  it("stops the batch by the condition alone, without the statement that counts", async () => {
    const commit = ready(await prepareGuardedCreate(env.DB, sendCommand(staff, { children: [] })));
    await fillRateWindow("message_send", staff, ROOMS.x);
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("conversation_rate_open"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("limits one person in one room only", async () => {
    await fillRateWindow("message_send", staff, ROOMS.x);
    const before = await snapshotDatabase();
    expect(await send(staff)).toEqual(failed("conversation_rate_open"));
    expect(await snapshotDatabase()).toEqual(before);
    idOf(await send(director));
    idOf(await send(staff, { roomId: ROOMS.p }));
  });

  it("replays a stored receipt when the window is full and counts nothing", async () => {
    const command = sendCommand(staff, { key: "replayed" });
    const first = await runGuardedCreate(env.DB, command);
    await run("DELETE FROM conversation_rate_limit");
    await fillRateWindow("message_send", staff, ROOMS.x);
    const before = await snapshotDatabase();
    expect(await runGuardedCreate(env.DB, command)).toEqual({ ...first, replayed: true });
    expect(await runGuardedCreate(env.DB, sendCommand(staff, { key: "replayed", body: "Other" }))).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      reason: "payload_mismatch",
    });
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("commits parallel sends with one key once and counts them once", async () => {
    const command = sendCommand(staff, { key: "double" });
    const commits = (await Promise.all([1, 2, 3].map(() => prepareGuardedCreate(env.DB, command)))).map(ready);
    const results = await Promise.all(commits.map((commit) => commit()));
    expect(new Set(results.map(idOf)).size).toBe(1);
    expect(results.filter((result) => result.ok && !result.replayed)).toHaveLength(1);
    expect(await selectRows("SELECT SUM(request_count) AS total FROM conversation_rate_limit")).toEqual([{ total: 1 }]);
  });

  it("replays the receipt to the parallel call with the same key when the first one took the last place", async () => {
    await fillRateWindow("message_send", staff, ROOMS.x);
    await run("UPDATE conversation_rate_limit SET request_count = ?", SEND.max - 1);
    const command = sendCommand(staff, { key: "last-place" });
    const commits = (await Promise.all([1, 2].map(() => prepareGuardedCreate(env.DB, command)))).map(ready);
    const results = await Promise.all(commits.map((commit) => commit()));
    expect(new Set(results.map(idOf)).size).toBe(1);
    expect(results.map((result) => result.ok && result.replayed).sort()).toEqual([false, true]);
    expect(await selectRows("SELECT MAX(request_count) AS top FROM conversation_rate_limit")).toEqual([{ top: SEND.max }]);
  });

  it("still reports the limit when the full window ends between the batch and its explanation", async () => {
    const commit = ready(
      await prepareGuardedCreate(
        // The re-read after the refused batch finds the window gone.
        new Proxy(env.DB, {
          get(target, name) {
            if (name === "batch") {
              return async (statements: D1PreparedStatement[]) => {
                const results = await target.batch(statements);
                if ((await countRows("conversation_rate_limit")) > 0) {
                  await run("DELETE FROM conversation_rate_limit");
                }
                return results;
              };
            }
            return target.prepare.bind(target);
          },
        }),
        sendCommand(staff),
      ),
    );
    await fillRateWindow("message_send", staff, ROOMS.x);
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("conversation_rate_open"));
    expect(await snapshotDatabase()).toEqual({ ...before, conversation_rate_limit: [] });
  });
});

describe("notifications", () => {
  it("gives one row per person: a mention wins, a mute stops replies only, the sender gets none", async () => {
    await subscribe(staff, "follow");
    await subscribe(director, "follow");
    await subscribe(reviewer, "mute");
    await subscribe(teammate, "follow");
    const reply = idOf(await send(staff, { rootId: ROOTS.x, mentions: [staff, director] }));
    expect(await alerts(reply)).toEqual([
      { person: director, kind: "message_mentioned" },
      { person: teammate, kind: "message_replied" },
    ]);
    const mentioned = idOf(await send(staff, { rootId: ROOTS.x, mentions: [reviewer] }));
    expect(await alerts(mentioned)).toEqual([
      { person: director, kind: "message_replied" },
      { person: reviewer, kind: "message_mentioned" },
      { person: teammate, kind: "message_replied" },
    ]);
    expect(await selectRows("SELECT * FROM notification WHERE message_id = ? AND recipient_user_id = ?", reply, director)).toEqual([
      expect.objectContaining({
        action_required: 0,
        project_id: null,
        task_id: null,
        conversation_id: ROOMS.x,
        message_id: reply,
        actor_user_id: staff,
        source_version: 1,
        dedup_key: `message:${reply}`,
        read_at: null,
      }),
    ]);
  });

  it("reaches current room members only and alerts nobody about an unrelated post", async () => {
    // Follows of people who are not, or no longer, members of the room.
    for (const person of [owner, outsider, suspended, teammate, reviewer]) {
      await subscribe(person, "follow");
    }
    const commit = ready(await prepareGuardedCreate(env.DB, sendCommand(staff, { rootId: ROOTS.x })));
    await removeTeamMember(EXEC_TEAMS.x, teammate);
    expect(await alerts(idOf(await commit()))).toEqual([{ person: reviewer, kind: "message_replied" }]);
    expect(await alerts(idOf(await send(staff)))).toEqual([]);
  });

  it("reaches the members of a project discussion, for a top-level mention and a reply, without a project id", async () => {
    // In a discussion the `owner` is a member; the outsider follows without seeing the project.
    for (const person of [reviewer, outsider]) {
      await subscribe(person, "follow", 0, "p");
    }
    const sent = [
      { options: { roomId: ROOMS.p, mentions: [director, owner] }, expected: [[director, "message_mentioned"], [owner, "message_mentioned"]] },
      { options: { roomId: ROOMS.p, rootId: ROOTS.p }, expected: [[reviewer, "message_replied"]] },
      { options: { mentions: [reviewer] }, expected: [[reviewer, "message_mentioned"]] },
    ];
    for (const { options, expected } of sent) {
      const id = idOf(await send(staff, options));
      expect(await selectRows("SELECT recipient_user_id AS person, kind, project_id, conversation_id FROM notification WHERE message_id = ? ORDER BY recipient_user_id", id)).toEqual(
        expected.map(([person, kind]) => ({ person, kind, project_id: null, conversation_id: options.roomId ?? ROOMS.x })),
      );
    }
  });

  it(`commits ${MESSAGE_MENTIONS_MAX} mentions and 49 followers in one batch within the D1 limits`, async () => {
    const people = Array.from({ length: MESSAGE_MENTIONS_MAX + 49 }, (_, index) => `crowd-${String(index).padStart(2, "0")}`);
    const crowd = JSON.stringify(people);
    await run("INSERT INTO user (id, name, email) SELECT value, value, value || '@dotteam.test' FROM json_each(?)", crowd);
    await run("INSERT INTO member (id, user_id, role, status) SELECT 'member-' || value, value, 'staff', 'active' FROM json_each(?)", crowd);
    await run("INSERT INTO team_membership (team_id, user_id) SELECT ?, value FROM json_each(?)", EXEC_TEAMS.x, crowd);
    const followers = people.slice(MESSAGE_MENTIONS_MAX);
    for (const person of followers) {
      await subscribe(person, "follow");
    }
    const bound: number[] = [];
    const writes = new Set<unknown>();
    const writeBatches: number[] = [];
    const counting = new Proxy(env.DB, {
      get: (target, name) =>
        name === "prepare"
          ? (sql: string) => ({
              bind: (...params: unknown[]) => {
                const statement = target.prepare(sql).bind(...params);
                bound.push(params.length);
                if (!sql.trimStart().startsWith("SELECT")) {
                  writes.add(statement);
                }
                return statement;
              },
            })
          : (statements: D1PreparedStatement[]) => {
              if (statements.some((statement) => writes.has(statement))) {
                writeBatches.push(statements.length);
              }
              return target.batch(statements);
            },
    });
    const command = sendCommand(staff, { rootId: ROOTS.x, mentions: people.slice(0, MESSAGE_MENTIONS_MAX) });
    const id = idOf(await runGuardedCreate(counting, command));
    const stored = await alerts(id);
    expect(stored.filter((row) => row.kind === "message_mentioned").map((row) => row.person)).toEqual(people.slice(0, MESSAGE_MENTIONS_MAX));
    expect(stored.filter((row) => row.kind === "message_replied").map((row) => row.person)).toEqual(followers);
    expect(await mentions(id)).toEqual(people.slice(0, MESSAGE_MENTIONS_MAX));
    // The message, its audit event, receipt, outbox event and result, and one statement per child.
    expect(command.children).toHaveLength(MESSAGE_MENTIONS_MAX + SET_CHILDREN.length);
    expect(writeBatches).toEqual([5 + MESSAGE_MENTIONS_MAX + SET_CHILDREN.length]);
    expect(MESSAGE_MENTIONS_MAX + SET_CHILDREN.length).toBeLessThanOrEqual(MAX_CHILD_STATEMENTS);
    expect(Math.max(...bound)).toBeLessThanOrEqual(D1_MAX_BOUND_PARAMETERS);
  });
});

describe("the author's follow", () => {
  it("follows the own post and the root of a reply", async () => {
    const post = idOf(await send(staff));
    idOf(await send(staff, { rootId: ROOTS.x }));
    const followed = [{ person: staff, choice: "follow", version: 1, progress: 0 }];
    expect(await subscriptions(post)).toEqual(followed);
    expect(await subscriptions(ROOTS.x)).toEqual(followed);
  });

  it("keeps a mute or follow and turns a row that holds only progress into a follow", async () => {
    await subscribe(staff, "mute", 2);
    await subscribe(reviewer, null, 2);
    await subscribe(teammate, "follow", 1);
    for (const person of [staff, reviewer, teammate]) {
      idOf(await send(person, { rootId: ROOTS.x }));
    }
    expect(await subscriptions(ROOTS.x)).toEqual([
      { person: reviewer, choice: "follow", version: 1, progress: 2 },
      { person: staff, choice: "mute", version: 1, progress: 2 },
      { person: teammate, choice: "follow", version: 1, progress: 1 },
    ]);
  });
});

describe("message children", () => {
  it("accepts each fixed statement once, without values, and at most 20 mentions", async () => {
    const before = await snapshotDatabase();
    const refusals: [object, string][] = [
      [{ kind: "set", table: "notification", values: { recipient_user_id: director } }, "children[0].values"],
      [{ kind: "insert", table: "notification", values: { recipient_user_id: director } }, "children[0].kind"],
      [{ kind: "delete", table: "message_mention", where: { user_id: director } }, "children[0].kind"],
      [{ kind: "set", table: "message_mention" }, "children[0].kind"],
      [{ kind: "set", table: "conversation_read_state" }, "children[0].table"],
      [{ kind: "set", table: "message_save" }, "children[0].table"],
    ];
    for (const [child, field] of refusals) {
      expect(await send(staff, { children: [child as never] }), field).toMatchObject({ code: "VALIDATION_FAILED", fieldErrors: [{ field }] });
    }
    expect(await send(staff, { children: [SET_CHILDREN[0], SET_CHILDREN[0]] as never })).toMatchObject({ fieldErrors: [{ field: "children[1]" }] });
    const crowd = Array.from({ length: MESSAGE_MENTIONS_MAX + 1 }, (_, index) => `person-${index}`);
    expect(await send(staff, { mentions: crowd })).toMatchObject({
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: `children[${SET_CHILDREN.length + MESSAGE_MENTIONS_MAX}]` }, { field: "rootConditions[4].userIds" }],
    });
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("refuses a mention of any person outside the room, also when the caller leaves the condition out", async () => {
    const before = await snapshotDatabase();
    for (const people of [[owner], [outsider], [suspended], ["person-absent"], [director, owner], [outsider, director]]) {
      const command = sendCommand(staff, { mentions: people });
      expect(await runGuardedCreate(env.DB, command), people.join()).toEqual(failed("mentioned_users_in_conversation"));
      const unchecked = command.rootConditions?.filter(({ kind }) => kind !== "mentioned_users_in_conversation");
      expect(await runGuardedCreate(env.DB, { ...command, rootConditions: unchecked }), people.join()).toMatchObject({ code: "VALIDATION_FAILED" });
    }
    expect(await snapshotDatabase()).toEqual(before);
  });

  it.each([
    ["removed from the team", () => removeTeamMember(EXEC_TEAMS.x, reviewer)],
    ["suspended", () => setRowColumn("member", reviewer, "status", "suspended")],
  ])("writes nothing when one of the mentioned people is %s before the commit", async (_label, revoke) => {
    const commit = ready(await prepareGuardedCreate(env.DB, sendCommand(staff, { mentions: [director, reviewer] })));
    await revoke();
    const before = await snapshotDatabase();
    expect(await commit()).toEqual(failed("mentioned_users_in_conversation"));
    expect(await snapshotDatabase()).toEqual(before);
  });

  it("writes nothing when the sender is suspended or removed from the team before the commit", async () => {
    const revoked = [
      [() => removeTeamMember(EXEC_TEAMS.x, staff), failed("conversation_readable")],
      [() => setRowColumn("member", staff, "status", "suspended"), { ok: false, code: "FORBIDDEN" }],
    ] as const;
    for (const [revoke, answer] of revoked) {
      const commit = ready(await prepareGuardedCreate(env.DB, sendCommand(staff, { rootId: ROOTS.x, mentions: [director] })));
      await revoke();
      const before = await snapshotDatabase();
      expect(await commit()).toEqual(answer);
      expect(await snapshotDatabase()).toEqual(before);
      await seedConversationFixture();
    }
  });

  it("refuses a reply to a reply and to a root of another room", async () => {
    await insertMessage("root-x2", ROOMS.x, 3);
    const before = await snapshotDatabase();
    for (const rootId of [REPLY_X, ROOTS.p, "root-absent"]) {
      expect(await send(staff, { rootId }), rootId).toEqual(failed("message_reply_root"));
    }
    expect(await snapshotDatabase()).toEqual(before);
    idOf(await send(staff, { rootId: "root-x2" }));
  });
});
