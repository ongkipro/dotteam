import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { CLIENT_JOURNEY_TABLES_CHILD_FIRST } from "../helpers/db-client-journey-reset";
import { CONVERSATION_TABLES_CHILD_FIRST } from "../helpers/db-conversation-reset";
import { COORDINATION_TABLES_CHILD_FIRST } from "../helpers/db-coordination-reset";
import { EXECUTION_TABLES_CHILD_FIRST } from "../helpers/db-execution-reset";
import { INTEGRATION_TABLES_CHILD_FIRST } from "../helpers/db-integrations-reset";

// TASK-033: upgrade a database that already holds Batch 00a rows from
// 0000-0003 to 0004 on the test-only `TEST_MIGRATION_DB` binding, so the
// migration is proven on real rows rather than only on an empty schema.
// TASK-054: the same for 0004 -> 0005 over Batch 01 rows.
// TASK-076: the same for 0005 -> 0006 over Batch 02 rows (leaf rebuilds and
// parent ADD COLUMNs).
// TASK-096: the same for 0006 -> 0007 over Batch 03 rows (the
// `project_lifecycle_event` leaf rebuild and the `project` archive columns).

const DB = env.TEST_MIGRATION_DB;

const PRE_DOMAIN_MIGRATION_NAMES = [
  "0000_spike_schema.sql",
  "0001_auth_identity.sql",
  "0002_invitation_lifecycle.sql",
  "0003_files_lifecycle.sql",
];
const DOMAIN_MIGRATION_NAME = "0004_domain_schema_v1.sql";
const EXECUTION_MIGRATION_NAME = "0005_domain_schema_v2.sql";
const COORDINATION_MIGRATION_NAME = "0006_domain_schema_v3.sql";
const CLIENT_JOURNEY_MIGRATION_NAME = "0007_domain_schema_v4.sql";

const OWNER = { userId: "user-owner", memberId: "member-owner", name: "Synthetic Owner" };
const STAFF = { userId: "user-staff", memberId: "member-staff", name: "Synthetic Staff" };

// Children before parents; covers the tables of every schema generation.
const ALL_TABLES_CHILD_FIRST = [
  ...CONVERSATION_TABLES_CHILD_FIRST,
  ...INTEGRATION_TABLES_CHILD_FIRST,
  ...CLIENT_JOURNEY_TABLES_CHILD_FIRST,
  ...COORDINATION_TABLES_CHILD_FIRST,
  ...EXECUTION_TABLES_CHILD_FIRST,
  "project_team",
  "team_membership",
  "project",
  "team",
  "file_revision",
  "file_object",
  "upload_reservation",
  "audit_event",
  "mutation_receipt",
  "outbox_event",
  "spike_task",
  "spike_actor",
  "invitation",
  "member",
  "session",
  "account",
  "verification",
  "auth_rate_limit",
  "user",
  "d1_migrations",
];

async function dropEveryTable(): Promise<void> {
  await DB.batch(ALL_TABLES_CHILD_FIRST.map((table) => DB.prepare(`DROP TABLE IF EXISTS ${table}`)));
}

async function applyMigrationsNamed(names: readonly string[]): Promise<void> {
  const migrations = env.TEST_D1_MIGRATIONS.filter((migration) => names.includes(migration.name));
  expect(migrations.map((migration) => migration.name)).toEqual(names);
  await applyD1Migrations(DB, migrations);
}

async function applyPreDomainMigrations(): Promise<void> {
  await applyMigrationsNamed(PRE_DOMAIN_MIGRATION_NAMES);
}

async function appliedMigrationNames(): Promise<string[]> {
  const { results } = await DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{
    name: string;
  }>();
  return results.map((row) => row.name);
}

async function tableNames(pattern: string): Promise<string[]> {
  const { results } = await DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB ? ORDER BY name",
  )
    .bind(pattern)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

/**
 * The Batch 00a write shape of bootstrap and invite accept: user, credential
 * account, membership, the bridging `spike_actor` row with the same id, and
 * an audit event whose actor is that id.
 */
