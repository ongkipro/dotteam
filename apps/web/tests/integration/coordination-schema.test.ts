import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { COORDINATION_TABLES_CHILD_FIRST, resetCoordinationTables } from "../helpers/db-coordination-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-076 domain schema v3 (0006_domain_schema_v3.sql): the coordination
// tables, the rebuilt `notification` leaf and the new `project` columns reject
// every invalid row through a named CHECK, UNIQUE or FOREIGN KEY constraint,
// independent of the service and guard layers above them (`B03-L1-03`).

type Row = Record<string, string | number | null>;

const OWNER = "user-owner";
const DIRECTOR = "user-director";
const STAFF = "user-staff";
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** 0006 tables (the rebuilt `notification` is covered with them). */
const COORDINATION_TABLES = [...COORDINATION_TABLES_CHILD_FIRST];
type CoordinationTable = (typeof COORDINATION_TABLES_CHILD_FIRST)[number];

const GUARDED_ROOT_TABLES = ["milestone", "project_period_kpi", "handover", "comment_assignment"] as const;

/** A valid row per table; a test overrides only the columns it probes. */
const VALID_ROWS: Record<CoordinationTable, Row> = {
  project_lifecycle_event: {
    id: "lifecycle-1",
    project_id: "project-1",
    actor_user_id: DIRECTOR,
    from_lifecycle: "draft",
    to_lifecycle: "active",
  },
  project_baseline: {
    id: "baseline-1",
    project_id: "project-1",
    baseline_version: 1,
    created_by_user_id: DIRECTOR,
  },
  milestone: {
    id: "milestone-1",
    project_id: "project-1",
    name: "Design sign-off",
    name_normalized: "design sign-off",
    weight: 20,
    start_date: "2026-12-01",
    target_date: "2026-12-31",
    created_by_user_id: DIRECTOR,
  },
  project_baseline_milestone: { project_baseline_id: "baseline-1", milestone_id: "milestone-1", weight: 20 },
  milestone_task: { task_id: "task-1", milestone_id: "milestone-1" },
  project_period_kpi: {
    id: "kpi-1",
    project_id: "project-1",
    name: "Qualified leads",
    period_start: "2026-12-01",
    period_end: "2026-12-31",
    target_value: 40,
    created_by_user_id: DIRECTOR,
  },
  project_health_override: {
    id: "override-1",
    project_id: "project-1",
    health: "at_risk",
    reason: "Client review moved by a week",
    actor_user_id: DIRECTOR,
    actor_role: "director",
    expires_at: "2026-12-28T03:00:00Z",
    created_at: "2026-12-21T03:00:00Z",
  },
  task_dependency: {
    id: "dependency-1",
    project_id: "project-1",
    predecessor_task_id: "task-1",
    successor_task_id: "task-2",
    created_by_user_id: DIRECTOR,
  },
  handover: {
    id: "handover-1",
    project_id: "project-1",
    title: "Design files to delivery",
    title_normalized: "design files to delivery",
    sending_team_id: "team-design",
    receiving_team_id: "team-delivery",
    custody_team_id: "team-design",
    created_by_user_id: STAFF,
  },
  handover_task: { handover_id: "handover-1", task_id: "task-1" },
  handover_event: { id: "event-1", handover_id: "handover-1", kind: "created", actor_user_id: STAFF },
  comment_assignment: {
    id: "assignment-1",
    comment_id: "comment-1",
    project_id: "project-1",
    assignee_user_id: STAFF,
    assigned_by_user_id: DIRECTOR,
  },
  notification: {
    id: "notification-1",
    recipient_user_id: DIRECTOR,
    kind: "handover_offered",
    action_required: 1,
    project_id: "project-1",
    handover_id: "handover-1",
    actor_user_id: STAFF,
    source_version: 2,
    dedup_key: "handover_offered:handover-1:2",
  },
  job_run: { id: "job-1", job_name: "outbox_dispatch", trigger: "scheduled" },
  outbox_dispatch_receipt: {
    id: "receipt-1",
    outbox_event_id: "outbox-1",
    consumer_name: "in_app",
    outcome: "dispatched",
  },
};

/** Parents first: what each table's valid row needs. */
const PREREQUISITES: Partial<Record<CoordinationTable, readonly CoordinationTable[]>> = {
  project_baseline_milestone: ["project_baseline", "milestone"],
  milestone_task: ["milestone"],
  handover_task: ["handover"],
  handover_event: ["handover"],
  notification: ["handover"],
};

function insertStatement(table: string, values: Row) {
  const names = Object.keys(values);
  return env.DB.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).bind(...Object.values(values));
}

