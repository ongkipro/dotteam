import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  NOTIFICATION_KINDS,
  REQUEST_NOTIFICATION_KINDS,
  WORKFLOW_NOTIFICATION_KINDS,
  type NotificationKind,
} from "../../src/db/schema";
import { PROCESS_TABLES_CHILD_FIRST } from "../helpers/db-process-reset";

// TASK-135: 0009 -> 0010 on a database that already holds rows, on the
// test-only `TEST_MIGRATION_DB` (empty at the start: storage is isolated per
// test file). 0010 rebuilds only the `notification` leaf and adds one empty
// column to `project`, so every row of every table keeps its values and rowid
// and every other table keeps its stored SQL. The first case makes the
// migration fail and proves the rollback.

const DB = env.TEST_MIGRATION_DB;
const PREVIOUS = "0009_conversations_schema.sql";
const MIGRATION = "0010_process_schema.sql";
const OWNER = "user-owner";
const STAFF = "user-staff";
const AT = "2026-12-27T03:00:00Z";
const NEW_TABLES: readonly string[] = PROCESS_TABLES_CHILD_FIRST.filter((table) => table !== "notification");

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

const NEW_KINDS = [...WORKFLOW_NOTIFICATION_KINDS, ...REQUEST_NOTIFICATION_KINDS];
const NEW_SOURCES = ["workflow_run_id", "workflow_run_step_id", "intake_item_id", "scope_change_id"];