function seedPre0004Identity(
  identity: { userId: string; memberId: string; name: string },
  role: "owner" | "staff",
  action: string,
) {
  return [
    DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
      identity.userId,
      identity.name,
      `${identity.userId}@dotteam.test`,
    ),
    DB.prepare(
      "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, 'synthetic-hash')",
    ).bind(`account-${identity.userId}`, identity.userId, identity.userId),
    DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, ?, 'active')").bind(
      identity.memberId,
      identity.userId,
      role,
    ),
    DB.prepare("INSERT INTO spike_actor (id, display_name, status) VALUES (?, ?, 'active')").bind(
      identity.userId,
      identity.name,
    ),
    DB.prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
       VALUES (?, ?, 'cli', ?, 'member', ?, 1, ?, '{}')`,
    ).bind(`audit-${identity.userId}`, identity.userId, action, identity.memberId, `mutation-${identity.userId}`),
  ];
}

function seedPre0004Receipt(actorId: string, idempotencyKey: string) {
  return DB.prepare(
    `INSERT INTO mutation_receipt
       (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
     VALUES (?, ?, ?, 'spike_task.update', 'digest', ?, 'spike_task', 'task-1', 2, '{}')`,
  ).bind(`receipt-${idempotencyKey}`, actorId, idempotencyKey, `mutation-${idempotencyKey}`);
}

const AUDIT_ROWS_SQL =
  "SELECT id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at FROM audit_event ORDER BY id";
const RECEIPT_ROWS_SQL =
  "SELECT id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json, created_at FROM mutation_receipt ORDER BY id";
const MEMBER_ROWS_SQL =
  "SELECT id, user_id, role, status, created_at, updated_at FROM member ORDER BY id";

async function readRows(sql: string): Promise<Record<string, unknown>[]> {
  return (await DB.prepare(sql).all<Record<string, unknown>>()).results;
}

describe("0004_domain_schema_v1 upgrade", () => {
  beforeEach(async () => {
    await dropEveryTable();
    await applyPreDomainMigrations();
  });

  it("keeps every audit, receipt and member row with its actor id", async () => {
    await DB.batch([
      ...seedPre0004Identity(OWNER, "owner", "identity.owner_bootstrapped"),
      ...seedPre0004Identity(STAFF, "staff", "invitation.accepted"),
      DB.prepare("INSERT INTO spike_task (id, title, version) VALUES ('task-1', 'Synthetic', 2)"),
      seedPre0004Receipt(OWNER.userId, "key-owner"),
      seedPre0004Receipt(STAFF.userId, "key-staff"),
      DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES ('file-1', ?)").bind(
        OWNER.userId,
      ),
    ]);
    const auditBefore = await readRows(AUDIT_ROWS_SQL);
    const receiptsBefore = await readRows(RECEIPT_ROWS_SQL);
    const membersBefore = await readRows(MEMBER_ROWS_SQL);
    expect(auditBefore).toHaveLength(2);
    expect(receiptsBefore).toHaveLength(2);

    await applyMigrationsNamed([...PRE_DOMAIN_MIGRATION_NAMES, DOMAIN_MIGRATION_NAME]);

    expect(await appliedMigrationNames()).toEqual([
      ...PRE_DOMAIN_MIGRATION_NAMES,
      DOMAIN_MIGRATION_NAME,
    ]);
    expect(await tableNames("spike_*")).toEqual([]);
    expect(await tableNames("__new_*")).toEqual([]);

    expect(await readRows(AUDIT_ROWS_SQL)).toEqual(auditBefore);
    expect(await readRows(RECEIPT_ROWS_SQL)).toEqual(receiptsBefore);
    expect(
      (await readRows(AUDIT_ROWS_SQL)).map((row) => [row.id, row.actor_id]),
    ).toEqual([
      [`audit-${OWNER.userId}`, OWNER.userId],
      [`audit-${STAFF.userId}`, STAFF.userId],
    ]);
    expect(
      (await readRows(RECEIPT_ROWS_SQL)).map((row) => [row.id, row.actor_id]),
    ).toEqual([
      ["receipt-key-owner", OWNER.userId],
      ["receipt-key-staff", STAFF.userId],
    ]);

    expect(await readRows(MEMBER_ROWS_SQL)).toEqual(membersBefore);
    expect(await readRows("SELECT id, version, last_mutation_id FROM member ORDER BY id")).toEqual([
      { id: OWNER.memberId, version: 1, last_mutation_id: null },
      { id: STAFF.memberId, version: 1, last_mutation_id: null },
    ]);
    expect(await readRows("SELECT id, last_mutation_id FROM file_object")).toEqual([
      { id: "file-1", last_mutation_id: null },
    ]);

    // Every actor reference now resolves to a user, and the new foreign keys hold.
    expect(
      await readRows(
        `SELECT actor_id FROM audit_event WHERE actor_id NOT IN (SELECT id FROM user)
         UNION ALL
         SELECT actor_id FROM mutation_receipt WHERE actor_id NOT IN (SELECT id FROM user)`,
      ),
    ).toEqual([]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
    expect(
      (await readRows("SELECT \"table\" FROM pragma_foreign_key_list('audit_event')")).map(
        (row) => row.table,
      ),
    ).toEqual(["user"]);
    expect(
      (await readRows("SELECT \"table\" FROM pragma_foreign_key_list('mutation_receipt')")).map(
        (row) => row.table,
      ),
    ).toEqual(["user"]);
    await expect(
      DB.prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
         VALUES ('audit-orphan', 'actor-not-a-user', 'web', 'team.rename', 'team', 'team-1', 1, 'mutation-orphan', '{}')`,
      ).run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });

  it("rolls 0004 back and keeps the 0003 schema when an audit actor is not a user", async () => {
    await DB.batch([
      ...seedPre0004Identity(OWNER, "owner", "identity.owner_bootstrapped"),
      DB.prepare(
        "INSERT INTO spike_actor (id, display_name, status) VALUES ('actor-orphan', 'Synthetic Orphan', 'active')",
      ),
      DB.prepare(
        `INSERT INTO audit_event
           (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
         VALUES ('audit-orphan', 'actor-orphan', 'cli', 'spike_task.update', 'spike_task', 'task-1', 2, 'mutation-orphan', '{}')`,
      ),
    ]);
    const auditBefore = await readRows(AUDIT_ROWS_SQL);

    // PRAGMA defer_foreign_keys stays on until COMMIT, so the orphan fails the
    // whole migration batch instead of being copied with a dangling actor.
    // Local workerd reports that COMMIT-time failure as an opaque internal
    // error (and logs it), not as the SQLite message, so only the rejection
    // and the rollback are asserted.
    await expect(
      applyMigrationsNamed([...PRE_DOMAIN_MIGRATION_NAMES, DOMAIN_MIGRATION_NAME]),
    ).rejects.toThrow();

    expect(await appliedMigrationNames()).toEqual(PRE_DOMAIN_MIGRATION_NAMES);
    expect(await tableNames("spike_*")).toEqual(["spike_actor", "spike_task"]);
    expect(await tableNames("team*")).toEqual([]);
    expect(await readRows(AUDIT_ROWS_SQL)).toEqual(auditBefore);
  });
});

