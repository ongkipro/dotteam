import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { EXECUTION_TABLES_CHILD_FIRST } from "../helpers/db-execution-reset";

// TASK-033: upgrade a database that already holds Batch 00a rows from
// 0000-0003 to 0004 on the test-only `TEST_MIGRATION_DB` binding, so the
// migration is proven on real rows rather than only on an empty schema.
// TASK-054: the same for 0004 -> 0005 over Batch 01 rows.

const DB = env.TEST_MIGRATION_DB;

const PRE_DOMAIN_MIGRATION_NAMES = [
  "0000_spike_schema.sql",
  "0001_auth_identity.sql",
  "0002_invitation_lifecycle.sql",
  "0003_files_lifecycle.sql",
];
const DOMAIN_MIGRATION_NAME = "0004_domain_schema_v1.sql";
const EXECUTION_MIGRATION_NAME = "0005_domain_schema_v2.sql";

const OWNER = { userId: "user-owner", memberId: "member-owner", name: "Synthetic Owner" };
const STAFF = { userId: "user-staff", memberId: "member-staff", name: "Synthetic Staff" };

// Children before parents; covers the tables of every schema generation.
const ALL_TABLES_CHILD_FIRST = [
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

    await applyD1Migrations(DB, env.TEST_D1_MIGRATIONS);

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
