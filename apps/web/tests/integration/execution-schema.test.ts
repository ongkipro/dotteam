import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { EXECUTION_TABLES_CHILD_FIRST, resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-054 domain schema v2 (0005_domain_schema_v2.sql): the daily-execution
// tables reject every invalid row through a named CHECK, UNIQUE or FOREIGN KEY
// constraint, independent of the service and guard layers above them.
// TASK-076 (0006) rebuilt the `notification` and `task_activity` leaves and
// added `project_update.summary_normalized`; the coordination tables are
// covered by coordination-schema.test.ts.

type Row = Record<string, string | number | null>;

const OWNER = "user-owner";
const DIRECTOR = "user-director";
const STAFF = "user-staff";
const OTHER_STAFF = "user-other-staff";
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const GUARDED_ROOT_TABLES = [
  "task",
  "task_checklist_item",
  "task_evidence",
  "blocker",
  "comment",
  "project_update",
  "daily_checkin",
] as const;

/** A valid row per table; a test overrides only the columns it probes. */
const VALID_ROWS: Record<(typeof EXECUTION_TABLES_CHILD_FIRST)[number], Row> = {
  task: {
    id: "task-1",
    project_id: "project-1",
    title: "Draft launch copy",
    title_normalized: "draft launch copy",
    created_by_user_id: OWNER,
  },
  task_checklist_item: { id: "item-1", task_id: "task-1", label: "Copy approved", position: 0 },
  task_evidence: {
    id: "evidence-1",
    task_id: "task-1",
    kind: "external_url",
    url: "https://example.test/pull/1",
    added_by_user_id: STAFF,
  },
  task_activity: {
    id: "activity-1",
    task_id: "task-1",
    project_id: "project-1",
    actor_user_id: OWNER,
    kind: "created",
  },
  blocker: {
    id: "blocker-1",
    task_id: "task-1",
    project_id: "project-1",
    raised_by_user_id: STAFF,
    owner_user_id: STAFF,
    impact: "Waiting on staging access",
    next_action: "Ask the owner for access",
    follow_up_date: "2026-12-22",
  },
  project_update: {
    id: "update-1",
    project_id: "project-1",
    author_user_id: STAFF,
    period_start: "2026-12-14",
    period_end: "2026-12-20",
    summary: "Launch copy drafted",
  },
  project_update_revision: {
    id: "revision-1",
    project_update_id: "update-1",
    revision_number: 1,
    period_start: "2026-12-14",
    period_end: "2026-12-20",
    summary: "Launch copy drafted",
  },
  project_update_task: { project_update_id: "update-1", task_id: "task-1" },
  comment: {
    id: "comment-1",
    project_id: "project-1",
    task_id: "task-1",
    author_user_id: STAFF,
    body: "Copy is ready for review",
  },
  comment_mention: { comment_id: "comment-1", user_id: DIRECTOR },
  daily_checkin: { id: "checkin-1", user_id: STAFF, wib_date: "2026-12-21" },
  daily_checkin_task: { daily_checkin_id: "checkin-1", task_id: "task-1", to_status: "in_progress" },
  notification: {
    id: "notification-1",
    recipient_user_id: STAFF,
    kind: "task_assigned",
    action_required: 1,
    project_id: "project-1",
    task_id: "task-1",
    actor_user_id: OWNER,
    source_version: 1,
    dedup_key: "task_assigned:task-1:1",
  },
};

type ExecutionTable = keyof typeof VALID_ROWS;

function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

function insertRow(table: ExecutionTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{ value: number }>();
  return row?.value ?? 0;
}

async function readRow(sql: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare(sql).first<Record<string, unknown>>();
}

async function listIndexes(table: string): Promise<{ name: string; unique: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT name, \"unique\" FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name",
  )
    .bind(table)
    .all<{ name: string; unique: number }>();
  return results;
}

async function listForeignKeys(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?) ORDER BY \"from\", \"table\"",
  )
    .bind(table)
    .all<{ from: string; table: string; to: string }>();
  return results.map((row) => `${row.from} -> ${row.table}.${row.to}`);
}