const BATCH_01_MIGRATION_NAMES = [...PRE_DOMAIN_MIGRATION_NAMES, DOMAIN_MIGRATION_NAME];

/** Every table and index that 0000-0004 created, with its stored SQL. */
async function readSchemaObjects(): Promise<Record<string, unknown>[]> {
  return readRows(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type, name",
  );
}

/** Every row of every 0000-0004 table, keyed by table, in rowid order. */
async function readEveryRow(tables: readonly string[]): Promise<Record<string, Record<string, unknown>[]>> {
  const snapshot: Record<string, Record<string, unknown>[]> = {};
  for (const table of tables) {
    snapshot[table] = await readRows(`SELECT * FROM ${table} ORDER BY rowid`);
  }
  return snapshot;
}

/** The Batch 01 write shape: identity, team, project, an attached file and the ledger rows. */
function seedBatch01Rows() {
  return [
    ...[OWNER, STAFF].flatMap((identity) => [
      DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        identity.userId,
        identity.name,
        `${identity.userId}@dotteam.test`,
      ),
      DB.prepare(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES (?, ?, 'credential', ?, 'synthetic-hash')",
      ).bind(`account-${identity.userId}`, identity.userId, identity.userId),
    ]),
    DB.prepare("INSERT INTO member (id, user_id, role, status, version, last_mutation_id) VALUES (?, ?, 'owner', 'active', 1, NULL)").bind(
      OWNER.memberId,
      OWNER.userId,
    ),
    DB.prepare("INSERT INTO member (id, user_id, role, status, version, last_mutation_id) VALUES (?, ?, 'staff', 'active', 2, 'mutation-member')").bind(
      STAFF.memberId,
      STAFF.userId,
    ),
    DB.prepare(
      "INSERT INTO session (id, expires_at, token, user_id) VALUES ('session-owner', '2027-01-01T00:00:00Z', 'synthetic-token', ?)",
    ).bind(OWNER.userId),
    DB.prepare(
      "INSERT INTO team (id, name, name_normalized, version, last_mutation_id) VALUES ('team-1', 'Delivery', 'delivery', 2, 'mutation-team')",
    ),
    DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES ('team-1', ?)").bind(STAFF.userId),
    DB.prepare(
      `INSERT INTO project
         (id, name, name_normalized, brief, owner_user_id, created_by_user_id, lifecycle, start_date, target_date, version, last_mutation_id)
       VALUES ('project-1', 'Synthetic Launch', 'synthetic launch', 'Synthetic brief', ?, ?, 'active', '2026-12-01', '2027-01-31', 3, 'mutation-project')`,
    ).bind(OWNER.userId, OWNER.userId),
    DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES ('project-1', 'team-1')"),
    DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES ('revision-1', 'create', 'file-1', 'files/file-1/revision-1', 'brief.pdf', 1024, 'attached', ?)`,
    ).bind(STAFF.userId),
    DB.prepare("INSERT INTO file_object (id, created_by_user_id, last_mutation_id) VALUES ('file-1', ?, 'mutation-file')").bind(
      STAFF.userId,
    ),
    DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES ('revision-1', 'file-1', 1, 'files/file-1/revision-1', 'brief.pdf', 'application/pdf', 1024, ?, ?)`,
    ).bind("a".repeat(64), STAFF.userId),
    DB.prepare(
      `INSERT INTO invitation (id, token_hash, email, role, invited_by_user_id, expires_at, last_mutation_id)
       VALUES ('invitation-1', 'synthetic-token-hash', 'invitee@dotteam.test', 'staff', ?, '2027-01-07T00:00:00Z', 'mutation-invite')`,
    ).bind(OWNER.userId),
    DB.prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
       VALUES ('audit-project', ?, 'web', 'project.create', 'project', 'project-1', 1, 'mutation-project', '{}')`,
    ).bind(OWNER.userId),
    DB.prepare(
      `INSERT INTO mutation_receipt
         (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
       VALUES ('receipt-project', ?, 'key-project', 'project.create', 'digest', 'mutation-project', 'project', 'project-1', 1, '{}')`,
    ).bind(OWNER.userId),
    DB.prepare(
      `INSERT INTO outbox_event (id, mutation_id, event_type, resource_type, resource_id, resource_version, payload_json)
       VALUES ('outbox-project', 'mutation-project', 'project.created', 'project', 'project-1', 1, '{}')`,
    ),
  ];
}

describe("0005_domain_schema_v2 upgrade", () => {
  beforeEach(async () => {
    await dropEveryTable();
    await applyMigrationsNamed(BATCH_01_MIGRATION_NAMES);
  });

  it("adds the execution tables and leaves every Batch 01 row and schema object unchanged", async () => {
    await DB.batch(seedBatch01Rows());
    const batch01Tables = (await tableNames("*")).filter(
      (name) => name !== "d1_migrations" && !name.startsWith("_cf_") && !name.startsWith("sqlite_"),
    );
    expect(batch01Tables).not.toContain("task");
    const rowsBefore = await readEveryRow(batch01Tables);
    const schemaBefore = await readSchemaObjects();
    expect(rowsBefore.project).toHaveLength(1);
    expect(rowsBefore.file_revision).toHaveLength(1);
    expect(rowsBefore.audit_event).toHaveLength(1);

    await applyMigrationsNamed([...BATCH_01_MIGRATION_NAMES, EXECUTION_MIGRATION_NAME]);

    expect(await appliedMigrationNames()).toEqual([
      ...BATCH_01_MIGRATION_NAMES,
      EXECUTION_MIGRATION_NAME,
    ]);
    expect(await readEveryRow(batch01Tables)).toEqual(rowsBefore);
    const batch01Objects = (objects: Record<string, unknown>[]) =>
      objects.filter((object) => batch01Tables.includes(String(object.tbl_name)));
    expect(batch01Objects(await readSchemaObjects())).toEqual(batch01Objects(schemaBefore));
    expect(batch01Objects(schemaBefore).length).toBeGreaterThan(batch01Tables.length);
    for (const table of EXECUTION_TABLES_CHILD_FIRST) {
      expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
    }
    expect(await tableNames("__new_*")).toEqual([]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);

    // The new foreign keys resolve against the Batch 01 project, users and file revision.
    await DB.batch([
      DB.prepare(
        "INSERT INTO task (id, project_id, title, title_normalized, assignee_user_id, created_by_user_id) VALUES ('task-1', 'project-1', 'Draft launch copy', 'draft launch copy', ?, ?)",
      ).bind(STAFF.userId, OWNER.userId),
      DB.prepare(
        "INSERT INTO task_evidence (id, task_id, kind, file_revision_id, added_by_user_id) VALUES ('evidence-1', 'task-1', 'file_revision', 'revision-1', ?)",
      ).bind(STAFF.userId),
    ]);
    expect(await readRows("SELECT id, status, priority, version FROM task")).toEqual([
      { id: "task-1", status: "backlog", priority: 2, version: 1 },
    ]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

const BATCH_02_MIGRATION_NAMES = [...BATCH_01_MIGRATION_NAMES, EXECUTION_MIGRATION_NAME];

/** Tables 0006 changes: two leaf rebuilds and two parent ADD COLUMNs. */
const REBUILT_LEAVES = ["notification", "task_activity"];
const ALTERED_PARENTS = ["project", "project_update"];

/** The Batch 02 write shape over the Batch 01 rows: tasks, activity, blocker, comments, updates, inbox. */
function seedBatch02Rows() {
  return [
    DB.prepare(
      `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id, version, last_mutation_id)
       VALUES ('task-1', 'project-1', 'Draft launch copy', 'draft launch copy', 'in_progress', ?, ?, 3, 'mutation-task')`,
    ).bind(STAFF.userId, OWNER.userId),
    DB.prepare(
      "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES ('task-2', 'project-1', 'Review copy', 'review copy', ?)",
    ).bind(OWNER.userId),
    // Same-second activity rows: reads break the tie by `rowid`, so the copy must keep it
    // (`activity-gap` is deleted before the upgrade to leave a rowid gap).
    ...["activity-c", "activity-gap", "activity-a", "activity-b"].map((id, index) =>
      DB.prepare(
        `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, created_at)
         VALUES (?, 'task-1', 'project-1', ?, ?, ?, ?, '2026-12-21T03:00:00Z')`,
      ).bind(
        id,
        OWNER.userId,
        index === 0 ? "created" : "status_changed",
        index === 0 ? null : "ready",
        index === 0 ? null : "in_progress",
      ),
    ),
    DB.prepare(
      `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date)
       VALUES ('blocker-1', 'task-1', 'project-1', ?, ?, 'Waiting on access', 'Ask the owner', '2026-12-22')`,
    ).bind(STAFF.userId, OWNER.userId),
    DB.prepare(
      `INSERT INTO project_update (id, project_id, author_user_id, status, period_start, period_end, summary, posted_at)
       VALUES ('update-1', 'project-1', ?, 'posted', '2026-12-14', '2026-12-20', '  Launch Copy DRAFTED  ', '2026-12-20T09:00:00Z')`,
    ).bind(STAFF.userId),
    DB.prepare(
      `INSERT INTO project_update (id, project_id, author_user_id, period_start, period_end, summary)
       VALUES ('update-2', 'project-1', ?, '2026-12-21', '2026-12-27', 'Überblick Ready')`,
    ).bind(STAFF.userId),
    DB.prepare(
      `INSERT INTO project_update_revision (id, project_update_id, revision_number, period_start, period_end, summary)
       VALUES ('revision-u1', 'update-1', 1, '2026-12-14', '2026-12-20', '  Launch Copy DRAFTED  ')`,
    ),
    DB.prepare("INSERT INTO project_update_task (project_update_id, task_id) VALUES ('update-1', 'task-1')"),
    DB.prepare(
      "INSERT INTO comment (id, project_id, task_id, author_user_id, body) VALUES ('comment-1', 'project-1', 'task-1', ?, 'Ready for review')",
    ).bind(OWNER.userId),
    DB.prepare("INSERT INTO comment_mention (comment_id, user_id) VALUES ('comment-1', ?)").bind(STAFF.userId),
    DB.prepare("INSERT INTO daily_checkin (id, user_id, wib_date) VALUES ('checkin-1', ?, '2026-12-21')").bind(
      STAFF.userId,
    ),
    DB.prepare(
      "INSERT INTO daily_checkin_task (daily_checkin_id, task_id, to_status) VALUES ('checkin-1', 'task-1', 'in_progress')",
    ),
    DB.prepare(
      `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key, read_at)
       VALUES ('notification-b', ?, 'task_assigned', 1, 'project-1', 'task-1', ?, 2, 'task_assigned:task-1:2', '2026-12-21T04:00:00Z')`,
    ).bind(STAFF.userId, OWNER.userId),
    DB.prepare(
      `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key)
       VALUES ('notification-gap', ?, 'task_reopened', 0, 'project-1', 'task-1', ?, 3, 'task_reopened:task-1:3')`,
    ).bind(STAFF.userId, OWNER.userId),
    DB.prepare(
      `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, comment_id, actor_user_id, dedup_key)
       VALUES ('notification-a', ?, 'mentioned', 0, 'project-1', 'comment-1', ?, 'mentioned:task-1:comment-1')`,
    ).bind(STAFF.userId, OWNER.userId),
  ];
}

async function columnNames(table: string): Promise<string[]> {
  return (await readRows(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`)).map((row) =>
    String(row.name),
  );
}

