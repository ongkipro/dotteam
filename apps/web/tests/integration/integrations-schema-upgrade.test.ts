import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { INTEGRATION_TABLES_CHILD_FIRST } from "../helpers/db-integrations-reset";

// TASK-122: 0007 -> 0008 on a database that already holds rows, on the
// test-only `TEST_MIGRATION_DB` (empty at the start: storage is isolated per
// test file). 0008 only adds tables, so every older table keeps its stored
// SQL, its indexes and its rows with their rowids; a rebuild of
// `task_evidence` or another parent would renumber the gap left below.

const DB = env.TEST_MIGRATION_DB;
const INTEGRATIONS_MIGRATION_NAME = "0008_integrations_schema.sql";
const OWNER = "user-owner";
const STAFF = "user-staff";

async function readRows(sql: string, db = DB): Promise<Record<string, unknown>[]> {
  return (await db.prepare(sql).all<Record<string, unknown>>()).results;
}

/** Every application table and index with its stored SQL. */
function readSchemaObjects(db = DB): Promise<Record<string, unknown>[]> {
  return readRows(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' ORDER BY type, name",
    db,
  );
}

function insert(table: string, values: Record<string, string | number | null>) {
  const names = Object.keys(values);
  return DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

/** Rows of the 0007 schema that 0008 points at or that later Batch 05 tasks write next to. */
function seedRows() {
  return [
    ...[OWNER, STAFF].flatMap((id) => [
      insert("user", { id, name: `Synthetic ${id}`, email: `${id}@dotteam.test` }),
      insert("member", { id: `member-${id}`, user_id: id, role: id === OWNER ? "owner" : "staff", version: 2 }),
    ]),
    insert("project", {
      id: "project-1",
      name: "Synthetic Launch",
      name_normalized: "synthetic launch",
      owner_user_id: OWNER,
      created_by_user_id: OWNER,
      lifecycle: "active",
      version: 3,
      last_mutation_id: "mutation-project",
    }),
    insert("task", {
      id: "task-1",
      project_id: "project-1",
      title: "Draft launch copy",
      title_normalized: "draft launch copy",
      status: "in_progress",
      assignee_user_id: STAFF,
      created_by_user_id: OWNER,
      version: 4,
    }),
    ...["evidence-1", "evidence-gap", "evidence-2"].map((id) =>
      insert("task_evidence", {
        id,
        task_id: "task-1",
        kind: "external_url",
        url: `https://example.test/${id}`,
        label: "Staging build",
        added_by_user_id: STAFF,
        withdrawn_at: id === "evidence-2" ? "2026-12-26T03:00:00Z" : null,
        withdrawn_by_user_id: id === "evidence-2" ? STAFF : null,
      }),
    ),
    insert("share_link", {
      id: "link-1",
      project_id: "project-1",
      token_hash: "a".repeat(64),
      label: "Client team",
      created_by_user_id: OWNER,
    }),
    insert("audit_event", {
      id: "audit-1",
      actor_id: STAFF,
      transport: "web",
      action: "task_evidence.added",
      resource_type: "task_evidence",
      resource_id: "evidence-1",
      resource_version: 1,
      mutation_id: "mutation-evidence",
      payload_json: "{}",
    }),
    insert("mutation_receipt", {
      id: "receipt-1",
      actor_id: STAFF,
      idempotency_key: "key-evidence",
      operation: "task_evidence.added",
      payload_digest: "digest",
      mutation_id: "mutation-evidence",
      resource_type: "task_evidence",
      resource_id: "evidence-1",
      resource_version: 1,
      result_json: "{}",
    }),
  ];
}

it("adds the 0008 tables to a filled 0007 database and changes nothing else", async () => {
  const older = env.TEST_D1_MIGRATIONS.filter((migration) => migration.name < INTEGRATIONS_MIGRATION_NAME);
  expect(older.at(-1)?.name).toBe("0007_domain_schema_v4.sql");
  await applyD1Migrations(DB, older);
  await DB.batch(seedRows());
  await DB.prepare("DELETE FROM task_evidence WHERE id = 'evidence-gap'").run();

  const objectsBefore = await readSchemaObjects();
  const tables = objectsBefore.filter((object) => object.type === "table").map((object) => String(object.name));
  const readTables = async () => {
    const rows: Record<string, unknown> = {};
    for (const table of tables) {
      rows[table] = await readRows(`SELECT rowid AS "rowid", * FROM ${table} ORDER BY rowid`);
    }
    return rows;
  };
  const rowsBefore = await readTables();
  expect(rowsBefore.task_evidence).toMatchObject([
    { rowid: 1, id: "evidence-1" },
    { rowid: 3, id: "evidence-2" },
  ]);

  await applyD1Migrations(
    DB,
    env.TEST_D1_MIGRATIONS.filter((migration) => migration.name <= INTEGRATIONS_MIGRATION_NAME),
  );

  expect(await readRows("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")).toEqual([
    { name: INTEGRATIONS_MIGRATION_NAME },
  ]);
  const objectsAfter = await readSchemaObjects();
  const added = objectsAfter.filter((object) => !tables.includes(String(object.tbl_name)));
  expect(objectsAfter.filter((object) => !added.includes(object))).toEqual(objectsBefore);
  expect(added.filter((object) => object.type === "table").map((object) => object.name)).toEqual(
    [...INTEGRATION_TABLES_CHILD_FIRST].sort(),
  );
  expect(await readTables()).toEqual(rowsBefore);
  for (const table of INTEGRATION_TABLES_CHILD_FIRST) {
    expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
  }
  expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);

  // The new tables are the same as on a database that started empty, and their keys resolve against the older rows.
  const integrationTables: readonly unknown[] = INTEGRATION_TABLES_CHILD_FIRST;
  expect((await readSchemaObjects(env.DB)).filter((object) => integrationTables.includes(object.tbl_name))).toEqual(added);
  await DB.batch([
    insert("personal_access_token", {
      id: "token-1",
      token_hash: "b".repeat(64),
      token_prefix: "dtp_AbC-_123",
      label: "Laptop CLI",
      user_id: STAFF,
      transport_scope: "cli",
      scopes_json: '["tasks:read"]',
      expires_at: "2027-01-26T03:00:00Z",
      created_by_user_id: OWNER,
      created_at: "2026-12-27T03:00:00Z",
    }),
    insert("github_repo_mapping", {
      id: "mapping-1",
      project_id: "project-1",
      repo_full_name: "example-org/example-repo",
      allowed_events_json: '["pull_request"]',
      created_by_user_id: OWNER,
    }),
    insert("integration_receipt", {
      id: "delivery-1",
      provider: "github",
      delivery_id: "00000000-0000-4000-8000-000000000001",
      mapping_id: "mapping-1",
      event_type: "pull_request",
      outcome: "attached",
      attached_count: 1,
    }),
    insert("task_evidence_provenance", {
      id: "provenance-1",
      task_evidence_id: "evidence-1",
      task_id: "task-1",
      provider: "github",
      repo_full_name: "example-org/example-repo",
      external_id: "pr:42",
      event_type: "pull_request",
      source_actor: "octo-example",
      source_state: "open",
      source_updated_at: "2026-12-27T02:59:00Z",
      delivery_id: "00000000-0000-4000-8000-000000000001",
    }),
  ]);
  expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
});
