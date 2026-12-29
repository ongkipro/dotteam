import { normalizeName } from "@dotteam/shared/contracts/common";
import { MESSAGE_NOTIFICATION_KINDS } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  conversation,
  conversationRateLimit,
  conversationReadState,
  message,
  messageMention,
  messageSave,
  messageTaskSource,
  notification,
  threadSubscription,
} from "../../src/db/schema";
import { countUnreadInboxItems, listInboxItems } from "../../src/lib/inbox/inbox-read";
import { CONVERSATION_TABLES_CHILD_FIRST, resetConversationTables } from "../helpers/db-conversation-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-111 conversation storage (0009_conversations_schema.sql, AC-21): rooms,
// messages, personal state, references and the rate limit reject every invalid
// row through a named CHECK, UNIQUE or FOREIGN KEY constraint, independent of
// the guard (TASK-188) and the services above it. The rejection tables below
// are compared with the constraints the migration really declares, so a new
// one cannot stay untested. Of the rebuilt `notification` only its message
// rules are probed here; its other rules stay in the execution and
// coordination schema tests.

type Row = Record<string, string | number | null>;
type StorageTable = (typeof CONVERSATION_TABLES_CHILD_FIRST)[number];
type ConversationTable = Exclude<StorageTable, "notification">;

const OWNER = "user-owner";
const DIRECTOR = "user-director";
const STAFF = "user-staff";
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const AT = "2026-12-27T03:00:00Z";

const NEW_TABLES = CONVERSATION_TABLES_CHILD_FIRST.filter(
  (table): table is ConversationTable => table !== "notification",
);

/**
 * A valid row per table; a test overrides only the columns it probes. The
 * workspace seed holds their parents: `room-1` and `room-2` with the roots
 * `root-1` and `root-2` (sequence 1 of their room).
 */
const VALID_ROWS: Record<StorageTable, Row> = {
  conversation: {
    id: "room-new",
    kind: "team",
    team_id: "team-1",
    name: "Launch",
    name_normalized: "launch",
    created_by_user_id: DIRECTOR,
  },
  message: {
    id: "message-new",
    conversation_id: "room-1",
    sequence: 2,
    root_message_id: "root-1",
    sender_user_id: STAFF,
    body: "On it",
    body_normalized: "on it",
  },
  conversation_read_state: { actor_id: STAFF, conversation_id: "room-1", last_read_sequence: 1 },
  thread_subscription: { actor_id: STAFF, conversation_id: "room-1", root_id: "root-1", choice: "follow", version: 1 },
  message_mention: { message_id: "root-1", user_id: STAFF },
  message_save: { actor_id: STAFF, message_id: "root-1" },
  message_task_source: { task_id: "task-1", message_id: "root-1" },
  conversation_rate_limit: {
    bucket_kind: "message_send",
    actor_id: STAFF,
    scope_id: "room-1",
    window_start: AT,
    request_count: 1,
    expires_at: "2026-12-27T03:01:00Z",
  },
  notification: {
    id: "notification-1",
    recipient_user_id: STAFF,
    kind: "message_mentioned",
    action_required: 0,
    conversation_id: "room-1",
    message_id: "root-1",
    actor_user_id: DIRECTOR,
    source_version: 1,
    dedup_key: "message:root-1",
  },
};

const NO_TEAM: Row = { team_id: null, name: null, name_normalized: null };
const PROJECT_ROOM: Row = { ...NO_TEAM, kind: "project", project_id: "project-1" };
const DM_ROOM: Row = { ...NO_TEAM, kind: "dm", dm_first_user_id: DIRECTOR, dm_second_user_id: STAFF };
const ARCHIVED: Row = { archived_at: AT, archived_by_user_id: OWNER };

function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

