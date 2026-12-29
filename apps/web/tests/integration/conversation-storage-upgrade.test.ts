import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  NOTIFICATION_KINDS,
  REQUEST_NOTIFICATION_KINDS,
  WORKFLOW_NOTIFICATION_KINDS,
  type NotificationKind,
} from "../../src/db/schema";
import { CONVERSATION_TABLES_CHILD_FIRST } from "../helpers/db-conversation-reset";

// TASK-111: 0008 -> 0009 on a database that already holds rows, on the
// test-only `TEST_MIGRATION_DB` (empty at the start: storage is isolated per
// test file). 0009 rebuilds only the `notification` leaf, so every row of
// every table keeps its values and rowid and every other table keeps its
// stored SQL. The first case makes the copy fail and proves the rollback.

const DB = env.TEST_MIGRATION_DB;
const PREVIOUS = "0008_integrations_schema.sql";
const MIGRATION = "0009_conversations_schema.sql";
const OWNER = "user-owner";
const STAFF = "user-staff";
const AT = "2026-12-26T03:00:00Z";
/** The kinds that existed once 0009 was applied; later migrations add more. */
type KindOf0009 = Exclude<
  NotificationKind,
  (typeof WORKFLOW_NOTIFICATION_KINDS)[number] | (typeof REQUEST_NOTIFICATION_KINDS)[number]
>;
const LATER_KINDS: readonly string[] = [...WORKFLOW_NOTIFICATION_KINDS, ...REQUEST_NOTIFICATION_KINDS];
const NEW_TABLES: readonly string[] = CONVERSATION_TABLES_CHILD_FIRST.filter((table) => table !== "notification");

type Row = Record<string, string | number | null>;

async function readRows(sql: string): Promise<Record<string, unknown>[]> {
  return (await DB.prepare(sql).all<Record<string, unknown>>()).results;
}

function readSchemaObjects(): Promise<Record<string, unknown>[]> {
  return readRows(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY type, name",
  );
}