async function listColumns(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
    .bind(table)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function seedWorkspace(): Promise<void> {
  await env.DB.batch([
    ...[OWNER, DIRECTOR, STAFF, OTHER_STAFF].map((userId) =>
      env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        userId,
        `Synthetic ${userId}`,
        `${userId}@dotteam.test`,
      ),
    ),
    env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES ('project-1', 'Synthetic Launch', 'synthetic launch', ?, ?)",
    ).bind(OWNER, OWNER),
    env.DB.prepare(
      `INSERT INTO upload_reservation
         (id, kind, file_object_id, object_key, original_filename, declared_byte_size, status, reserved_by_user_id)
       VALUES ('file-revision-1', 'create', 'file-1', 'files/file-1/file-revision-1', 'copy.pdf', 1024, 'attached', ?)`,
    ).bind(STAFF),
    env.DB.prepare("INSERT INTO file_object (id, created_by_user_id) VALUES ('file-1', ?)").bind(STAFF),
    env.DB.prepare(
      `INSERT INTO file_revision
         (id, file_object_id, revision_number, object_key, original_filename, content_type, byte_size, sha256, created_by_user_id)
       VALUES ('file-revision-1', 'file-1', 1, 'files/file-1/file-revision-1', 'copy.pdf', 'application/pdf', 1024, ?, ?)`,
    ).bind("b".repeat(64), STAFF),
  ]);
}

async function seedTaskAndUpdate(): Promise<void> {
  await env.DB.batch([
    insertStatement("task", VALID_ROWS.task),
    insertStatement("project_update", VALID_ROWS.project_update),
  ]);
}