function insertRow(table: StorageTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

async function readRows<T>(sql: string, ...bindings: string[]): Promise<T[]> {
  return (await env.DB.prepare(sql).bind(...bindings).all<T>()).results;
}

/** Every stored row of the storage tables, to prove that a refusal changed nothing anywhere. */
async function snapshot(): Promise<Record<string, unknown[]>> {
  const rows: Record<string, unknown[]> = {};
  for (const table of CONVERSATION_TABLES_CHILD_FIRST) {
    rows[table] = await readRows(`SELECT rowid AS "rowid", * FROM ${table} ORDER BY rowid`);
  }
  return rows;
}

async function expectRefused(write: () => Promise<unknown>, reason: RegExp): Promise<void> {
  const before = await snapshot();
  await expect(write()).rejects.toThrow(reason);
  expect(await snapshot()).toEqual(before);
}

/** One line per key, composite keys joined: `a,b -> parent.c,d`. */
async function listForeignKeys(table: string): Promise<string[]> {
  const rows = await readRows<{ line: string }>(
    `SELECT group_concat("from", ',') || ' -> ' || "table" || '.' || group_concat("to", ',') AS line
     FROM (SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq) GROUP BY id`,
    table,
  );
  return rows.map((row) => row.line).sort();
}

async function forEachTable<T>(read: (table: ConversationTable) => Promise<T>): Promise<Record<string, T>> {
  const result: Record<string, T> = {};
  for (const table of NEW_TABLES) {
    result[table] = await read(table);
  }
  return result;
}

beforeEach(async () => {
  await resetConversationTables();
  await resetExecutionTables();
  await resetDomainTables();
  await env.DB.batch([
    ...[OWNER, DIRECTOR, STAFF].map((id) =>
      insertStatement("user", { id, name: `Synthetic ${id}`, email: `${id}@dotteam.test` }),
    ),
    ...["team-1", "team-2"].map((id) => insertStatement("team", { id, name: id, name_normalized: id })),
    ...["project-1", "project-2"].map((id) =>
      insertStatement("project", {
        id,
        name: id,
        name_normalized: id,
        owner_user_id: OWNER,
        created_by_user_id: OWNER,
      }),
    ),
    ...["task-1", "task-2"].map((id) =>
      insertStatement("task", {
        id,
        project_id: "project-1",
        title: id,
        title_normalized: id,
        created_by_user_id: OWNER,
      }),
    ),
    ...["1", "2"].flatMap((n) => [
      insertStatement("conversation", {
        ...VALID_ROWS.conversation,
        id: `room-${n}`,
        name: `Room ${n}`,
        name_normalized: `room ${n}`,
      }),
      insertStatement("message", {
        ...VALID_ROWS.message,
        id: `root-${n}`,
        conversation_id: `room-${n}`,
        sequence: 1,
        root_message_id: null,
      }),
    ]),
  ]);
});

describe("0009 conversation tables, keys and indexes", () => {
  it("declares every unique key and index on its columns, none of them partial", async () => {
    const indexes = await forEachTable(async (table) =>
      (
        await readRows<{ line: string }>(
          `SELECT CASE list."unique" WHEN 1 THEN list.origin || ' unique ' ELSE 'index ' END
                  || (SELECT group_concat(name, ',') FROM (SELECT name FROM pragma_index_info(list.name) ORDER BY seqno))
                  || CASE list.partial WHEN 1 THEN ' partial' ELSE '' END AS line
           FROM pragma_index_list(?) AS list`,
          table,
        )
      )
        .map((row) => row.line)
        .sort(),
    );
    expect(indexes).toEqual({
      conversation: [
        "c unique dm_first_user_id,dm_second_user_id",
        "c unique project_id",
        "c unique team_id,name_normalized",
        "index last_mutation_id",
        "pk unique id",
      ],
      message: [
        "c unique conversation_id,id",
        "c unique conversation_id,sequence",
        "index conversation_id,root_message_id,sequence",
        "index last_mutation_id",
        "pk unique id",
      ],
      conversation_read_state: ["pk unique actor_id,conversation_id"],
      thread_subscription: ["index root_id,actor_id", "pk unique actor_id,root_id"],
      message_mention: ["index user_id", "pk unique message_id,user_id"],
      message_save: ["index actor_id,created_at,message_id", "index message_id", "pk unique actor_id,message_id"],
      message_task_source: ["index message_id", "pk unique task_id,message_id"],
      conversation_rate_limit: ["index expires_at", "pk unique bucket_kind,actor_id,scope_id,window_start"],
    });
  });

  it("declares every foreign key, the message references as one composite key, and no action that deletes a row by itself", async () => {
    expect(await forEachTable(listForeignKeys)).toEqual({
      conversation: [
        "archived_by_user_id -> user.id",
        "created_by_user_id -> user.id",
        "dm_first_user_id -> user.id",
        "dm_second_user_id -> user.id",
        "project_id -> project.id",
        "team_id -> team.id",
      ],
      message: [
        "conversation_id -> conversation.id",
        "conversation_id,root_message_id -> message.conversation_id,id",
        "sender_user_id -> user.id",
      ],
      conversation_read_state: ["actor_id -> user.id", "conversation_id -> conversation.id"],
      thread_subscription: ["actor_id -> user.id", "conversation_id,root_id -> message.conversation_id,id"],
      message_mention: ["message_id -> message.id", "user_id -> user.id"],
      message_save: ["actor_id -> user.id", "message_id -> message.id"],
      message_task_source: ["message_id -> message.id", "task_id -> task.id"],
      conversation_rate_limit: ["actor_id -> user.id"],
    });
    expect(await listForeignKeys("notification")).toContain("conversation_id,message_id -> message.conversation_id,id");
    for (const table of CONVERSATION_TABLES_CHILD_FIRST) {
      expect([
        table,
        await readRows("SELECT DISTINCT on_delete, on_update FROM pragma_foreign_key_list(?)", table),
      ]).toEqual([table, [{ on_delete: "NO ACTION", on_update: "NO ACTION" }]]);
    }
  });

  it("has no virtual table and keeps the auth rate limit apart", async () => {
    expect(
      await readRows("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%' OR sql LIKE '%fts5%'"),
    ).toEqual([]);
    const columns = await readRows<{ name: string }>("SELECT name FROM pragma_table_info('auth_rate_limit') ORDER BY cid");
    expect(columns.map((row) => row.name)).toEqual(["key", "request_count", "window_started_at", "window_expires_at"]);
  });

  it("leaves only the scope, archive, root, choice and mutation columns nullable", async () => {
    const nullable = await forEachTable(async (table) =>
      (
        await readRows<{ name: string }>('SELECT name FROM pragma_table_info(?) WHERE "notnull" = 0 ORDER BY cid', table)
      ).map((row) => row.name),
    );
    expect(nullable).toEqual({
      conversation: [
        "team_id",
        "name",
        "name_normalized",
        "project_id",
        "dm_first_user_id",
        "dm_second_user_id",
        "archived_at",
        "archived_by_user_id",
        "last_mutation_id",
      ],
      message: ["root_message_id", "last_mutation_id"],
      conversation_read_state: [],
      thread_subscription: ["choice"],
      message_mention: [],
      message_save: [],
      message_task_source: [],
      conversation_rate_limit: [],
    });
  });

  it("applies the defaults and reads every row back through Drizzle", async () => {
    const db = createDb(env.DB);
    await resetConversationTables();
    const now = expect.stringMatching(UTC_ISO_SECOND);
    const stamps = { version: 1, lastMutationId: null, createdAt: now, updatedAt: now };

    const room = { id: "room-p", kind: "project" as const, projectId: "project-1", createdByUserId: OWNER };
    await db.insert(conversation).values(room);
    expect(await db.select().from(conversation)).toEqual([
      {
        ...room,
        teamId: null,
        name: null,
        nameNormalized: null,
        dmFirstUserId: null,
        dmSecondUserId: null,
        archivedAt: null,
        archivedByUserId: null,
        ...stamps,
      },
    ]);
    const post = {
      id: "root-p",
      conversationId: "room-p",
      sequence: 1,
      senderUserId: DIRECTOR,
      body: "Hello",
      bodyNormalized: "hello",
    };
    await db.insert(message).values(post);
    expect(await db.select().from(message)).toEqual([{ ...post, rootMessageId: null, ...stamps }]);

    const read = { actorId: STAFF, conversationId: "room-p", lastReadSequence: 1 };
    await db.insert(conversationReadState).values(read);
    expect(await db.select().from(conversationReadState)).toEqual([{ ...read, createdAt: now, updatedAt: now }]);

    // A row without a choice is progress only: version 0, so the first follow still sends 0.
    const thread = { actorId: STAFF, conversationId: "room-p", rootId: "root-p" };
    await db.insert(threadSubscription).values(thread);
    expect(await db.select().from(threadSubscription)).toEqual([
      { ...thread, choice: null, lastReadSequence: 0, version: 0, createdAt: now, updatedAt: now },
    ]);

    await db.insert(messageMention).values({ messageId: "root-p", userId: STAFF });
    expect(await db.select().from(messageMention)).toEqual([{ messageId: "root-p", userId: STAFF }]);
    await db.insert(messageSave).values({ actorId: STAFF, messageId: "root-p" });
    expect(await db.select().from(messageSave)).toEqual([{ actorId: STAFF, messageId: "root-p", createdAt: now }]);
    await db.insert(messageTaskSource).values({ taskId: "task-1", messageId: "root-p" });
    expect(await db.select().from(messageTaskSource)).toEqual([
      { taskId: "task-1", messageId: "root-p", createdAt: now },
    ]);

    const limit = {
      bucketKind: "team_room_create" as const,
      actorId: DIRECTOR,
      scopeId: DIRECTOR,
      windowStart: AT,
      requestCount: 1,
      expiresAt: "2026-12-27T04:00:00Z",
    };
    await db.insert(conversationRateLimit).values(limit);
    expect(await db.select().from(conversationRateLimit)).toEqual([limit]);

    const alert = {
      id: "alert-p",
      recipientUserId: STAFF,
      kind: "message_replied" as const,
      actionRequired: false,
      conversationId: "room-p",
      messageId: "root-p",
      actorUserId: DIRECTOR,
      dedupKey: "message:root-p",
    };
    await db.insert(notification).values(alert);
    expect(await db.select().from(notification)).toMatchObject([{ ...alert, projectId: null, readAt: null }]);
  });
});

describe("0009 unique keys", () => {
  it("keeps one room per team and normalized name, also when it is archived", async () => {
    await insertRow("conversation", ARCHIVED);
    await expectRefused(
      () => insertRow("conversation", { id: "room-dup", name: "LAUNCH" }),
      /UNIQUE constraint failed: conversation\.team_id, conversation\.name_normalized/,
    );
    await insertRow("conversation", { id: "room-other-team", team_id: "team-2" });
    await insertRow("conversation", { id: "room-other-name", name: "Ops", name_normalized: "ops" });
    // A rename onto a used name is refused the same way.
    await expectRefused(
      () => env.DB.prepare("UPDATE conversation SET name_normalized = 'launch' WHERE id = 'room-other-name'").run(),
      /UNIQUE constraint failed: conversation\.team_id, conversation\.name_normalized/,
    );
  });

  it("keeps one discussion per project", async () => {
    await insertRow("conversation", PROJECT_ROOM);
    await expectRefused(
      () => insertRow("conversation", { ...PROJECT_ROOM, id: "room-dup" }),
      /UNIQUE constraint failed: conversation\.project_id/,
    );
    await insertRow("conversation", { ...PROJECT_ROOM, id: "room-p2", project_id: "project-2" });
  });

  it("keeps one room per pair of people, in one order only", async () => {
    await insertRow("conversation", DM_ROOM);
    await expectRefused(
      () => insertRow("conversation", { ...DM_ROOM, id: "room-dup" }),
      /UNIQUE constraint failed: conversation\.dm_first_user_id, conversation\.dm_second_user_id/,
    );
    await expectRefused(
      () => insertRow("conversation", { ...DM_ROOM, id: "room-dup", dm_first_user_id: STAFF, dm_second_user_id: DIRECTOR }),
      /CHECK constraint failed: conversation_dm_order_check/,
    );
    await insertRow("conversation", { ...DM_ROOM, id: "room-dm2", dm_second_user_id: OWNER });
  });

  it("numbers messages once per room, not across rooms", async () => {
    await insertRow("message");
    await expectRefused(
      () => insertRow("message", { id: "message-dup" }),
      /UNIQUE constraint failed: message\.conversation_id, message\.sequence/,
    );
    await insertRow("message", { id: "message-room-2", conversation_id: "room-2", root_message_id: null });
  });

  it.each<[ConversationTable, Row, Row, RegExp]>([
    [
      "conversation_read_state",
      { last_read_sequence: 9 },
      { conversation_id: "room-2" },
      /UNIQUE constraint failed: conversation_read_state\.actor_id, conversation_read_state\.conversation_id/,
    ],
    [
      "thread_subscription",
      { choice: "mute", version: 2 },
      { conversation_id: "room-2", root_id: "root-2" },
      /UNIQUE constraint failed: thread_subscription\.actor_id, thread_subscription\.root_id/,
    ],
    [
      "message_mention",
      {},
      { message_id: "root-2" },
      /UNIQUE constraint failed: message_mention\.message_id, message_mention\.user_id/,
    ],
    ["message_save", { created_at: AT }, { message_id: "root-2" }, /UNIQUE constraint failed: message_save\.actor_id, message_save\.message_id/],
    [
      "message_task_source",
      { created_at: AT },
      { task_id: "task-2" },
      /UNIQUE constraint failed: message_task_source\.task_id, message_task_source\.message_id/,
    ],
  ])("stores one %s row per key", async (table, sameKey, otherKey, reason) => {
    await insertRow(table);
    await expectRefused(() => insertRow(table, sameKey), reason);
    await insertRow(table, otherKey);
    // The same key of another person or task is another row.
    const person = table === "message_mention" ? "user_id" : "actor_id";
    await insertRow(table, table === "message_task_source" ? { message_id: "root-2" } : { [person]: DIRECTOR });
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 3 }]);
  });

  it("counts one rate-limit row per action, person, scope and window through an upsert", async () => {
    const send = (overrides: Row = {}) => {
      const row = { ...VALID_ROWS.conversation_rate_limit, ...overrides };
      return env.DB.prepare(
        `INSERT INTO conversation_rate_limit (${Object.keys(row).join(", ")}) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (bucket_kind, actor_id, scope_id, window_start) DO UPDATE SET request_count = request_count + 1`,
      ).bind(...Object.values(row));
    };
    await env.DB.batch([
      send(),
      send(),
      send(),
      send({ bucket_kind: "team_room_create" }),
      send({ actor_id: DIRECTOR }),
      send({ scope_id: "room-2" }),
      send({ window_start: "2026-12-27T03:01:00Z", expires_at: "2026-12-27T03:02:00Z" }),
    ]);
    expect(
      (await readRows<{ request_count: number }>("SELECT request_count FROM conversation_rate_limit ORDER BY rowid")).map(
        (row) => row.request_count,
      ),
    ).toEqual([3, 1, 1, 1, 1]);
    await expectRefused(
      () => insertRow("conversation_rate_limit"),
      /UNIQUE constraint failed: conversation_rate_limit\.bucket_kind, conversation_rate_limit\.actor_id, conversation_rate_limit\.scope_id, conversation_rate_limit\.window_start/,
    );
  });
});