function insertRow(table: CoordinationTable, overrides: Row = {}) {
  return insertStatement(table, { ...VALID_ROWS[table], ...overrides }).run();
}

async function insertWithPrerequisites(table: CoordinationTable): Promise<void> {
  for (const parent of PREREQUISITES[table] ?? []) {
    await insertRow(parent);
  }
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{ value: number }>();
  return row?.value ?? 0;
}

async function readRow(sql: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare(sql).first<Record<string, unknown>>();
}

async function listIndexes(table: string): Promise<{ name: string; unique: number; partial: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT name, \"unique\", partial FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name",
  )
    .bind(table)
    .all<{ name: string; unique: number; partial: number }>();
  return results;
}

async function indexColumns(index: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
    .bind(index)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function listForeignKeys(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?) ORDER BY \"from\", \"table\"",
  )
    .bind(table)
    .all<{ from: string; table: string; to: string }>();
  return results.map((row) => `${row.from} -> ${row.table}.${row.to}`);
}

async function primaryKey(table: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk")
    .bind(table)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function seedWorkspace(): Promise<void> {
  await env.DB.batch([
    ...[OWNER, DIRECTOR, STAFF].map((userId) =>
      env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(
        userId,
        `Synthetic ${userId}`,
        `${userId}@dotteam.test`,
      ),
    ),
    ...["team-design", "team-delivery"].map((teamId) =>
      env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(teamId, teamId, teamId),
    ),
    env.DB.prepare(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES ('project-1', 'Synthetic Launch', 'synthetic launch', ?, ?)",
    ).bind(OWNER, OWNER),
    ...["task-1", "task-2", "task-3"].map((taskId) =>
      env.DB.prepare(
        "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES (?, 'project-1', ?, ?, ?)",
      ).bind(taskId, `Synthetic ${taskId}`, `synthetic ${taskId}`, OWNER),
    ),
    env.DB.prepare(
      "INSERT INTO comment (id, project_id, task_id, author_user_id, body) VALUES ('comment-1', 'project-1', 'task-1', ?, 'Please check the export')",
    ).bind(DIRECTOR),
    env.DB.prepare(
      `INSERT INTO outbox_event (id, mutation_id, event_type, resource_type, resource_id, resource_version, payload_json)
       VALUES ('outbox-1', 'mutation-1', 'handover.offered', 'handover', 'handover-1', 2, '{}')`,
    ),
  ]);
}

beforeEach(async () => {
  await resetCoordinationTables();
  await resetExecutionTables();
  await resetDomainTables();
  await seedWorkspace();
});

describe("0006 coordination tables, keys and indexes", () => {
  it("declares the TASK-076 indexes", async () => {
    const indexes: Record<string, { name: string; unique: number; partial: number }[]> = {};
    for (const table of COORDINATION_TABLES) {
      indexes[table] = await listIndexes(table);
    }
    expect(indexes).toEqual({
      notification: [
        { name: "notification_recipient_user_id_created_at_id_idx", unique: 0, partial: 0 },
        { name: "notification_recipient_user_id_dedup_key_uq", unique: 1, partial: 0 },
        { name: "notification_recipient_user_id_read_at_created_at_idx", unique: 0, partial: 0 },
      ],
      comment_assignment: [
        { name: "comment_assignment_assignee_user_id_status_idx", unique: 0, partial: 0 },
        { name: "comment_assignment_comment_id_uq", unique: 1, partial: 0 },
        { name: "comment_assignment_last_mutation_id_idx", unique: 0, partial: 0 },
      ],
      handover_event: [{ name: "handover_event_handover_id_created_at_idx", unique: 0, partial: 0 }],
      handover_task: [{ name: "handover_task_task_id_idx", unique: 0, partial: 0 }],
      handover: [
        { name: "handover_last_mutation_id_idx", unique: 0, partial: 0 },
        { name: "handover_project_id_status_offered_at_idx", unique: 0, partial: 0 },
      ],
      task_dependency: [
        { name: "task_dependency_predecessor_successor_uq", unique: 1, partial: 0 },
        { name: "task_dependency_project_id_idx", unique: 0, partial: 0 },
        { name: "task_dependency_successor_task_id_idx", unique: 0, partial: 0 },
      ],
      milestone_task: [{ name: "milestone_task_milestone_id_idx", unique: 0, partial: 0 }],
      project_baseline_milestone: [{ name: "project_baseline_milestone_milestone_id_idx", unique: 0, partial: 0 }],
      project_baseline: [{ name: "project_baseline_project_id_baseline_version_uq", unique: 1, partial: 0 }],
      milestone: [
        { name: "milestone_last_mutation_id_idx", unique: 0, partial: 0 },
        { name: "milestone_project_id_status_target_date_idx", unique: 0, partial: 0 },
      ],
      project_period_kpi: [
        { name: "project_period_kpi_last_mutation_id_idx", unique: 0, partial: 0 },
        { name: "project_period_kpi_project_id_period_start_idx", unique: 0, partial: 0 },
      ],
      project_health_override: [
        { name: "project_health_override_project_id_created_at_idx", unique: 0, partial: 0 },
      ],
      project_lifecycle_event: [
        { name: "project_lifecycle_event_project_id_created_at_idx", unique: 0, partial: 0 },
      ],
      outbox_dispatch_receipt: [
        { name: "outbox_dispatch_receipt_outbox_event_id_consumer_name_uq", unique: 1, partial: 0 },
      ],
      job_run: [{ name: "job_run_job_name_started_at_idx", unique: 0, partial: 0 }],
    });
    // The scope indexes lead with `project_id` (`B03-L1-05`) and the inbox list order index matches its sort.
    expect(await indexColumns("milestone_project_id_status_target_date_idx")).toEqual([
      "project_id",
      "status",
      "target_date",
    ]);
    expect(await indexColumns("handover_project_id_status_offered_at_idx")).toEqual([
      "project_id",
      "status",
      "offered_at",
    ]);
    expect(await indexColumns("notification_recipient_user_id_created_at_id_idx")).toEqual([
      "recipient_user_id",
      "created_at",
      "id",
    ]);
  });

  it("declares a foreign key on every reference column", async () => {
    const foreignKeys: Record<string, string[]> = {};
    for (const table of COORDINATION_TABLES) {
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
      comment_assignment: [
        "assigned_by_user_id -> user.id",
        "assignee_user_id -> user.id",
        "comment_id -> comment.id",
        "project_id -> project.id",
        "resolved_by_user_id -> user.id",
      ],
      handover_event: ["actor_user_id -> user.id", "handover_id -> handover.id"],
      handover_task: ["handover_id -> handover.id", "task_id -> task.id"],
      handover: [
        "created_by_user_id -> user.id",
        "custody_team_id -> team.id",
        "project_id -> project.id",
        "receiving_team_id -> team.id",
        "sending_team_id -> team.id",
      ],
      task_dependency: [
        "created_by_user_id -> user.id",
        "predecessor_task_id -> task.id",
        "project_id -> project.id",
        "successor_task_id -> task.id",
      ],
      milestone_task: ["milestone_id -> milestone.id", "task_id -> task.id"],
      project_baseline_milestone: ["milestone_id -> milestone.id", "project_baseline_id -> project_baseline.id"],
      project_baseline: ["created_by_user_id -> user.id", "project_id -> project.id"],
      milestone: [
        "created_by_user_id -> user.id",
        "project_id -> project.id",
        "verified_by_user_id -> user.id",
      ],
      project_period_kpi: ["created_by_user_id -> user.id", "project_id -> project.id"],
      project_health_override: ["actor_user_id -> user.id", "project_id -> project.id"],
      project_lifecycle_event: ["actor_user_id -> user.id", "project_id -> project.id"],
      outbox_dispatch_receipt: ["outbox_event_id -> outbox_event.id"],
      job_run: ["triggered_by_user_id -> user.id"],
    });
  });

  it("gives every guarded root a primary key id, version 1, an indexed empty last_mutation_id and UTC timestamps", async () => {
    await insertRow("milestone");
    await insertRow("project_period_kpi");
    await insertRow("handover");
    await insertRow("comment_assignment");

    for (const table of GUARDED_ROOT_TABLES) {
      expect(await primaryKey(table)).toEqual(["id"]);
      const indexed = await listIndexes(table);
      expect(indexed.map((index) => index.name)).toContain(`${table}_last_mutation_id_idx`);
      expect(await indexColumns(`${table}_last_mutation_id_idx`)).toEqual(["last_mutation_id"]);
      const row = await readRow(`SELECT version, last_mutation_id, created_at, updated_at FROM ${table}`);
      expect(row).toMatchObject({ version: 1, last_mutation_id: null });
      expect(row?.created_at).toMatch(UTC_ISO_SECOND);
      expect(row?.updated_at).toMatch(UTC_ISO_SECOND);
      await expect(env.DB.prepare(`UPDATE ${table} SET version = 0`).run()).rejects.toThrow(
        new RegExp(`CHECK constraint failed: ${table}_version_check`),
      );
    }
    expect(await primaryKey("milestone_task")).toEqual(["task_id"]);
  });

  it("has no org_id column and no virtual table", async () => {
    for (const table of COORDINATION_TABLES) {
      const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?)").bind(table).all<{ name: string }>();
      expect(results.map((row) => row.name)).not.toContain("org_id");
    }
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'",
    ).all();
    expect(results).toEqual([]);
  });

  it("applies the column defaults", async () => {
    await insertRow("milestone");
    await insertRow("milestone_task");
    await insertRow("handover");
    await insertRow("comment_assignment");
    await insertRow("project_lifecycle_event");
    await insertRow("job_run");

    expect(await readRow("SELECT criteria, status, verified_at, verified_by_user_id FROM milestone")).toEqual({
      criteria: "",
      status: "active",
      verified_at: null,
      verified_by_user_id: null,
    });
    expect(await readRow("SELECT required FROM milestone_task")).toEqual({ required: 1 });
    expect(
      await readRow(
        "SELECT status, deliverables, acceptance_criteria, pending_items, offered_at, acknowledged_at, escalated_at FROM handover",
      ),
    ).toEqual({
      status: "draft",
      deliverables: "",
      acceptance_criteria: "",
      pending_items: "",
      offered_at: null,
      acknowledged_at: null,
      escalated_at: null,
    });
    expect(await readRow("SELECT status, acknowledged_at, resolved_at, reopen_reason FROM comment_assignment")).toEqual({
      status: "open",
      acknowledged_at: null,
      resolved_at: null,
      reopen_reason: null,
    });
    expect(await readRow("SELECT deliverables_accepted FROM project_lifecycle_event")).toEqual({
      deliverables_accepted: 0,
    });
    const jobRow = await readRow("SELECT status, processed_count, started_at, finished_at FROM job_run");
    expect(jobRow).toMatchObject({ status: "running", processed_count: 0, finished_at: null });
    expect(jobRow?.started_at).toMatch(UTC_ISO_SECOND);
    expect(await readRow("SELECT update_cadence_days, on_hold_review_date FROM project")).toEqual({
      update_cadence_days: 7,
      on_hold_review_date: null,
    });
  });
});