beforeEach(async () => {
  await resetExecutionTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table}`),
    ),
  );
  await resetDomainTables();
  await seedWorkspace();
});

describe("0005 execution tables, keys and indexes", () => {
  it("declares the TASK-054 indexes", async () => {
    const indexes: Record<string, { name: string; unique: number }[]> = {};
    for (const table of EXECUTION_TABLES_CHILD_FIRST) {
      indexes[table] = await listIndexes(table);
    }
    expect(indexes).toEqual({
      // 0006 rebuilt the leaf, kept both 0005 indexes and added the list-order index.
      notification: [
        { name: "notification_recipient_user_id_created_at_id_idx", unique: 0 },
        { name: "notification_recipient_user_id_dedup_key_uq", unique: 1 },
        { name: "notification_recipient_user_id_read_at_created_at_idx", unique: 0 },
      ],
      comment_mention: [{ name: "comment_mention_user_id_idx", unique: 0 }],
      comment: [
        { name: "comment_last_mutation_id_idx", unique: 0 },
        { name: "comment_project_update_id_created_at_idx", unique: 0 },
        { name: "comment_reply_to_comment_id_idx", unique: 0 },
        { name: "comment_task_id_created_at_idx", unique: 0 },
      ],
      project_update_task: [{ name: "project_update_task_task_id_idx", unique: 0 }],
      project_update_revision: [{ name: "project_update_revision_update_number_uq", unique: 1 }],
      project_update: [
        { name: "project_update_author_user_id_status_idx", unique: 0 },
        { name: "project_update_last_mutation_id_idx", unique: 0 },
        { name: "project_update_project_id_status_posted_at_idx", unique: 0 },
      ],
      daily_checkin_task: [{ name: "daily_checkin_task_task_id_idx", unique: 0 }],
      daily_checkin: [
        { name: "daily_checkin_last_mutation_id_idx", unique: 0 },
        { name: "daily_checkin_user_id_wib_date_uq", unique: 1 },
      ],
      task_activity: [
        { name: "task_activity_actor_user_id_created_at_idx", unique: 0 },
        { name: "task_activity_project_id_created_at_idx", unique: 0 },
        { name: "task_activity_task_id_created_at_idx", unique: 0 },
      ],
      blocker: [
        { name: "blocker_last_mutation_id_idx", unique: 0 },
        { name: "blocker_owner_user_id_status_idx", unique: 0 },
        { name: "blocker_project_id_status_idx", unique: 0 },
        { name: "blocker_task_id_status_idx", unique: 0 },
      ],
      task_evidence: [
        { name: "task_evidence_file_revision_id_idx", unique: 0 },
        { name: "task_evidence_last_mutation_id_idx", unique: 0 },
        { name: "task_evidence_task_id_idx", unique: 0 },
      ],
      task_checklist_item: [
        { name: "task_checklist_item_last_mutation_id_idx", unique: 0 },
        { name: "task_checklist_item_task_id_position_idx", unique: 0 },
      ],
      task: [
        { name: "task_assignee_user_id_status_idx", unique: 0 },
        { name: "task_due_date_idx", unique: 0 },
        { name: "task_last_mutation_id_idx", unique: 0 },
        { name: "task_project_id_status_idx", unique: 0 },
        { name: "task_reviewer_user_id_status_idx", unique: 0 },
        { name: "task_updated_at_idx", unique: 0 },
      ],
    });
  });

  it("declares a foreign key on every reference column", async () => {
    const foreignKeys: Record<string, string[]> = {};
    for (const table of EXECUTION_TABLES_CHILD_FIRST) {
      foreignKeys[table] = await listForeignKeys(table);
    }
    expect(foreignKeys).toEqual({
      notification: [
        "actor_user_id -> user.id",
        "blocker_id -> blocker.id",
        "comment_id -> comment.id",
        "conversation_id -> message.conversation_id",
        "handover_id -> handover.id",
        "intake_item_id -> intake_item.id",
        "intake_item_id -> scope_change.intake_item_id",
        "message_id -> message.id",
        "project_id -> project.id",
        "project_update_id -> project_update.id",
        "recipient_user_id -> user.id",
        "scope_change_id -> scope_change.id",
        "task_id -> task.id",
        "workflow_run_id -> workflow_run.id",
        "workflow_run_id -> workflow_run_step.run_id",
        "workflow_run_step_id -> workflow_run_step.id",
      ],
      comment_mention: ["comment_id -> comment.id", "user_id -> user.id"],
      comment: [
        "author_user_id -> user.id",
        "project_id -> project.id",
        "project_update_id -> project_update.id",
        "reply_to_comment_id -> comment.id",
        "task_id -> task.id",
      ],
      project_update_task: ["project_update_id -> project_update.id", "task_id -> task.id"],
      project_update_revision: ["project_update_id -> project_update.id"],
      project_update: ["author_user_id -> user.id", "project_id -> project.id"],
      daily_checkin_task: ["daily_checkin_id -> daily_checkin.id", "task_id -> task.id"],
      daily_checkin: ["user_id -> user.id"],
      task_activity: ["actor_user_id -> user.id", "project_id -> project.id", "task_id -> task.id"],
      blocker: [
        "owner_user_id -> user.id",
        "project_id -> project.id",
        "raised_by_user_id -> user.id",
        "resolved_by_user_id -> user.id",
        "task_id -> task.id",
      ],
      task_evidence: [
        "added_by_user_id -> user.id",
        "file_revision_id -> file_revision.id",
        "task_id -> task.id",
        "withdrawn_by_user_id -> user.id",
      ],
      task_checklist_item: ["completed_by_user_id -> user.id", "task_id -> task.id"],
      task: [
        "assignee_user_id -> user.id",
        "created_by_user_id -> user.id",
        "project_id -> project.id",
        "reviewer_user_id -> user.id",
      ],
    });
  });

  it("has no org_id column and no virtual table", async () => {
    for (const table of EXECUTION_TABLES_CHILD_FIRST) {
      expect(await listColumns(table)).not.toContain("org_id");
    }
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'",
    ).all();
    expect(results).toEqual([]);
  });

  it("gives every guarded root version 1, an empty last_mutation_id and UTC timestamps", async () => {
    await seedTaskAndUpdate();
    await insertRow("task_checklist_item");
    await insertRow("task_evidence");
    await insertRow("blocker");
    await insertRow("comment");
    await insertRow("daily_checkin");

    for (const table of GUARDED_ROOT_TABLES) {
      expect(await listColumns(table)).toEqual(
        expect.arrayContaining(["version", "last_mutation_id", "created_at", "updated_at"]),
      );
      const row = await readRow(`SELECT version, last_mutation_id, created_at, updated_at FROM ${table}`);
      expect(row).toMatchObject({ version: 1, last_mutation_id: null });
      expect(row?.created_at).toMatch(UTC_ISO_SECOND);
      expect(row?.updated_at).toMatch(UTC_ISO_SECOND);
      await expect(
        env.DB.prepare(`UPDATE ${table} SET version = 0`).run(),
      ).rejects.toThrow(new RegExp(`CHECK constraint failed: ${table}_version_check`));
    }
  });

  it("applies the task, blocker, update, evidence and notification defaults", async () => {
    await seedTaskAndUpdate();
    await insertRow("blocker");
    await insertRow("task_evidence");
    await insertRow("notification");

    const taskRow = await readRow(
      "SELECT description, status, priority, assignee_user_id, reviewer_user_id, start_date, due_date, status_changed_at FROM task",
    );
    expect(taskRow).toMatchObject({
      description: "",
      status: "backlog",
      priority: 2,
      assignee_user_id: null,
      reviewer_user_id: null,
      start_date: null,
      due_date: null,
    });
    expect(taskRow?.status_changed_at).toMatch(UTC_ISO_SECOND);
    expect(
      await readRow("SELECT required, critical, status, resolution_reason, resolved_at FROM blocker"),
    ).toEqual({ required: 0, critical: 0, status: "open", resolution_reason: null, resolved_at: null });
    expect(
      await readRow("SELECT status, active_work, next_steps, posted_at, amended_at, summary_normalized FROM project_update"),
    ).toEqual({ status: "draft", active_work: "", next_steps: "", posted_at: null, amended_at: null, summary_normalized: "" });
    expect(await readRow("SELECT label, withdrawn_at FROM task_evidence")).toEqual({
      label: "",
      withdrawn_at: null,
    });
    expect(await readRow("SELECT read_at FROM notification")).toEqual({ read_at: null });
  });
});

describe("TASK-054 named rejections", () => {
  beforeEach(async () => {
    await seedTaskAndUpdate();
  });

  it("rejects a reviewer equal to the assignee", async () => {
    await expect(
      insertRow("task", { id: "task-same", assignee_user_id: STAFF, reviewer_user_id: STAFF }),
    ).rejects.toThrow(/CHECK constraint failed: task_reviewer_not_assignee_check/);
    await expect(
      env.DB.prepare("UPDATE task SET assignee_user_id = ?, reviewer_user_id = ? WHERE id = 'task-1'")
        .bind(DIRECTOR, DIRECTOR)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed: task_reviewer_not_assignee_check/);

    await insertRow("task", { id: "task-reviewed", assignee_user_id: STAFF, reviewer_user_id: DIRECTOR });
    await insertRow("task", { id: "task-reviewer-only", reviewer_user_id: STAFF });
    expect(await countRows("task")).toBe(3);
  });

  it("rejects a critical blocker that is not required", async () => {
    await expect(insertRow("blocker", { critical: 1, required: 0 })).rejects.toThrow(
      /CHECK constraint failed: blocker_critical_required_check/,
    );
    await insertRow("blocker", { critical: 1, required: 1 });
    await insertRow("blocker", { id: "blocker-2", critical: 0, required: 1 });
    expect(await countRows("blocker")).toBe(2);
  });

  it.each<[string, Row]>([
    ["resolved without a reason", { status: "resolved", resolved_by_user_id: STAFF, resolved_at: "2026-12-21T03:00:00Z" }],
    ["resolved with an empty reason", { status: "resolved", resolution_reason: "", resolved_by_user_id: STAFF, resolved_at: "2026-12-21T03:00:00Z" }],
    ["resolved without an actor", { status: "resolved", resolution_reason: "Access granted", resolved_at: "2026-12-21T03:00:00Z" }],
    ["resolved without a time", { status: "resolved", resolution_reason: "Access granted", resolved_by_user_id: STAFF }],
    ["a reason on an open blocker", { status: "open", resolution_reason: "Access granted" }],
    ["a resolution actor and time on a mitigating blocker", { status: "mitigating", resolved_by_user_id: STAFF, resolved_at: "2026-12-21T03:00:00Z" }],
  ])("rejects a blocker %s", async (_label, columns) => {
    await expect(insertRow("blocker", columns)).rejects.toThrow(
      /CHECK constraint failed: blocker_resolution(_reason)?_check/,
    );
    expect(await countRows("blocker")).toBe(0);
  });

  it("accepts a resolved blocker with reason, actor and time", async () => {
    await insertRow("blocker", {
      status: "resolved",
      resolution_reason: "Access granted",
      resolved_by_user_id: STAFF,
      resolved_at: "2026-12-21T03:00:00Z",
    });
    expect(await countRows("blocker")).toBe(1);
  });

  it("rejects a comment with two parents or none", async () => {
    await expect(insertRow("comment", { project_update_id: "update-1" })).rejects.toThrow(
      /CHECK constraint failed: comment_parent_check/,
    );
    await expect(insertRow("comment", { task_id: null })).rejects.toThrow(
      /CHECK constraint failed: comment_parent_check/,
    );
    await insertRow("comment");
    await insertRow("comment", { id: "comment-update", task_id: null, project_update_id: "update-1" });
    await insertRow("comment", { id: "comment-reply", reply_to_comment_id: "comment-1" });
    expect(await countRows("comment")).toBe(3);
  });

  it.each<[ExecutionTable, string, Row]>([
    ["task", "task_due_date_check", { id: "task-bad", due_date: "2026-02-30" }],
    ["task", "task_start_date_check", { id: "task-bad", start_date: "2026-02-30" }],
    ["blocker", "blocker_follow_up_date_check", { follow_up_date: "2026-02-30" }],
    ["daily_checkin", "daily_checkin_wib_date_check", { wib_date: "2026-02-30" }],
    ["project_update", "project_update_period_start_check", { id: "update-bad", period_start: "2026-02-30" }],
    ["project_update", "project_update_period_end_check", { id: "update-bad", period_end: "2026-02-30" }],
  ])("rejects the overflowing calendar date 2026-02-30 in %s (%s)", async (table, constraint, columns) => {
    const before = await countRows(table);
    await expect(insertRow(table, columns)).rejects.toThrow(
      new RegExp(`CHECK constraint failed: ${constraint}`),
    );
    expect(await countRows(table)).toBe(before);
  });

  it("rejects a second check-in for one user and WIB date", async () => {
    await insertRow("daily_checkin");
    await expect(insertRow("daily_checkin", { id: "checkin-2" })).rejects.toThrow(
      /UNIQUE constraint failed: daily_checkin\.user_id, daily_checkin\.wib_date/,
    );
    await insertRow("daily_checkin", { id: "checkin-next-day", wib_date: "2026-12-22" });
    await insertRow("daily_checkin", { id: "checkin-other-user", user_id: OTHER_STAFF });
    expect(await countRows("daily_checkin")).toBe(3);
  });

  it("rejects a duplicate dedup key for one recipient", async () => {
    await insertRow("notification");
    await expect(insertRow("notification", { id: "notification-2" })).rejects.toThrow(
      /UNIQUE constraint failed: notification\.recipient_user_id, notification\.dedup_key/,
    );
    await insertRow("notification", { id: "notification-other", recipient_user_id: DIRECTOR });
    expect(await countRows("notification")).toBe(2);
  });

  it.each<[string, Row]>([
    ["a file_revision kind with only a URL", { kind: "file_revision", url: "https://example.test/x", file_revision_id: null }],
    ["a file_revision kind with a URL as well", { kind: "file_revision", url: "https://example.test/x", file_revision_id: "file-revision-1" }],
    ["a file_revision kind without a revision", { kind: "file_revision", url: null, file_revision_id: null }],
    ["an external_url kind with only a revision", { kind: "external_url", url: null, file_revision_id: "file-revision-1" }],
    ["an external_url kind with a revision as well", { kind: "external_url", file_revision_id: "file-revision-1" }],
    ["an external_url kind without a URL", { kind: "external_url", url: null }],
  ])("rejects an evidence kind/field mismatch: %s", async (_label, columns) => {
    await expect(insertRow("task_evidence", columns)).rejects.toThrow(
      /CHECK constraint failed: task_evidence_kind_fields_check/,
    );
    expect(await countRows("task_evidence")).toBe(0);
  });

  it("accepts file and URL evidence with matching fields", async () => {
    await insertRow("task_evidence");
    await insertRow("task_evidence", {
      id: "evidence-file",
      kind: "file_revision",
      url: null,
      file_revision_id: "file-revision-1",
    });
    expect(await countRows("task_evidence")).toBe(2);
  });

  it("rejects a task in a project that does not exist (deliberate FOREIGN KEY rejection)", async () => {
    await expect(insertRow("task", { id: "task-orphan", project_id: "project-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertRow("task_evidence", { kind: "file_revision", url: null, file_revision_id: "file-revision-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(await countRows("task")).toBe(1);
    expect(await countRows("task_evidence")).toBe(0);
  });
});

describe("TASK-054 column checks", () => {
  beforeEach(async () => {
    await seedTaskAndUpdate();
    await insertRow("comment");
    await insertRow("daily_checkin");
  });

  it.each<[ExecutionTable, string, Row]>([
    ["task", "task_title_check", { id: "task-bad", title: "" }],
    ["task", "task_title_check", { id: "task-bad", title: "x".repeat(201) }],
    ["task", "task_description_check", { id: "task-bad", description: "x".repeat(10_001) }],
    ["task", "task_status_check", { id: "task-bad", status: "blocked" }],
    ["task", "task_priority_check", { id: "task-bad", priority: 4 }],
    ["task", "task_priority_check", { id: "task-bad", priority: -1 }],
    ["task", "task_date_order_check", { id: "task-bad", start_date: "2026-12-22", due_date: "2026-12-21" }],
    ["task", "task_status_changed_at_check", { id: "task-bad", status_changed_at: "2026-12-21 10:00:00" }],
    ["task_checklist_item", "task_checklist_item_label_check", { label: "" }],
    ["task_checklist_item", "task_checklist_item_label_check", { label: "x".repeat(201) }],
    ["task_checklist_item", "task_checklist_item_required_check", { required: 2 }],
    ["task_checklist_item", "task_checklist_item_position_check", { position: -1 }],
    ["task_checklist_item", "task_checklist_item_completion_check", { completed_at: "2026-12-21T03:00:00Z" }],
    ["task_checklist_item", "task_checklist_item_completion_check", { completed_by_user_id: STAFF }],
    ["task_evidence", "task_evidence_kind_check", { kind: "screenshot" }],
    ["task_evidence", "task_evidence_url_check", { url: "x".repeat(2049) }],
    ["task_evidence", "task_evidence_label_check", { label: "x".repeat(201) }],
    ["task_evidence", "task_evidence_withdrawal_check", { withdrawn_at: "2026-12-21T03:00:00Z" }],
    ["task_evidence", "task_evidence_withdrawal_check", { withdrawn_by_user_id: STAFF }],
    ["task_activity", "task_activity_kind_check", { kind: "commented" }],
    ["task_activity", "task_activity_from_status_check", { from_status: "blocked" }],
    ["task_activity", "task_activity_to_status_check", { to_status: "blocked" }],
    ["task_activity", "task_activity_reason_check", { reason: "x".repeat(1001) }],
    ["blocker", "blocker_impact_check", { impact: "" }],
    ["blocker", "blocker_impact_check", { impact: "x".repeat(1001) }],
    ["blocker", "blocker_next_action_check", { next_action: "x".repeat(501) }],
    ["blocker", "blocker_status_check", { status: "closed" }],
    ["blocker", "blocker_required_check", { required: 2 }],
    ["project_update", "project_update_status_check", { id: "update-bad", status: "archived" }],
    ["project_update", "project_update_period_order_check", { id: "update-bad", period_start: "2026-12-21", period_end: "2026-12-20" }],
    ["project_update", "project_update_summary_check", { id: "update-bad", summary: "" }],
    ["project_update", "project_update_summary_check", { id: "update-bad", summary: "x".repeat(4001) }],
    ["project_update", "project_update_active_work_check", { id: "update-bad", active_work: "x".repeat(4001) }],
    ["project_update", "project_update_next_steps_check", { id: "update-bad", next_steps: "x".repeat(4001) }],
    ["project_update", "project_update_posted_check", { id: "update-bad", status: "posted" }],
    ["project_update", "project_update_posted_check", { id: "update-bad", posted_at: "2026-12-21T03:00:00Z" }],
    ["project_update", "project_update_amended_check", { id: "update-bad", amended_at: "2026-12-21T03:00:00Z" }],
    ["project_update_revision", "project_update_revision_revision_number_check", { revision_number: 0 }],
    ["comment", "comment_body_check", { id: "comment-bad", body: "" }],
    ["comment", "comment_body_check", { id: "comment-bad", body: "x".repeat(5001) }],
    ["comment", "comment_reply_not_self_check", { id: "comment-self", reply_to_comment_id: "comment-self" }],
    ["daily_checkin", "daily_checkin_note_check", { id: "checkin-bad", wib_date: "2026-12-22", note: "x".repeat(1001) }],
    ["daily_checkin_task", "daily_checkin_task_to_status_check", { to_status: "blocked" }],
    ["notification", "notification_kind_check", { kind: "digest" }],
    ["notification", "notification_action_required_check", { action_required: 0 }],
    ["notification", "notification_action_required_check", { kind: "mentioned", action_required: 1 }],
    ["notification", "notification_not_actor_check", { actor_user_id: STAFF }],
    ["notification", "notification_source_version_check", { source_version: 0 }],
    ["notification", "notification_dedup_key_check", { dedup_key: "" }],
    ["notification", "notification_read_at_check", { read_at: "2026-12-21T03:00:00.000Z" }],
  ])("rejects a %s row through %s", async (table, constraint, columns) => {
    const before = await countRows(table);
    await expect(insertRow(table, columns)).rejects.toThrow(
      new RegExp(`CHECK constraint failed: ${constraint}`),
    );
    expect(await countRows(table)).toBe(before);
  });

  it("accepts the boundary lengths, a posted and amended update and an informational notification", async () => {
    await insertRow("task", {
      id: "task-long",
      title: "x".repeat(200),
      description: "x".repeat(10_000),
      priority: 0,
      start_date: "2026-12-21",
      due_date: "2026-12-21",
    });
    await insertRow("blocker", { impact: "x".repeat(1000), next_action: "x".repeat(500) });
    await insertRow("project_update", {
      id: "update-posted",
      status: "posted",
      posted_at: "2026-12-21T03:00:00Z",
      amended_at: "2026-12-21T04:00:00Z",
      summary: "x".repeat(4000),
    });
    await insertRow("task_evidence", { url: "x".repeat(2048), label: "x".repeat(200) });
    await insertRow("notification", {
      kind: "mentioned",
      action_required: 0,
      comment_id: "comment-1",
      source_version: null,
      dedup_key: "mentioned:comment-1:comment-1",
    });
    expect(await countRows("task")).toBe(2);
    expect(await countRows("notification")).toBe(1);
  });

  it.each<[ExecutionTable, Row]>([
    ["comment_mention", {}],
    ["project_update_task", {}],
    ["project_update_revision", { id: "revision-2" }],
    ["daily_checkin_task", { to_status: "done" }],
  ])("rejects a duplicate %s key", async (table, columns) => {
    await insertRow(table);
    await expect(insertRow(table, columns)).rejects.toThrow(/UNIQUE constraint failed/);
    expect(await countRows(table)).toBe(1);
  });

  it("accepts the 0006 dependency activity kinds", async () => {
    for (const kind of ["dependency_added", "dependency_removed", "dependency_override", "dependency_invalidated"]) {
      await insertRow("task_activity", { id: `activity-${kind}`, kind });
    }
    expect(await countRows("task_activity")).toBe(4);
  });

  it("keeps task_activity insert-only rows with nullable status fields", async () => {
    await insertRow("task_activity");
    await insertRow("task_activity", {
      id: "activity-2",
      kind: "status_changed",
      from_status: "in_review",
      to_status: "in_progress",
      reason: "Needs the legal disclaimer",
    });
    expect(
      await env.DB.prepare("SELECT kind, from_status, to_status FROM task_activity ORDER BY id").all(),
    ).toMatchObject({
      results: [
        { kind: "created", from_status: null, to_status: null },
        { kind: "status_changed", from_status: "in_review", to_status: "in_progress" },
      ],
    });
  });
});