/** Rows whose reference names nothing, keyed by the referring columns. */
const FOREIGN_KEY_CASES: [ConversationTable, string, Row][] = [
  ["conversation", "team_id", { team_id: "missing" }],
  ["conversation", "project_id", { ...PROJECT_ROOM, project_id: "missing" }],
  ["conversation", "dm_first_user_id", { ...DM_ROOM, dm_first_user_id: "missing" }],
  ["conversation", "dm_second_user_id", { ...DM_ROOM, dm_second_user_id: "user-unknown" }],
  ["conversation", "archived_by_user_id", { ...ARCHIVED, archived_by_user_id: "missing" }],
  ["conversation", "created_by_user_id", { created_by_user_id: "missing" }],
  ["message", "conversation_id", { conversation_id: "missing", root_message_id: null }],
  ["message", "conversation_id,root_message_id", { root_message_id: "missing" }],
  ["message", "sender_user_id", { sender_user_id: "missing" }],
  ["conversation_read_state", "actor_id", { actor_id: "missing" }],
  ["conversation_read_state", "conversation_id", { conversation_id: "missing" }],
  ["thread_subscription", "actor_id", { actor_id: "missing" }],
  ["thread_subscription", "conversation_id,root_id", { root_id: "missing" }],
  ["message_mention", "message_id", { message_id: "missing" }],
  ["message_mention", "user_id", { user_id: "missing" }],
  ["message_save", "actor_id", { actor_id: "missing" }],
  ["message_save", "message_id", { message_id: "missing" }],
  ["message_task_source", "task_id", { task_id: "missing" }],
  ["message_task_source", "message_id", { message_id: "missing" }],
  ["conversation_rate_limit", "actor_id", { actor_id: "missing" }],
];