/** Every row of `table` with `rowid`, restricted to `columns`, in `rowid` order. */
async function readRowsWithRowid(table: string, columns: readonly string[]): Promise<Record<string, unknown>[]> {
  return readRows(`SELECT rowid AS "rowid", ${columns.map((name) => `"${name}"`).join(", ")} FROM ${table} ORDER BY rowid`);
}

async function foreignKeys(table: string): Promise<string[]> {
  return (
    await readRows(`SELECT "from", "table", "to" FROM pragma_foreign_key_list('${table}') ORDER BY "from"`)
  ).map((row) => `${String(row.from)} -> ${String(row.table)}.${String(row.to)}`);
}

async function indexDefinitions(table: string): Promise<Record<string, unknown>[]> {
  return readRows(
    `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}' AND name NOT GLOB 'sqlite_*' ORDER BY name`,
  );
}

describe("0006_domain_schema_v3 upgrade", () => {
  beforeEach(async () => {
    await dropEveryTable();
    await applyMigrationsNamed(BATCH_02_MIGRATION_NAMES);
  });

  it("keeps every Batch 02 row, rowid, index and foreign key and only adds columns to project and project_update", async () => {
    await DB.batch([...seedBatch01Rows(), ...seedBatch02Rows()]);
    await DB.batch([
      DB.prepare("DELETE FROM task_activity WHERE id = 'activity-gap'"),
      DB.prepare("DELETE FROM notification WHERE id = 'notification-gap'"),
    ]);
    const batch02Tables = (await tableNames("*")).filter(
      (name) => name !== "d1_migrations" && !name.startsWith("_cf_") && !name.startsWith("sqlite_"),
    );
    expect(batch02Tables).not.toContain("handover");
    const before: Record<
      string,
      { columns: string[]; rows: Record<string, unknown>[]; foreignKeys: string[]; indexes: Record<string, unknown>[] }
    > = {};
    for (const table of batch02Tables) {
      const columns = await columnNames(table);
      before[table] = {
        columns,
        rows: await readRowsWithRowid(table, columns),
        foreignKeys: await foreignKeys(table),
        indexes: await indexDefinitions(table),
      };
    }
    const untouchedObjects = (objects: Record<string, unknown>[]) =>
      objects.filter(
        (object) =>
          batch02Tables.includes(String(object.tbl_name)) &&
          ![...REBUILT_LEAVES, ...ALTERED_PARENTS].includes(String(object.tbl_name)),
      );
    const untouchedSchemaBefore = untouchedObjects(await readSchemaObjects());
    expect(before.task_activity?.rows).toHaveLength(3);
    expect(before.notification?.rows).toHaveLength(2);

    await applyMigrationsNamed(BATCH_03_MIGRATION_NAMES);

    expect(await appliedMigrationNames()).toEqual(BATCH_03_MIGRATION_NAMES);
    expect(await tableNames("__new_*")).toEqual([]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);

    // Every Batch 02 row keeps its values and rowid; untouched tables keep their schema.
    for (const table of batch02Tables) {
      const snapshot = before[table];
      expect(snapshot).toBeDefined();
      if (!snapshot) continue;
      expect(await readRowsWithRowid(table, snapshot.columns)).toEqual(snapshot.rows);
      const expectedForeignKeys =
        table === "notification"
          ? [...snapshot.foreignKeys, "handover_id -> handover.id"].sort()
          : snapshot.foreignKeys;
      expect(await foreignKeys(table)).toEqual(expectedForeignKeys);
    }
    expect(untouchedObjects(await readSchemaObjects())).toEqual(untouchedSchemaBefore);
    expect(untouchedSchemaBefore.length).toBeGreaterThan(batch02Tables.length);

    // Parents: the same indexes and only appended columns, no rebuild.
    for (const table of ALTERED_PARENTS) {
      expect(await indexDefinitions(table)).toEqual(before[table]?.indexes);
    }
    expect(await columnNames("project")).toEqual([
      ...(before.project?.columns ?? []),
      "update_cadence_days",
      "on_hold_review_date",
    ]);
    expect(await columnNames("project_update")).toEqual([
      ...(before.project_update?.columns ?? []),
      "summary_normalized",
    ]);
    expect(await readRows("SELECT id, update_cadence_days, on_hold_review_date FROM project")).toEqual([
      { id: "project-1", update_cadence_days: 7, on_hold_review_date: null },
    ]);
    expect(
      await readRows(
        "SELECT id, summary_normalized, summary_normalized = lower(trim(summary)) AS backfilled FROM project_update ORDER BY id",
      ),
    ).toEqual([
      { id: "update-1", summary_normalized: "launch copy drafted", backfilled: 1 },
      // lazy: non-ASCII letters keep their case until the next edit writes normalizeName().
      { id: "update-2", summary_normalized: expect.stringMatching(/^.berblick ready$/), backfilled: 1 },
    ]);

    // Leaves: every 0005 index survives the rebuild; notification gains the list-order index.
    expect(await indexDefinitions("task_activity")).toEqual(before.task_activity?.indexes);
    const notificationIndexes = (await indexDefinitions("notification")).map((row) => row.name);
    expect(notificationIndexes).toEqual(
      [...(before.notification?.indexes ?? []).map((row) => row.name), "notification_recipient_user_id_created_at_id_idx"].sort(),
    );
    expect(await readRows("SELECT id, handover_id FROM notification ORDER BY id")).toEqual([
      { id: "notification-a", handover_id: null },
      { id: "notification-b", handover_id: null },
    ]);
    expect(
      (await readRows("SELECT id FROM task_activity WHERE task_id = 'task-1' ORDER BY created_at, rowid")).map(
        (row) => row.id,
      ),
    ).toEqual(["activity-c", "activity-a", "activity-b"]);

    for (const table of COORDINATION_TABLES_CHILD_FIRST.filter((name) => name !== "notification")) {
      expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
    }

    // The new constraints hold on the upgraded rows.
    await expect(
      DB.prepare("UPDATE project SET on_hold_review_date = '2026-02-30' WHERE id = 'project-1'").run(),
    ).rejects.toThrow(/CHECK constraint failed: project_on_hold_review_date_check/);
    await expect(
      DB.prepare("UPDATE project SET update_cadence_days = 0 WHERE id = 'project-1'").run(),
    ).rejects.toThrow(/CHECK constraint failed: project_update_cadence_days_check/);
    await expect(
      DB.prepare("UPDATE notification SET actor_user_id = NULL WHERE id = 'notification-a'").run(),
    ).rejects.toThrow(/CHECK constraint failed: notification_actor_check/);
    await DB.prepare(
      `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind) VALUES ('activity-dependency', 'task-2', 'project-1', ?, 'dependency_added')`,
    )
      .bind(OWNER.userId)
      .run();
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });
});