describe("TASK-076 named rejections", () => {
  it("rejects a baseline revision v2 without a reason and a v1 with one", async () => {
    await insertRow("project_baseline");
    await expect(insertRow("project_baseline", { id: "baseline-2", baseline_version: 2 })).rejects.toThrow(
      /CHECK constraint failed: project_baseline_revision_reason_check/,
    );
    await expect(
      insertRow("project_baseline", { id: "baseline-1b", project_id: "project-1", baseline_version: 1, reason: "Why" }),
    ).rejects.toThrow(/CHECK constraint failed: project_baseline_revision_reason_check/);
    await insertRow("project_baseline", { id: "baseline-2", baseline_version: 2, reason: "Client added a phase" });
    expect(await countRows("project_baseline")).toBe(2);
  });

  it("rejects a second baseline with the same version for one project", async () => {
    await insertRow("project_baseline");
    await expect(insertRow("project_baseline", { id: "baseline-dup" })).rejects.toThrow(
      /UNIQUE constraint failed: project_baseline\.project_id, project_baseline\.baseline_version/,
    );
    expect(await countRows("project_baseline")).toBe(1);
  });

  it.each<[string, Row]>([
    ["a zero weight", { weight: 0 }],
    ["a negative weight", { weight: -5 }],
    ["a fractional weight", { weight: 1.5 }],
  ])("rejects a milestone with %s", async (_label, columns) => {
    await expect(insertRow("milestone", columns)).rejects.toThrow(/CHECK constraint failed: milestone_weight_check/);
    expect(await countRows("milestone")).toBe(0);
  });

  it("rejects reversed milestone and KPI period dates", async () => {
    await expect(insertRow("milestone", { start_date: "2027-01-01", target_date: "2026-12-31" })).rejects.toThrow(
      /CHECK constraint failed: milestone_date_order_check/,
    );
    await expect(
      insertRow("project_period_kpi", { period_start: "2027-01-01", period_end: "2026-12-31" }),
    ).rejects.toThrow(/CHECK constraint failed: project_period_kpi_period_order_check/);
    await insertRow("milestone", { start_date: "2026-12-31", target_date: "2026-12-31" });
    expect(await countRows("milestone")).toBe(1);
  });

  it("rejects a self dependency and a duplicate dependency pair", async () => {
    await expect(insertRow("task_dependency", { successor_task_id: "task-1" })).rejects.toThrow(
      /CHECK constraint failed: task_dependency_not_self_check/,
    );
    await insertRow("task_dependency");
    await expect(insertRow("task_dependency", { id: "dependency-dup" })).rejects.toThrow(
      /UNIQUE constraint failed: task_dependency\.predecessor_task_id, task_dependency\.successor_task_id/,
    );
    // The reverse edge is a cycle the service refuses; the schema only keeps pairs unique.
    await insertRow("task_dependency", { id: "dependency-2", predecessor_task_id: "task-2", successor_task_id: "task-3" });
    expect(await countRows("task_dependency")).toBe(2);
  });

  it("rejects a task in two milestones", async () => {
    await insertRow("milestone");
    await insertRow("milestone", { id: "milestone-2" });
    await insertRow("milestone_task");
    await expect(insertRow("milestone_task", { milestone_id: "milestone-2" })).rejects.toThrow(
      /UNIQUE constraint failed: milestone_task\.task_id/,
    );
    await insertRow("milestone_task", { task_id: "task-2", milestone_id: "milestone-2" });
    expect(await countRows("milestone_task")).toBe(2);
  });

  it.each<[string, Row]>([
    ["receiver custody while offered", { status: "offered", offered_at: "2026-12-21T03:00:00Z", custody_team_id: "team-delivery" }],
    ["receiver custody while in draft", { custody_team_id: "team-delivery" }],
    [
      "receiver custody while changes are requested",
      { status: "changes_requested", offered_at: "2026-12-21T03:00:00Z", custody_team_id: "team-delivery" },
    ],
    [
      "sender custody after acknowledgement",
      { status: "acknowledged", offered_at: "2026-12-21T03:00:00Z", acknowledged_at: "2026-12-22T03:00:00Z" },
    ],
  ])("rejects a handover with %s", async (_label, columns) => {
    await expect(insertRow("handover", columns)).rejects.toThrow(/CHECK constraint failed: handover_custody_check/);
    expect(await countRows("handover")).toBe(0);
  });

  it("moves custody only with the acknowledged status", async () => {
    await insertRow("handover", { status: "offered", offered_at: "2026-12-21T03:00:00Z" });
    await expect(
      env.DB.prepare("UPDATE handover SET custody_team_id = 'team-delivery' WHERE id = 'handover-1'").run(),
    ).rejects.toThrow(/CHECK constraint failed: handover_custody_check/);
    await env.DB.prepare(
      "UPDATE handover SET status = 'acknowledged', custody_team_id = receiving_team_id, acknowledged_at = '2026-12-22T03:00:00Z' WHERE id = 'handover-1'",
    ).run();
    await env.DB.prepare("UPDATE handover SET status = 'closed' WHERE id = 'handover-1'").run();
    expect(await readRow("SELECT status, custody_team_id FROM handover")).toEqual({
      status: "closed",
      custody_team_id: "team-delivery",
    });
  });

  it("rejects a null actor outside the escalation", async () => {
    await insertRow("handover", { status: "offered", offered_at: "2026-12-14T03:00:00Z", escalated_at: "2026-12-18T03:00:00Z" });
    await expect(insertRow("notification", { actor_user_id: null })).rejects.toThrow(
      /CHECK constraint failed: notification_actor_check/,
    );
    await expect(insertRow("handover_event", { actor_user_id: null })).rejects.toThrow(
      /CHECK constraint failed: handover_event_actor_check/,
    );
    await insertRow("notification", {
      id: "notification-escalated",
      kind: "handover_escalated",
      actor_user_id: null,
      dedup_key: "handover_escalated:handover-1:2",
    });
    await insertRow("handover_event", { id: "event-escalated", kind: "escalated", actor_user_id: null });
    expect(await countRows("notification")).toBe(1);
    expect(await countRows("handover_event")).toBe(1);
  });

  it("rejects a bad on_hold_review_date and a zero update cadence on project", async () => {
    for (const value of ["2026-02-30", "2026-12-21T00:00:00Z", "next week"]) {
      await expect(
        env.DB.prepare("UPDATE project SET on_hold_review_date = ? WHERE id = 'project-1'").bind(value).run(),
      ).rejects.toThrow(/CHECK constraint failed: project_on_hold_review_date_check/);
    }
    await expect(env.DB.prepare("UPDATE project SET update_cadence_days = 0 WHERE id = 'project-1'").run()).rejects.toThrow(
      /CHECK constraint failed: project_update_cadence_days_check/,
    );
    await env.DB.prepare(
      "UPDATE project SET lifecycle = 'on_hold', on_hold_review_date = '2027-01-05', update_cadence_days = 14 WHERE id = 'project-1'",
    ).run();
    expect(await readRow("SELECT on_hold_review_date, update_cadence_days FROM project")).toEqual({
      on_hold_review_date: "2027-01-05",
      update_cadence_days: 14,
    });
  });

  it("rejects a second assignment of one comment", async () => {
    await insertRow("comment_assignment");
    await expect(insertRow("comment_assignment", { id: "assignment-2", assignee_user_id: OWNER })).rejects.toThrow(
      /UNIQUE constraint failed: comment_assignment\.comment_id/,
    );
    expect(await countRows("comment_assignment")).toBe(1);
  });

  it("rejects a second receipt of one outbox event for one consumer", async () => {
    await insertRow("outbox_dispatch_receipt");
    await expect(
      insertRow("outbox_dispatch_receipt", { id: "receipt-2", outcome: "skipped_unauthorized" }),
    ).rejects.toThrow(
      /UNIQUE constraint failed: outbox_dispatch_receipt\.outbox_event_id, outbox_dispatch_receipt\.consumer_name/,
    );
    expect(await countRows("outbox_dispatch_receipt")).toBe(1);
  });

  it("rejects rows whose parent does not exist (deliberate FOREIGN KEY rejection)", async () => {
    await expect(insertRow("milestone", { project_id: "project-missing" })).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await expect(insertRow("handover", { receiving_team_id: "team-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertRow("notification", { handover_id: "handover-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(insertRow("outbox_dispatch_receipt", { outbox_event_id: "outbox-missing" })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});

describe("TASK-076 column checks", () => {
  it.each<[CoordinationTable, string, Row]>([
    ["project_lifecycle_event", "project_lifecycle_event_to_lifecycle_check", { to_lifecycle: "archived" }],
    ["project_lifecycle_event", "project_lifecycle_event_from_lifecycle_check", { from_lifecycle: "archived" }],
    ["project_lifecycle_event", "project_lifecycle_event_change_check", { to_lifecycle: "draft" }],
    ["project_lifecycle_event", "project_lifecycle_event_reason_required_check", { from_lifecycle: "active", to_lifecycle: "canceled" }],
    ["project_lifecycle_event", "project_lifecycle_event_reason_check", { reason: "" }],
    ["project_lifecycle_event", "project_lifecycle_event_next_review_check", { from_lifecycle: "active", to_lifecycle: "on_hold", reason: "Client pause" }],
    ["project_lifecycle_event", "project_lifecycle_event_next_review_check", { next_review_date: "2027-01-05" }],
    ["project_lifecycle_event", "project_lifecycle_event_next_review_date_check", { from_lifecycle: "active", to_lifecycle: "on_hold", reason: "Client pause", next_review_date: "2027-02-30" }],
    ["project_lifecycle_event", "project_lifecycle_event_deliverables_accepted_check", { deliverables_accepted: 1 }],
    ["project_lifecycle_event", "project_lifecycle_event_deliverables_accepted_check", { from_lifecycle: "active", to_lifecycle: "completed", deliverables_accepted: 2 }],
    // TASK-096 (0007): a completed event always records the deliverable acceptance.
    ["project_lifecycle_event", "project_lifecycle_event_deliverables_accepted_check", { from_lifecycle: "active", to_lifecycle: "completed", deliverables_accepted: 0 }],
    ["project_baseline", "project_baseline_baseline_version_check", { baseline_version: 0 }],
    ["project_baseline", "project_baseline_reason_check", { baseline_version: 2, reason: "x".repeat(1001) }],
    ["project_baseline_milestone", "project_baseline_milestone_weight_check", { weight: 0 }],
    ["project_baseline_milestone", "project_baseline_milestone_weight_check", { weight: -5 }],
    ["project_baseline_milestone", "project_baseline_milestone_weight_check", { weight: 1.5 }],
    ["milestone_task", "milestone_task_required_check", { required: 2 }],
    ["milestone_task", "milestone_task_required_check", { required: -1 }],
    ["milestone", "milestone_name_check", { name: "" }],
    ["milestone", "milestone_name_check", { name: "x".repeat(121) }],
    ["milestone", "milestone_criteria_check", { criteria: "x".repeat(4001) }],
    ["milestone", "milestone_target_date_check", { target_date: "2026-02-30" }],
    ["milestone", "milestone_start_date_check", { start_date: "2026-02-30" }],
    ["milestone", "milestone_status_check", { status: "done" }],
    ["milestone", "milestone_verification_check", { status: "verified" }],
    ["milestone", "milestone_verification_check", { verified_at: "2026-12-21T03:00:00Z", verified_by_user_id: DIRECTOR }],
    ["milestone", "milestone_verification_check", { status: "verified", verified_at: "2026-12-21T03:00:00Z" }],
    ["milestone", "milestone_verified_at_check", { status: "verified", verified_at: "2026-12-21 03:00:00", verified_by_user_id: DIRECTOR }],
    ["project_period_kpi", "project_period_kpi_name_check", { name: "" }],
    ["project_period_kpi", "project_period_kpi_period_start_check", { period_start: "2026-02-30" }],
    // Later than `period_start`, so only the date-shape CHECK can refuse it.
    ["project_period_kpi", "project_period_kpi_period_end_check", { period_end: "2026-12-32" }],
    ["project_period_kpi", "project_period_kpi_period_end_check", { period_end: "2026-12-31T00:00:00Z" }],
    ["project_period_kpi", "project_period_kpi_target_value_check", { target_value: "forty" }],
    ["project_period_kpi", "project_period_kpi_actual_value_check", { actual_value: "unknown" }],
    ["project_period_kpi", "project_period_kpi_unit_check", { unit: "x".repeat(41) }],
    ["project_period_kpi", "project_period_kpi_measurement_source_check", { measurement_source: "x".repeat(201) }],
    ["project_health_override", "project_health_override_health_check", { health: "unknown" }],
    ["project_health_override", "project_health_override_reason_check", { reason: "" }],
    ["project_health_override", "project_health_override_actor_role_check", { actor_role: "staff" }],
    ["project_health_override", "project_health_override_expiry_check", { expires_at: "2026-12-21T03:00:00Z" }],
    ["project_health_override", "project_health_override_expires_at_check", { expires_at: "2026-12-28T03:00:00.000Z" }],
    ["handover", "handover_title_check", { title: "" }],
    ["handover", "handover_title_check", { title: "x".repeat(201) }],
    ["handover", "handover_deliverables_check", { deliverables: "x".repeat(4001) }],
    ["handover", "handover_acceptance_criteria_check", { acceptance_criteria: "x".repeat(4001) }],
    ["handover", "handover_pending_items_check", { pending_items: "x".repeat(4001) }],
    ["handover", "handover_status_check", { status: "returned" }],
    ["handover", "handover_teams_check", { receiving_team_id: "team-design" }],
    ["handover", "handover_offered_check", { status: "offered" }],
    ["handover", "handover_offered_check", { offered_at: "2026-12-21T03:00:00Z" }],
    ["handover", "handover_acknowledged_check", { acknowledged_at: "2026-12-21T03:00:00Z" }],
    ["handover", "handover_acknowledged_check", { status: "acknowledged", custody_team_id: "team-delivery", offered_at: "2026-12-21T03:00:00Z" }],
    ["handover", "handover_escalated_check", { status: "canceled", escalated_at: "2026-12-21T03:00:00Z" }],
    ["handover", "handover_offered_at_check", { status: "offered", offered_at: "2026-12-21T03:00:00+07:00" }],
    ["handover_event", "handover_event_kind_check", { kind: "returned" }],
    ["handover_event", "handover_event_changes_reason_check", { kind: "changes_requested" }],
    ["handover_event", "handover_event_reason_check", { kind: "changes_requested", reason: "" }],
    ["comment_assignment", "comment_assignment_status_check", { status: "closed" }],
    ["comment_assignment", "comment_assignment_acknowledged_check", { status: "acknowledged" }],
    ["comment_assignment", "comment_assignment_resolution_check", { status: "resolved" }],
    ["comment_assignment", "comment_assignment_resolution_check", { resolved_at: "2026-12-21T03:00:00Z", resolved_by_user_id: STAFF }],
    ["comment_assignment", "comment_assignment_resolution_check", { status: "resolved", resolved_at: "2026-12-21T03:00:00Z" }],
    ["comment_assignment", "comment_assignment_reopen_reason_check", { reopen_reason: "" }],
    ["notification", "notification_kind_check", { kind: "handover_closed" }],
    ["notification", "notification_action_required_check", { action_required: 0 }],
    ["notification", "notification_action_required_check", { kind: "handover_acknowledged", dedup_key: "handover_acknowledged:handover-1:3" }],
    ["notification", "notification_handover_check", { handover_id: null }],
    ["notification", "notification_handover_check", { kind: "comment_assigned", comment_id: "comment-1" }],
    ["notification", "notification_not_actor_check", { actor_user_id: DIRECTOR }],
    ["job_run", "job_run_job_name_check", { job_name: "digest" }],
    ["job_run", "job_run_trigger_check", { trigger: "cron" }],
    ["job_run", "job_run_triggered_by_check", { trigger: "manual" }],
    ["job_run", "job_run_triggered_by_check", { triggered_by_user_id: OWNER }],
    ["job_run", "job_run_status_check", { status: "queued" }],
    ["job_run", "job_run_processed_count_check", { processed_count: -1 }],
    ["job_run", "job_run_error_message_check", { status: "succeeded", finished_at: "2099-01-01T00:00:00Z", error_message: "boom" }],
    ["job_run", "job_run_finished_check", { status: "succeeded" }],
    ["job_run", "job_run_finished_check", { finished_at: "2099-01-01T00:00:00Z" }],
    ["job_run", "job_run_finished_check", { status: "failed", started_at: "2026-12-21T03:00:00Z", finished_at: "2026-12-21T02:59:59Z" }],
    ["outbox_dispatch_receipt", "outbox_dispatch_receipt_consumer_name_check", { consumer_name: "email" }],
    ["outbox_dispatch_receipt", "outbox_dispatch_receipt_outcome_check", { outcome: "failed" }],
  ])("rejects a %s row through %s", async (table, constraint, columns) => {
    await insertWithPrerequisites(table);
    const before = await countRows(table);
    await expect(insertRow(table, columns)).rejects.toThrow(new RegExp(`CHECK constraint failed: ${constraint}`));
    expect(await countRows(table)).toBe(before);
  });

  it("accepts every valid lifecycle shape and boundary value", async () => {
    await insertRow("project_lifecycle_event");
    await insertRow("project_lifecycle_event", {
      id: "lifecycle-2",
      from_lifecycle: "active",
      to_lifecycle: "on_hold",
      reason: "Client pause",
      next_review_date: "2027-01-05",
    });
    await insertRow("project_lifecycle_event", {
      id: "lifecycle-3",
      from_lifecycle: "active",
      to_lifecycle: "completed",
      deliverables_accepted: 1,
      reason: "Retainer period accepted",
    });
    await insertRow("milestone", { name: "x".repeat(120), criteria: "x".repeat(4000), start_date: null, weight: 1 });
    await insertRow("milestone", {
      id: "milestone-verified",
      status: "verified",
      verified_at: "2026-12-21T03:00:00Z",
      verified_by_user_id: DIRECTOR,
    });
    await insertRow("project_baseline");
    await insertRow("project_baseline_milestone", { weight: 1 });
    await insertRow("milestone_task", { required: 0 });
    await insertRow("project_period_kpi", { actual_value: 37.5, target_value: 40.25, unit: "leads" });
    await insertRow("project_period_kpi", { id: "kpi-unknown", actual_value: null });
    await insertRow("project_health_override");
    await insertRow("handover", { status: "canceled" });
    await insertRow("handover", {
      id: "handover-closed",
      status: "closed",
      custody_team_id: "team-delivery",
      offered_at: "2026-12-14T03:00:00Z",
      acknowledged_at: "2026-12-15T03:00:00Z",
    });
    await insertRow("handover_event", { kind: "changes_requested", reason: "Missing the export files" });
    await insertRow("comment_assignment", {
      status: "resolved",
      acknowledged_at: "2026-12-21T03:00:00Z",
      resolved_at: "2026-12-22T03:00:00Z",
      resolved_by_user_id: STAFF,
    });
    await insertRow("notification", {
      id: "notification-assigned",
      kind: "comment_assigned",
      handover_id: null,
      comment_id: "comment-1",
      recipient_user_id: STAFF,
      actor_user_id: DIRECTOR,
      dedup_key: "comment_assigned:comment-1:1",
    });
    await insertRow("notification", {
      id: "notification-acknowledged",
      kind: "handover_acknowledged",
      action_required: 0,
      dedup_key: "handover_acknowledged:handover-1:3",
    });
    await insertRow("job_run", {
      id: "job-manual",
      trigger: "manual",
      triggered_by_user_id: OWNER,
      status: "failed",
      error_message: "R2 delete failed",
      started_at: "2026-12-21T03:00:00Z",
      finished_at: "2026-12-21T03:00:01Z",
    });
    await insertRow("outbox_dispatch_receipt", { outcome: "skipped_unauthorized" });

    expect(await countRows("project_lifecycle_event")).toBe(3);
    expect(await countRows("milestone")).toBe(2);
    expect(await readRow("SELECT weight FROM project_baseline_milestone")).toEqual({ weight: 1 });
    expect(await readRow("SELECT required FROM milestone_task")).toEqual({ required: 0 });
    expect(
      await env.DB.prepare("SELECT id, actual_value FROM project_period_kpi ORDER BY id").all(),
    ).toMatchObject({ results: [{ id: "kpi-1", actual_value: 37.5 }, { id: "kpi-unknown", actual_value: null }] });
    expect(await countRows("handover")).toBe(2);
    expect(await countRows("notification")).toBe(2);
  });
});