describe("0009 foreign keys", () => {
  it.each(FOREIGN_KEY_CASES)("rejects a %s row with an unknown %s", async (table, _columns, overrides) => {
    await expectRefused(() => insertRow(table, overrides), /FOREIGN KEY constraint failed/);
  });

  it("probes every foreign key the migration declares", async () => {
    const declared = Object.entries(await forEachTable(listForeignKeys)).flatMap(([table, keys]) =>
      keys.map((key) => `${table}.${key.split(" ")[0] ?? ""}`),
    );
    expect(FOREIGN_KEY_CASES.map(([table, columns]) => `${table}.${columns}`).sort()).toEqual(declared.sort());
  });

  it("refuses a reply, a follow and an alert that pair a message with another room", async () => {
    const reason = /FOREIGN KEY constraint failed/;
    await expectRefused(() => insertRow("message", { root_message_id: "root-2" }), reason);
    await expectRefused(() => insertRow("thread_subscription", { root_id: "root-2" }), reason);
    await expectRefused(() => insertRow("notification", { message_id: "root-2" }), reason);
    // Moving a stored root or reply to another room is refused too.
    await insertRow("message");
    await expectRefused(
      () => env.DB.prepare("UPDATE message SET conversation_id = 'room-2' WHERE id = 'message-new'").run(),
      reason,
    );
    // The same rows in their own room are accepted.
    await insertRow("thread_subscription", { conversation_id: "room-2", root_id: "root-2" });
    await insertRow("notification", { conversation_id: "room-2", message_id: "root-2" });
  });

  it("keeps a room, a message, a task and a person that something still points at", async () => {
    for (const table of ["conversation_read_state", "thread_subscription", "message_mention", "message_save", "message_task_source"] as const) {
      await insertRow(table);
    }
    for (const statement of [
      "DELETE FROM conversation WHERE id = 'room-1'",
      "DELETE FROM message WHERE id = 'root-1'",
      "DELETE FROM task WHERE id = 'task-1'",
      "DELETE FROM team WHERE id = 'team-1'",
      `DELETE FROM user WHERE id = '${STAFF}'`,
    ]) {
      await expectRefused(() => env.DB.prepare(statement).run(), /FOREIGN KEY constraint failed/);
    }
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

/** Per timestamp column a value SQLite cannot parse: `=` instead of `IS` in its CHECK would store it. */
const UNPARSEABLE_TIMESTAMPS: Record<ConversationTable, Record<string, Row>> = {
  conversation: {
    archived_at: { ...ARCHIVED, archived_at: "not-a-timestamp" },
    created_at: { created_at: "not-a-timestamp" },
    updated_at: { updated_at: "not-a-timestamp" },
  },
  message: { created_at: { created_at: "not-a-timestamp" }, updated_at: { updated_at: "not-a-timestamp" } },
  conversation_read_state: {
    created_at: { created_at: "not-a-timestamp" },
    updated_at: { updated_at: "not-a-timestamp" },
  },
  thread_subscription: {
    created_at: { created_at: "not-a-timestamp" },
    updated_at: { updated_at: "not-a-timestamp" },
  },
  message_mention: {},
  message_save: { created_at: { created_at: "not-a-timestamp" } },
  message_task_source: { created_at: { created_at: "not-a-timestamp" } },
  conversation_rate_limit: {
    // Sorts before `expires_at`, so only its own CHECK can refuse it.
    window_start: { window_start: "0000-not-a-timestamp" },
    expires_at: { expires_at: "not-a-timestamp" },
  },
};

/** `HM-R4`: a message kind has a room and a message and no project; every other kind the reverse. */
const PROJECT_ALERT: Row = {
  kind: "task_accepted",
  project_id: "project-1",
  task_id: "task-1",
  conversation_id: null,
  message_id: null,
};
const NOTIFICATION_CASES: [StorageTable, string, Row][] = [
  ["notification", "notification_kind_check", { ...PROJECT_ALERT, kind: "message_edited" }],
  ...MESSAGE_NOTIFICATION_KINDS.flatMap((kind) => [
    ...([
      { project_id: "project-1" },
      { conversation_id: null },
      { message_id: null },
      { conversation_id: null, message_id: null },
      { conversation_id: null, message_id: null, project_id: "project-1" },
    ] as Row[]).map((row): [StorageTable, string, Row] => ["notification", "notification_message_check", { kind, ...row }]),
    ["notification", "notification_action_required_check", { kind, action_required: 1 }] as [StorageTable, string, Row],
    ["notification", "notification_actor_check", { kind, actor_user_id: null }] as [StorageTable, string, Row],
  ]),
  ...([
    { project_id: null },
    { conversation_id: "room-1" },
    { message_id: "root-1" },
    { conversation_id: "room-1", message_id: "root-1" },
    { project_id: null, conversation_id: "room-1", message_id: "root-1" },
  ] as Row[]).map((row): [StorageTable, string, Row] => [
    "notification",
    "notification_message_check",
    { ...PROJECT_ALERT, ...row },
  ]),
];
/** CHECKs that say nothing about message kinds: 0009 copied most of them, 0010 added three; other schema tests probe them. */
const COPIED_NOTIFICATION_CHECKS = [
  "notification_not_actor_check",
  "notification_handover_check",
  "notification_workflow_check",
  "notification_request_check",
  "notification_process_source_check",
  "notification_source_version_check",
  "notification_dedup_key_check",
  "notification_read_at_check",
  "notification_created_at_check",
];

const CHECK_CASES: [StorageTable, string, Row][] = [
  ...NEW_TABLES.flatMap((table) =>
    Object.entries(UNPARSEABLE_TIMESTAMPS[table]).flatMap(([name, row]): [StorageTable, string, Row][] => [
      [table, `${table}_${name}_check`, row],
      // Parseable, but not the DEC-029 form; the end of a window must also sort after its start.
      [
        table,
        `${table}_${name}_check`,
        { ...row, [name]: name === "expires_at" ? "2026-12-28 03:00:00" : "2026-12-27 03:00:00" },
      ],
    ]),
  ),
  ["conversation", "conversation_created_at_check", { created_at: "2026-12-27T03:00:00.000Z" }],
  ["message", "message_created_at_check", { created_at: "2026-12-27T10:00:00+07:00" }],
  ["conversation_rate_limit", "conversation_rate_limit_window_start_check", { window_start: "2026-12-27T03:00:00.000Z" }],

  ["conversation", "conversation_kind_check", { ...NO_TEAM, kind: "group" }],
  ["conversation", "conversation_team_scope_check", { team_id: null }],
  ["conversation", "conversation_team_scope_check", { name: null }],
  ["conversation", "conversation_team_scope_check", { name_normalized: null }],
  ["conversation", "conversation_team_scope_check", { ...PROJECT_ROOM, team_id: "team-1", name: "Launch", name_normalized: "launch" }],
  ["conversation", "conversation_team_scope_check", { ...PROJECT_ROOM, team_id: "team-1" }],
  ["conversation", "conversation_team_scope_check", { ...DM_ROOM, team_id: "team-1" }],
  ["conversation", "conversation_team_scope_check", { ...PROJECT_ROOM, name: "Launch" }],
  ["conversation", "conversation_team_scope_check", { ...DM_ROOM, name_normalized: "launch" }],
  ["conversation", "conversation_project_scope_check", { ...PROJECT_ROOM, project_id: null }],
  ["conversation", "conversation_project_scope_check", { project_id: "project-1" }],
  ["conversation", "conversation_project_scope_check", { ...DM_ROOM, project_id: "project-1" }],
  ["conversation", "conversation_dm_scope_check", { ...DM_ROOM, dm_first_user_id: null, dm_second_user_id: null }],
  ["conversation", "conversation_dm_scope_check", { ...DM_ROOM, dm_first_user_id: null }],
  ["conversation", "conversation_dm_scope_check", { ...DM_ROOM, dm_second_user_id: null }],
  ["conversation", "conversation_dm_scope_check", { dm_first_user_id: DIRECTOR }],
  ["conversation", "conversation_dm_scope_check", { dm_first_user_id: DIRECTOR, dm_second_user_id: STAFF }],
  ["conversation", "conversation_dm_scope_check", { dm_second_user_id: STAFF }],
  ["conversation", "conversation_dm_order_check", { ...DM_ROOM, dm_first_user_id: STAFF }],
  ["conversation", "conversation_name_check", { name: "" }],
  ["conversation", "conversation_name_check", { name: "x".repeat(121) }],
  ["conversation", "conversation_name_normalized_check", { name_normalized: "" }],
  ["conversation", "conversation_archive_check", { archived_at: AT }],
  ["conversation", "conversation_archive_check", { archived_by_user_id: OWNER }],
  ["conversation", "conversation_archive_check", { ...PROJECT_ROOM, ...ARCHIVED }],
  ["conversation", "conversation_version_check", { version: 0 }],

  ["message", "message_sequence_check", { sequence: 0 }],
  ["message", "message_sequence_check", { sequence: 1.5 }],
  ["message", "message_sequence_check", { sequence: "latest" }],
  ["message", "message_root_not_self_check", { root_message_id: "message-new" }],
  ["message", "message_body_check", { body: "" }],
  ["message", "message_body_check", { body: "x".repeat(4001) }],
  ["message", "message_body_check", { body: "😀".repeat(4001) }],
  ["message", "message_body_normalized_check", { body_normalized: "" }],
  ["message", "message_version_check", { version: 0 }],

  ["conversation_read_state", "conversation_read_state_last_read_sequence_check", { last_read_sequence: 0 }],
  ["conversation_read_state", "conversation_read_state_last_read_sequence_check", { last_read_sequence: "all" }],

  ["thread_subscription", "thread_subscription_choice_check", { choice: "none" }],
  ["thread_subscription", "thread_subscription_last_read_sequence_check", { last_read_sequence: -1 }],
  ["thread_subscription", "thread_subscription_last_read_sequence_check", { last_read_sequence: "all" }],
  ["thread_subscription", "thread_subscription_version_check", { version: 0 }],
  ["thread_subscription", "thread_subscription_version_check", { version: -1 }],
  ["thread_subscription", "thread_subscription_version_check", { version: 1.5 }],
  ["thread_subscription", "thread_subscription_version_check", { choice: null, version: 1 }],

  ["conversation_rate_limit", "conversation_rate_limit_bucket_kind_check", { bucket_kind: "sign_in" }],
  ["conversation_rate_limit", "conversation_rate_limit_scope_id_check", { scope_id: "" }],
  ["conversation_rate_limit", "conversation_rate_limit_request_count_check", { request_count: 0 }],
  ["conversation_rate_limit", "conversation_rate_limit_request_count_check", { request_count: 1.5 }],
  ["conversation_rate_limit", "conversation_rate_limit_window_check", { expires_at: AT }],
  ["conversation_rate_limit", "conversation_rate_limit_window_check", { expires_at: "2026-12-27T02:59:59Z" }],

  ...NOTIFICATION_CASES,
];

describe("0009 column checks", () => {
  it.each(CHECK_CASES)("rejects a %s row through %s: %j", async (table, constraint, overrides) => {
    await expectRefused(
      () => insertRow(table, overrides),
      new RegExp(`CHECK constraint failed: ${constraint}\\b`),
    );
  });

  it("probes every CHECK the migration declares", async () => {
    const declared = (
      await Promise.all(
        CONVERSATION_TABLES_CHILD_FIRST.map((table) =>
          readRows<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table),
        ),
      )
    )
      .flat()
      .flatMap(({ sql }) => [...sql.matchAll(/CONSTRAINT "(\w+)" CHECK/g)].map((match) => match[1] ?? ""));
    const probed = new Set(CHECK_CASES.map(([, constraint]) => constraint));
    expect([...probed, ...COPIED_NOTIFICATION_CHECKS].sort()).toEqual(declared.sort());
  });

  it("probes every timestamp column with text SQLite cannot parse", async () => {
    const columns = await forEachTable(async (table) =>
      (
        await readRows<{ name: string }>(
          "SELECT name FROM pragma_table_info(?) WHERE name GLOB '*_at' OR name = 'window_start'",
          table,
        )
      )
        .map(({ name }) => name)
        .sort(),
    );
    for (const table of NEW_TABLES) {
      expect([table, Object.keys(UNPARSEABLE_TIMESTAMPS[table]).sort()]).toEqual([table, columns[table]]);
    }
  });

  it("accepts both message kinds and a project kind as updates", async () => {
    await insertRow("notification");
    await insertRow("notification", { id: "notification-2", kind: "message_replied", dedup_key: "message:other" });
    await insertRow("notification", { id: "notification-3", ...PROJECT_ALERT, dedup_key: "task_accepted:task-1:1" });
    expect(await readRows("SELECT COUNT(*) AS value FROM notification")).toEqual([{ value: 3 }]);
  });

  it("accepts the longest body in code points and a normalized text longer than its body", async () => {
    await insertRow("message", { body: "😀".repeat(4000), body_normalized: "😀".repeat(4000) });
    // One code point that NFKC turns into 18.
    const body = "\ufdfa".repeat(4000);
    const bodyNormalized = normalizeName(body);
    expect([...bodyNormalized].length).toBe(72_000);
    await insertRow("message", { id: "message-long", sequence: 3, body, body_normalized: bodyNormalized });
    await insertRow("conversation", { name: "\ufdfa".repeat(120), name_normalized: normalizeName("\ufdfa".repeat(120)) });
  });

  it("accepts every room kind, an archived channel or dm and progress without a choice", async () => {
    await insertRow("conversation", { ...ARCHIVED, name: "x".repeat(120) });
    await insertRow("conversation", { ...PROJECT_ROOM, id: "room-p" });
    await insertRow("conversation", { ...DM_ROOM, ...ARCHIVED, id: "room-dm" });
    await insertRow("thread_subscription", { choice: null, version: 0, last_read_sequence: 7 });
    await insertRow("thread_subscription", { actor_id: DIRECTOR, choice: "mute", version: 3 });
    expect(await readRows("SELECT COUNT(*) AS value FROM conversation")).toEqual([{ value: 5 }]);
  });
});

describe("message alerts while `rooms` is off", () => {
  it("lists and counts no message alert, even for its own recipient", async () => {
    const db = createDb(env.DB);
    for (const kind of MESSAGE_NOTIFICATION_KINDS) {
      await insertRow("notification", { id: kind, kind, recipient_user_id: OWNER, dedup_key: kind });
    }
    await insertRow("notification", {
      ...PROJECT_ALERT,
      id: "notification-task",
      recipient_user_id: OWNER,
      dedup_key: "task_accepted:task-1:1",
    });
    const scope = { userId: OWNER, role: "owner" as const, teamIds: ["team-1"] };
    const items = await listInboxItems(db, scope, "updates", { after: null, fetchLimit: 10 });
    expect(items.map((item) => item.id)).toEqual(["notification-task"]);
    expect(await countUnreadInboxItems(db, scope)).toEqual({ unreadCount: 1, byTab: { action: 0, updates: 1 } });
  });
});

describe("0009 query plans", () => {
  // The SQL the later tasks need, so a missing index shows before the schema is closed (`HM-L1-04`).
  it.each<[string, string, string]>([
    [
      "room history",
      "SELECT id FROM message WHERE conversation_id = ? AND root_message_id IS NULL AND sequence < 9 ORDER BY sequence DESC LIMIT 31",
      "message_conversation_id_root_message_id_sequence_idx (conversation_id=? AND root_message_id=? AND sequence<?)",
    ],
    [
      "thread read",
      "SELECT id FROM message WHERE conversation_id = ? AND root_message_id = 'root-1' ORDER BY sequence LIMIT 31",
      "message_conversation_id_root_message_id_sequence_idx (conversation_id=? AND root_message_id=?)",
    ],
    [
      "next sequence",
      "SELECT MAX(sequence) FROM message WHERE conversation_id = ?",
      "message_conversation_id_sequence_uq (conversation_id=?)",
    ],
    [
      "followers of a root",
      "SELECT actor_id FROM thread_subscription WHERE root_id = ? AND choice = 'follow'",
      "thread_subscription_root_id_actor_id_idx (root_id=?)",
    ],
    [
      "saved list",
      "SELECT message_id FROM message_save WHERE actor_id = ? ORDER BY created_at DESC, message_id DESC LIMIT 31",
      "message_save_actor_id_created_at_message_id_idx (actor_id=?)",
    ],
    [
      "tasks of a message",
      "SELECT task_id FROM message_task_source WHERE message_id = ?",
      "message_task_source_message_id_idx (message_id=?)",
    ],
    [
      "ended rate windows",
      "SELECT rowid FROM conversation_rate_limit WHERE expires_at <= ? LIMIT 100",
      "conversation_rate_limit_expires_at_idx (expires_at<?)",
    ],
    ["rooms of a team", "SELECT id FROM conversation WHERE team_id = ?", "conversation_team_id_name_normalized_uq (team_id=?)"],
  ])("reads the %s through its index, without a scan or a sort", async (_label, sql, index) => {
    const details = (await readRows<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, "x")).map((row) => row.detail);
    expect(details).toHaveLength(1);
    expect(details[0]).toMatch(/^SEARCH /);
    expect(details[0]).toContain(index);
  });
});