const BATCH_03_MIGRATION_NAMES = [...BATCH_02_MIGRATION_NAMES, COORDINATION_MIGRATION_NAME];

/** Lifecycle events with every 0006-valid `deliverables_accepted` shape 0007 keeps, plus a rowid gap. */
function seedBatch03LifecycleRows() {
  const event = (id: string, from: string, to: string, extra: { reason?: string; review?: string; accepted?: number }) =>
    DB.prepare(
      `INSERT INTO project_lifecycle_event
         (id, project_id, actor_user_id, from_lifecycle, to_lifecycle, reason, next_review_date, deliverables_accepted, created_at)
       VALUES (?, 'project-1', ?, ?, ?, ?, ?, ?, '2026-12-21T03:00:00Z')`,
    ).bind(id, OWNER.userId, from, to, extra.reason ?? null, extra.review ?? null, extra.accepted ?? 0);
  return [
    event("lifecycle-c", "draft", "active", {}),
    event("lifecycle-gap", "active", "on_hold", { reason: "Gap row", review: "2026-12-28" }),
    event("lifecycle-a", "active", "on_hold", { reason: "Waiting on the client", review: "2026-12-28" }),
    event("lifecycle-b", "on_hold", "completed", { accepted: 1 }),
  ];
}

describe("0007_domain_schema_v4 upgrade", () => {
  beforeEach(async () => {
    await dropEveryTable();
    await applyMigrationsNamed(BATCH_03_MIGRATION_NAMES);
  });

  it("keeps every Batch 03 row, rowid, index and foreign key and only rebuilds the lifecycle leaf and adds the archive columns", async () => {
    await DB.batch([...seedBatch01Rows(), ...seedBatch02Rows(), ...seedBatch03LifecycleRows()]);
    await DB.prepare("DELETE FROM project_lifecycle_event WHERE id = 'lifecycle-gap'").run();
    const batch03Tables = (await tableNames("*")).filter(
      (name) => name !== "d1_migrations" && !name.startsWith("_cf_") && !name.startsWith("sqlite_"),
    );
    expect(batch03Tables).not.toContain("client_journey");
    const before: Record<
      string,
      { columns: string[]; rows: Record<string, unknown>[]; foreignKeys: string[]; indexes: Record<string, unknown>[] }
    > = {};
    for (const table of batch03Tables) {
      const columns = await columnNames(table);
      before[table] = {
        columns,
        rows: await readRowsWithRowid(table, columns),
        foreignKeys: await foreignKeys(table),
        indexes: await indexDefinitions(table),
      };
    }
    const changedTables = ["project_lifecycle_event", "project"];
    const untouchedObjects = (objects: Record<string, unknown>[]) =>
      objects.filter(
        (object) => batch03Tables.includes(String(object.tbl_name)) && !changedTables.includes(String(object.tbl_name)),
      );
    const untouchedSchemaBefore = untouchedObjects(await readSchemaObjects());
    const projectSqlBefore = await readRows("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project'");
    expect(before.project_lifecycle_event?.rows.map((row) => row.rowid)).toEqual([1, 3, 4]);

    await applyMigrationsNamed([...BATCH_03_MIGRATION_NAMES, CLIENT_JOURNEY_MIGRATION_NAME]);

    expect(await appliedMigrationNames()).toEqual([...BATCH_03_MIGRATION_NAMES, CLIENT_JOURNEY_MIGRATION_NAME]);
    expect(await tableNames("__new_*")).toEqual([]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);

    // Every Batch 03 row keeps its values and rowid; untouched tables keep their schema.
    for (const table of batch03Tables) {
      const snapshot = before[table];
      expect(snapshot).toBeDefined();
      if (!snapshot) continue;
      expect(await readRowsWithRowid(table, snapshot.columns)).toEqual(snapshot.rows);
      const expectedForeignKeys =
        table === "project" ? [...snapshot.foreignKeys, "archived_by_user_id -> user.id"].sort() : snapshot.foreignKeys;
      expect(await foreignKeys(table)).toEqual(expectedForeignKeys);
      expect(await indexDefinitions(table)).toEqual(snapshot.indexes);
    }
    expect(untouchedObjects(await readSchemaObjects())).toEqual(untouchedSchemaBefore);
    expect(untouchedSchemaBefore.length).toBeGreaterThan(batch03Tables.length);

    // Parent: appended columns only; without them the stored table SQL is the 0006 text (no rebuild).
    expect(await columnNames("project")).toEqual([
      ...(before.project?.columns ?? []),
      "archived_at",
      "archived_by_user_id",
    ]);
    const [projectSqlAfter] = await readRows("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project'");
    const archiveColumnsSql =
      ', `archived_at` text CONSTRAINT "project_archived_at_check" CHECK("archived_at" IS strftime(\'%Y-%m-%dT%H:%M:%SZ\', "archived_at"))' +
      ', `archived_by_user_id` text REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action CONSTRAINT "project_archive_stamp_check" CHECK(("archived_at" IS NULL) = ("archived_by_user_id" IS NULL))';
    expect(String(projectSqlAfter?.sql)).toContain(archiveColumnsSql);
    expect(String(projectSqlAfter?.sql).replace(archiveColumnsSql, "")).toEqual(projectSqlBefore[0]?.sql);
    expect(await readRows("SELECT id, archived_at, archived_by_user_id FROM project")).toEqual([
      { id: "project-1", archived_at: null, archived_by_user_id: null },
    ]);

    // Leaf: same columns, rows, rowids and index; the tightened CHECK holds on new rows.
    expect(await columnNames("project_lifecycle_event")).toEqual(before.project_lifecycle_event?.columns);
    expect(
      (await readRows("SELECT id FROM project_lifecycle_event ORDER BY created_at, rowid")).map((row) => row.id),
    ).toEqual(["lifecycle-c", "lifecycle-a", "lifecycle-b"]);
    await expect(
      DB.prepare(
        `INSERT INTO project_lifecycle_event (id, project_id, actor_user_id, from_lifecycle, to_lifecycle)
         VALUES ('lifecycle-unaccepted', 'project-1', ?, 'active', 'completed')`,
      )
        .bind(OWNER.userId)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed: project_lifecycle_event_deliverables_accepted_check/);
    await expect(
      DB.prepare("UPDATE project SET archived_at = '2026-12-21T03:00:00Z' WHERE id = 'project-1'").run(),
    ).rejects.toThrow(/CHECK constraint failed: project_archive_stamp_check/);

    for (const table of CLIENT_JOURNEY_TABLES_CHILD_FIRST) {
      expect(await readRows(`SELECT COUNT(*) AS value FROM ${table}`)).toEqual([{ value: 0 }]);
    }

    // The new foreign keys resolve against the Batch 03 project, users and file revision.
    await DB.batch([
      DB.prepare(
        "INSERT INTO client_journey (id, project_id, draft_json, created_by_user_id) VALUES ('journey-1', 'project-1', '{}', ?)",
      ).bind(OWNER.userId),
      DB.prepare(
        `INSERT INTO client_publication
           (id, project_id, pub_version, payload_json, content_hash, source_versions_json, published_by_user_id, published_at)
         VALUES ('publication-1', 'project-1', 1, '{}', ?, '{}', ?, '2026-12-21T03:00:00Z')`,
      ).bind("c".repeat(64), OWNER.userId),
      DB.prepare(
        `INSERT INTO client_publication_asset (id, publication_id, project_id, public_id, kind, file_revision_id)
         VALUES ('asset-1', 'publication-1', 'project-1', 'Brief-pdf-0000001', 'pdf', 'revision-1')`,
      ),
      DB.prepare(
        "UPDATE project SET archived_at = '2026-12-21T03:00:00Z', archived_by_user_id = ? WHERE id = 'project-1'",
      ).bind(OWNER.userId),
    ]);
    expect(await readRows("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("rolls 0007 back and keeps the 0006 schema when a stored completed event has deliverables_accepted = 0", async () => {
    await DB.batch(seedBatch01Rows());
    // 0006 allowed this shape; 0007 makes acceptance part of every `completed` event.
    await DB.prepare(
      `INSERT INTO project_lifecycle_event (id, project_id, actor_user_id, from_lifecycle, to_lifecycle, deliverables_accepted)
       VALUES ('lifecycle-unaccepted', 'project-1', ?, 'active', 'completed', 0)`,
    )
      .bind(OWNER.userId)
      .run();
    const lifecycleSqlBefore = await readRows(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project_lifecycle_event'",
    );
    const projectColumnsBefore = await columnNames("project");

    await expect(applyD1Migrations(DB, env.TEST_D1_MIGRATIONS)).rejects.toThrow(
      /CHECK constraint failed: project_lifecycle_event_deliverables_accepted_check/,
    );

    expect(await appliedMigrationNames()).toEqual(BATCH_03_MIGRATION_NAMES);
    expect(await tableNames("client_*")).toEqual([]);
    expect(await tableNames("share_link")).toEqual([]);
    expect(await tableNames("__new_*")).toEqual([]);
    expect(await columnNames("project")).toEqual(projectColumnsBefore);
    expect(
      await readRows("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project_lifecycle_event'"),
    ).toEqual(lifecycleSqlBefore);
    expect(await readRows("SELECT id, deliverables_accepted FROM project_lifecycle_event")).toEqual([
      { id: "lifecycle-unaccepted", deliverables_accepted: 0 },
    ]);
  });
});