/** The source columns of every kind that 0009 knows. */
const OLD_KIND_SOURCES: Record<Exclude<NotificationKind, (typeof NEW_KINDS)[number]>, Row> = {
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
  message_mentioned: { action_required: 0, project_id: null, conversation_id: "room-1", message_id: "message-1" },
  message_replied: { action_required: 0, project_id: null, conversation_id: "room-1", message_id: "message-1" },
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
    read_at: read ? "2026-12-27T04:00:00Z" : null,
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
    insert("conversation", { id: "room-1", kind: "project", project_id: "project-1", created_by_user_id: OWNER }),
    insert("message", {
      id: "message-1",
      conversation_id: "room-1",
      sequence: 1,
      sender_user_id: OWNER,
      body: "Hello",
      body_normalized: "hello",
    }),
    insert("project_baseline", {
      id: "baseline-1",
      project_id: "project-1",
      baseline_version: 1,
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

it("rebuilds only notification over a filled 0009 database, or nothing at all", async () => {
  const older = env.TEST_D1_MIGRATIONS.filter((migration) => migration.name < MIGRATION);
  const upTo = env.TEST_D1_MIGRATIONS.filter((migration) => migration.name <= MIGRATION);
  expect(older.at(-1)?.name).toBe(PREVIOUS);
  expect([...OLD_KINDS, ...NEW_KINDS].sort()).toEqual([...NOTIFICATION_KINDS].sort());

  // Foreign keys are deferred, never switched off, and every timestamp has the DEC-029 form.
  const statements = (upTo.at(-1)?.queries ?? []).map((query) => query.replaceAll(/^--.*$/gm, "").trim());
  expect(statements[0]).toBe("PRAGMA defer_foreign_keys = on");
  expect(statements.filter((query) => /\bdatetime\s*\(|CURRENT_TIMESTAMP|foreign_keys\s*=\s*off/i.test(query))).toEqual([]);

  // No other table is dropped; `project` only gains a column. A rebuild with the same text would show nowhere else.
  const rebuilds = (upTo.at(-1)?.queries ?? []).flatMap((query) =>
    [...query.matchAll(/\b(DROP|ALTER)\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`[]?(\w+)/gi)].map((match) => `${match[1]} ${match[2]}`),
  );
  expect(rebuilds).toEqual(["DROP notification", "ALTER __new_notification", "ALTER project"]);

  // What the same migrations build on an empty database; `env.DB` would also hold every later one.
  await applyD1Migrations(DB, upTo);
  const freshObjects = await readSchemaObjects();
  await DB.batch(
    [
      // The four modules point at nobody, so the empty tables can go in any order.
      ...freshObjects.filter((object) => object.type === "table").map((object) => String(object.name)),
      "d1_migrations",
    ].map((table) => DB.prepare(`DROP TABLE ${table}`)),
  );
  expect(await readSchemaObjects()).toEqual([]);

  await applyD1Migrations(DB, older);
  await DB.batch(seedRows());
  await DB.prepare("DELETE FROM notification WHERE id GLOB 'gap-*'").run();

  const objectsBefore = await readSchemaObjects();
  const tables = objectsBefore.filter((object) => object.type === "table").map((object) => String(object.name));
  const rowsBefore = await readTables(tables);
  const shapeBefore = await readNotificationShape();
  expect(rowsBefore.notification?.map((row) => row.rowid)).toEqual([1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14, 15, 16, 18]);

  // Rollback: a statement after the last one of 0010 fails, so the rebuild and the new tables must all be undone.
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
  // Same rows, same rowids; notification gains four empty columns and project one.
  const noSource = Object.fromEntries(NEW_SOURCES.map((column) => [column, null]));
  expect(await readTables(tables)).toEqual({
    ...rowsBefore,
    notification: rowsBefore.notification?.map((row) => ({ ...row, ...noSource })),
    project: rowsBefore.project?.map((row) => ({ ...row, client_id: null })),
  });

  // Old columns and keys of notification are equal; four columns and four keys, two of them pairs, are new.
  const shapeAfter = await readNotificationShape();
  const isNew = (column: Record<string, unknown>) => NEW_SOURCES.includes(String(column.name));
  expect(shapeAfter.columns.filter((column) => !isNew(column))).toEqual(shapeBefore.columns);
  expect(shapeAfter.columns.filter(isNew)).toEqual(
    NEW_SOURCES.map((name) => ({ name, type: "TEXT", notnull: 0, dflt_value: null, pk: 0 })),
  );
  expect(shapeAfter.foreignKeys.sort()).toEqual(
    [
      ...shapeBefore.foreignKeys,
      "intake_item_id -> intake_item.id NO ACTION NO ACTION",
      "intake_item_id,scope_change_id -> scope_change.intake_item_id,id NO ACTION NO ACTION",
      "workflow_run_id -> workflow_run.id NO ACTION NO ACTION",
      "workflow_run_id,workflow_run_step_id -> workflow_run_step.run_id,id NO ACTION NO ACTION",
    ].sort(),
  );

  // Every older object keeps its stored SQL except the rebuilt table and project; indexes come back unchanged.
  const objectsAfter = await readSchemaObjects();
  const added = objectsAfter.filter((object) => NEW_TABLES.includes(String(object.tbl_name)));
  const unchanged = (objects: Record<string, unknown>[]) =>
    objects.filter(
      (object) =>
        !["notification", "project", "project_client_id_idx"].includes(String(object.name)) &&
        !NEW_TABLES.includes(String(object.tbl_name)),
    );
  expect(unchanged(objectsAfter)).toEqual(unchanged(objectsBefore));
  expect(objectsAfter.filter((object) => object.type === "index" && object.tbl_name === "notification")).toHaveLength(3);
  expect(added.filter((object) => object.type === "table").map((object) => object.name)).toEqual([...NEW_TABLES].sort());
  for (const table of NEW_TABLES.filter((name) => name !== "workspace_module")) {
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
  }
  expect(
    await readRows("SELECT id, enabled, updated_by_user_id, version, last_mutation_id FROM workspace_module ORDER BY id"),
  ).toEqual(
    ["clients", "knowledge", "requests", "workflows"].map((id) => ({
      id,
      enabled: 0,
      updated_by_user_id: null,
      version: 1,
      last_mutation_id: null,
    })),
  );
  // An upgraded database and one that started empty have the same schema.
  expect(objectsAfter).toEqual(freshObjects);

  // The new keys resolve against the older rows.
  await DB.batch([
    insert("client", { id: "client-1", name: "Client", name_normalized: "client", created_by_user_id: OWNER }),
    DB.prepare("UPDATE project SET client_id = 'client-1' WHERE id = 'project-1'"),
    insert("intake_item", {
      id: "intake-1",
      kind: "request",
      title: "Add a page",
      title_normalized: "add a page",
      project_id: "project-1",
      status: "out_of_scope",
      captured_by_user_id: STAFF,
    }),
    insert("scope_change", {
      id: "scope-1",
      intake_item_id: "intake-1",
      project_id: "project-1",
      base_baseline_version: 1,
      schedule_impact_days: 0,
      cost_impact_idr: -1,
      reason: "One page less",
      proposed_by_user_id: OWNER,
    }),
    insert("notification", {
      id: "notification-scope",
      recipient_user_id: STAFF,
      kind: "scope_change_decided",
      action_required: 0,
      intake_item_id: "intake-1",
      scope_change_id: "scope-1",
      actor_user_id: OWNER,
      dedup_key: "scope_change_decided:scope-1",
    }),
  ]);
  expect(await readRows("SELECT rowid AS \"rowid\" FROM notification WHERE id = 'notification-scope'")).toEqual([
    { rowid: 19 },
  ]);
  expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
});