function insert(table: string, values: Row) {
  const names = Object.keys(values);
  return DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

/** The source columns of every kind that 0008 knows, typed so a new project kind must be added here. */
const OLD_KIND_SOURCES: Record<Exclude<KindOf0009, "message_mentioned" | "message_replied">, Row> = {
  task_assigned: { action_required: 1, task_id: "task-1" },
  review_requested: { action_required: 1, task_id: "task-1" },
  changes_requested: { action_required: 1, task_id: "task-1" },
  blocker_assigned: { action_required: 1, blocker_id: "blocker-1" },
  handover_offered: { action_required: 1, handover_id: "handover-1" },
  handover_changes_requested: { action_required: 1, handover_id: "handover-1" },
  handover_escalated: { action_required: 1, handover_id: "handover-1", actor_user_id: null },
  comment_assigned: { action_required: 1, comment_id: "comment-1" },
  mentioned: { action_required: 0, comment_id: "comment-1", project_update_id: "update-1", source_version: null },
  task_accepted: { action_required: 0, task_id: "task-1" },
  task_reopened: { action_required: 0, task_id: "task-1" },
  handover_acknowledged: { action_required: 0, handover_id: "handover-1" },
};
const OLD_KINDS = Object.keys(OLD_KIND_SOURCES);

function notificationRow(id: string, kind: string, source: Row, read: boolean) {
  return insert("notification", {
    id,
    recipient_user_id: STAFF,
    kind,
    project_id: "project-1",
    actor_user_id: OWNER,
    source_version: 2,
    dedup_key: `${kind}:${id}`,
    read_at: read ? "2026-12-26T04:00:00Z" : null,
    created_at: AT,
    ...source,
  });
}

function seedRows() {
  return [
    ...[OWNER, STAFF].flatMap((id) => [
      insert("user", { id, name: `Synthetic ${id}`, email: `${id}@dotteam.test` }),
      insert("member", { id: `member-${id}`, user_id: id, role: id === OWNER ? "owner" : "staff", version: 2 }),
    ]),
    ...["team-1", "team-2"].map((id) => insert("team", { id, name: id, name_normalized: id })),
    insert("project", {
      id: "project-1",
      name: "Synthetic Launch",
      name_normalized: "synthetic launch",
      owner_user_id: OWNER,
      created_by_user_id: OWNER,
    }),
    insert("task", {
      id: "task-1",
      project_id: "project-1",
      title: "Draft launch copy",
      title_normalized: "draft launch copy",
      created_by_user_id: OWNER,
    }),
    insert("blocker", {
      id: "blocker-1",
      project_id: "project-1",
      task_id: "task-1",
      impact: "Launch moves",
      next_action: "Ask for access",
      follow_up_date: "2026-12-30",
      owner_user_id: STAFF,
      raised_by_user_id: OWNER,
    }),
    insert("project_update", {
      id: "update-1",
      project_id: "project-1",
      author_user_id: OWNER,
      period_start: "2026-12-20",
      period_end: "2026-12-26",
      summary: "Copy drafted",
      summary_normalized: "copy drafted",
    }),
    insert("comment", {
      id: "comment-1",
      project_id: "project-1",
      project_update_id: "update-1",
      author_user_id: OWNER,
      body: "Please check",
    }),
    insert("handover", {
      id: "handover-1",
      project_id: "project-1",
      title: "Design files",
      title_normalized: "design files",
      sending_team_id: "team-1",
      receiving_team_id: "team-2",
      custody_team_id: "team-1",
      created_by_user_id: OWNER,
    }),
    // Ids run against the insert order, so a copy that sorts by id would renumber the rows.
    ...Object.entries(OLD_KIND_SOURCES).flatMap(([kind, source], index) => [
      notificationRow(`notification-${String(99 - index)}`, kind, source, index % 2 === 0),
      ...(index % 4 === 0 ? [notificationRow(`gap-${String(index)}`, kind, source, false)] : []),
    ]),
  ];
}

/** Columns of `notification` in order, without `cid`, and its foreign keys, one line per key. */
async function readNotificationShape() {
  return {
    columns: await readRows(
      'SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(\'notification\') ORDER BY cid',
    ),
    foreignKeys: (
      await readRows(
        `SELECT group_concat("from", ',') || ' -> ' || "table" || '.' || group_concat("to", ',')
                || ' ' || on_update || ' ' || on_delete AS line
         FROM (SELECT * FROM pragma_foreign_key_list('notification') ORDER BY id, seq) GROUP BY id`,
      )
    ).map((row) => String(row.line)),
  };
}

async function readTables(tables: readonly string[]) {
  const rows: Record<string, Record<string, unknown>[]> = {};
  for (const table of tables) {
    rows[table] = await readRows(`SELECT rowid AS "rowid", * FROM ${table} ORDER BY rowid`);
  }
  return rows;
}

it("rebuilds only notification over a filled 0008 database, or nothing at all", async () => {
  const older = env.TEST_D1_MIGRATIONS.filter((migration) => migration.name < MIGRATION);
  const upTo = env.TEST_D1_MIGRATIONS.filter((migration) => migration.name <= MIGRATION);
  expect(older.at(-1)?.name).toBe(PREVIOUS);
  expect([...OLD_KINDS, "message_mentioned", "message_replied"].sort()).toEqual(
    NOTIFICATION_KINDS.filter((kind) => !LATER_KINDS.includes(kind)).sort(),
  );

  // No other table is dropped or altered; a rebuild with the same text would show nowhere else.
  const rebuilds = (upTo.at(-1)?.queries ?? []).flatMap((query) =>
    [...query.matchAll(/\b(DROP|ALTER)\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`[]?(\w+)/gi)].map((match) => `${match[1]} ${match[2]}`),
  );
  expect(rebuilds).toEqual(["DROP notification", "ALTER __new_notification"]);

  // What the same migrations build on an empty database; `env.DB` would also hold every later one.
  await applyD1Migrations(DB, upTo);
  const freshObjects = await readSchemaObjects();
  await DB.batch(
    [...freshObjects.filter((object) => object.type === "table").map((object) => String(object.name)), "d1_migrations"].map(
      (table) => DB.prepare(`DROP TABLE ${table}`),
    ),
  );
  expect(await readSchemaObjects()).toEqual([]);

  await applyD1Migrations(DB, older);
  await DB.batch(seedRows());
  await DB.prepare("DELETE FROM notification WHERE id GLOB 'gap-*'").run();

  const objectsBefore = await readSchemaObjects();
  const tables = objectsBefore.filter((object) => object.type === "table").map((object) => String(object.name));
  const rowsBefore = await readTables(tables);
  const shapeBefore = await readNotificationShape();
  expect(rowsBefore.notification?.map((row) => row.rowid)).toEqual([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14, 15]);

  // Rollback: the last statement of 0009 fails, so the rebuild and the new tables must all be undone.
  const broken = upTo.map((migration) =>
    migration.name === MIGRATION
      ? { ...migration, queries: [...migration.queries, "INSERT INTO notification (id) VALUES ('broken')"] }
      : migration,
  );
  await expect(applyD1Migrations(DB, broken)).rejects.toThrow(/NOT NULL constraint failed: notification/);
  expect(await readSchemaObjects()).toEqual(objectsBefore);
  expect(await readTables(tables)).toEqual(rowsBefore);
  expect(await readRows("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")).toEqual([{ name: PREVIOUS }]);

  await applyD1Migrations(DB, upTo);

  expect(await readRows("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")).toEqual([{ name: MIGRATION }]);
  expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  // Same rows, same rowids; notification only gains two empty columns.
  expect(await readTables(tables)).toEqual({
    ...rowsBefore,
    notification: rowsBefore.notification?.map((row) => ({ ...row, conversation_id: null, message_id: null })),
  });

  // Old columns and keys are equal except the nullable project; two columns and one composite key are new.
  const shapeAfter = await readNotificationShape();
  const isNew = (column: Record<string, unknown>) => ["conversation_id", "message_id"].includes(String(column.name));
  expect(shapeAfter.columns.filter((column) => !isNew(column))).toEqual(
    shapeBefore.columns.map((column) => (column.name === "project_id" ? { ...column, notnull: 0 } : column)),
  );
  expect(shapeAfter.columns.filter(isNew)).toEqual(
    ["conversation_id", "message_id"].map((name) => ({ name, type: "TEXT", notnull: 0, dflt_value: null, pk: 0 })),
  );
  expect(shapeAfter.foreignKeys.sort()).toEqual(
    [...shapeBefore.foreignKeys, "conversation_id,message_id -> message.conversation_id,id NO ACTION NO ACTION"].sort(),
  );

  // Every older object keeps its stored SQL except the rebuilt table; its indexes come back unchanged.
  const objectsAfter = await readSchemaObjects();
  const added = objectsAfter.filter((object) => NEW_TABLES.includes(String(object.tbl_name)));
  const withoutNotificationTable = (objects: Record<string, unknown>[]) =>
    objects.filter((object) => object.name !== "notification" && !NEW_TABLES.includes(String(object.tbl_name)));
  expect(withoutNotificationTable(objectsAfter)).toEqual(withoutNotificationTable(objectsBefore));
  expect(objectsAfter.filter((object) => object.type === "index" && object.tbl_name === "notification")).toHaveLength(3);
  expect(added.filter((object) => object.type === "table").map((object) => object.name)).toEqual([...NEW_TABLES].sort());
  for (const table of NEW_TABLES) {
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
  }
  // An upgraded database and one that started empty have the same schema.
  expect(objectsAfter).toEqual(freshObjects);

  // The new keys resolve against the older rows.
  await DB.batch([
    insert("conversation", { id: "room-1", kind: "project", project_id: "project-1", created_by_user_id: OWNER }),
    insert("message", {
      id: "message-1",
      conversation_id: "room-1",
      sequence: 1,
      sender_user_id: OWNER,
      body: "Hello",
      body_normalized: "hello",
    }),
    insert("message_task_source", { task_id: "task-1", message_id: "message-1" }),
    insert("notification", {
      id: "notification-message",
      recipient_user_id: STAFF,
      kind: "message_mentioned",
      action_required: 0,
      conversation_id: "room-1",
      message_id: "message-1",
      actor_user_id: OWNER,
      dedup_key: "message:message-1",
    }),
  ]);
  expect(await readRows("SELECT rowid AS \"rowid\" FROM notification WHERE id = 'notification-message'")).toEqual([
    { rowid: 16 },
  ]);
  expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
});
