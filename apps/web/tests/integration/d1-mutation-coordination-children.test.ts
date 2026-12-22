import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_MILESTONE_TASK_CHANGES } from "../../src/db/guarded-columns";
import {
  prepareGuardedMutation,
  runGuardedCreate,
  runGuardedMutation,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_USERS,
  countRows,
  insertComment,
  insertMilestone,
  seedCoordinationFixture,
} from "../helpers/db-mutation-coordination-fixture";
import { insertTask, selectRows } from "../helpers/db-mutation-execution-fixture";

// TASK-078 guarded writes on the 0006 coordination tables: project children
// (lifecycle history, health overrides, immutable baselines with their
// milestones), milestone task links (at most 25 per kind), task dependencies
// in one project, finite KPI numbers, handover custody with its events and
// notifications, and comment assignments with their derived project.

const { owner, director, staff, cto, outsider } = COORD_USERS;
const { p, q } = COORD_PROJECTS;
const { x, y } = COORD_TEAMS;
const NO_WRITE = { audit: 0, receipts: 0 };

beforeEach(seedCoordinationFixture);

async function ledgerCounts(): Promise<{ audit: number; receipts: number }> {
  return { audit: await countRows("audit_event"), receipts: await countRows("mutation_receipt") };
}

function expectReady(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready mutation, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

describe("project lifecycle history and health overrides", () => {
  it("records the lifecycle transition with the stamped target lifecycle", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "hold-p",
      operation: "project.lifecycle_changed",
      resourceTable: "project",
      resourceId: p,
      expectedVersion: 1,
      changes: { lifecycle: "on_hold", on_hold_review_date: "2027-01-15" },
      children: [
        {
          kind: "insert",
          table: "project_lifecycle_event",
          values: { from_lifecycle: "active", reason: "Client pause", next_review_date: "2027-01-15", deliverables_accepted: 0 },
        },
      ],
      rootConditions: [{ kind: "actor_sees_project" }],
    });
    expect(result).toMatchObject({ ok: true, result: { version: 2 } });
    expect(
      await selectRows("SELECT from_lifecycle, to_lifecycle, actor_user_id, next_review_date FROM project_lifecycle_event"),
    ).toEqual([{ from_lifecycle: "active", to_lifecycle: "on_hold", actor_user_id: director, next_review_date: "2027-01-15" }]);
  });

  it("derives a 7-day expiry and the actor's role, and the CHECK refuses a Staff override", async () => {
    const override = (actorId: string, key: string) =>
      runGuardedMutation(env.DB, {
        actorId,
        transport: "web",
        idempotencyKey: key,
        operation: "project.health_overridden",
        resourceTable: "project",
        resourceId: p,
        expectedVersion: actorId === staff ? 2 : 1,
        changes: {},
        children: [{ kind: "insert", table: "project_health_override", values: { health: "at_risk", reason: "Vendor delay" } }],
        rootConditions: [{ kind: "actor_sees_project" }],
      });
    expect(await override(director, "override-director")).toMatchObject({ ok: true });
    const [row] = await selectRows<{ actor_role: string; days: number; actor_user_id: string }>(
      `SELECT actor_role, actor_user_id, julianday(expires_at) - julianday(created_at) AS days FROM project_health_override`,
    );
    expect(row).toEqual({ actor_role: "director", actor_user_id: director, days: 7 });
    const before = await ledgerCounts();
    expect(await override(staff, "override-staff")).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await countRows("project_health_override")).toBe(1);
    expect(await ledgerCounts()).toEqual(before);
  });
});

describe("immutable project baselines", () => {
  const MILESTONE_A = "coord-baseline-milestone-a";

  function baselineWrite(actorId: string, key: string, baselineId: string, reason: string | null, expectedVersion = 1) {
    return {
      actorId,
      transport: "web" as const,
      idempotencyKey: key,
      operation: "project.baseline_saved",
      resourceTable: "project" as const,
      resourceId: p,
      expectedVersion,
      changes: {},
      children: [
        { kind: "insert" as const, table: "project_baseline" as const, values: { id: baselineId, reason } },
        { kind: "insert" as const, table: "project_baseline_milestone" as const, values: { project_baseline_id: baselineId, milestone_id: MILESTONE_A, weight: 3 } },
      ],
      rootConditions: [{ kind: "actor_sees_project" as const }, { kind: "project_owner_approval_satisfied" as const }],
    };
  }

  it("creates a milestone and baseline 1 in one write, then numbers a revision MAX + 1", async () => {
    const first = await runGuardedMutation(env.DB, {
      ...baselineWrite(director, "baseline-1", "coord-baseline-1", null),
      children: [
        {
          kind: "insert",
          table: "milestone",
          values: {
            id: MILESTONE_A,
            name: "Launch",
            name_normalized: "launch",
            criteria: "",
            weight: 3,
            start_date: null,
            target_date: "2027-02-01",
          },
        },
        ...baselineWrite(director, "baseline-1", "coord-baseline-1", null).children,
      ],
    });
    expect(first).toMatchObject({ ok: true, result: { version: 2 } });
    expect(await runGuardedMutation(env.DB, baselineWrite(director, "baseline-2", "coord-baseline-2", "Scope change", 2))).toMatchObject({
      ok: true,
      result: { version: 3 },
    });
    expect(
      await selectRows("SELECT id, baseline_version, created_by_user_id FROM project_baseline ORDER BY baseline_version"),
    ).toEqual([
      { id: "coord-baseline-1", baseline_version: 1, created_by_user_id: director },
      { id: "coord-baseline-2", baseline_version: 2, created_by_user_id: director },
    ]);
    expect(await countRows("project_baseline_milestone", "milestone_id = ?", MILESTONE_A)).toBe(2);
    expect(await selectRows("SELECT created_by_user_id FROM milestone WHERE id = ?", MILESTONE_A)).toEqual([
      { created_by_user_id: director },
    ]);
    // The unique (project_id, baseline_version) index backstops a duplicate version.
    await expect(
      env.DB.prepare("INSERT INTO project_baseline (id, project_id, baseline_version, created_by_user_id) VALUES ('dup', ?, 1, ?)")
        .bind(p, director)
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: project_baseline\.project_id, project_baseline\.baseline_version/);
  });

  it("lets one of two concurrent revisions win; the other reads 409 VERSION_CONFLICT", async () => {
    await insertMilestone(MILESTONE_A, p);
    const commitA = expectReady(await prepareGuardedMutation(env.DB, baselineWrite(director, "race-a", "coord-race-a", null)));
    const commitB = expectReady(await prepareGuardedMutation(env.DB, baselineWrite(owner, "race-b", "coord-race-b", null)));
    const results = await Promise.all([commitA(), commitB()]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 });
    expect(await selectRows("SELECT baseline_version FROM project_baseline")).toEqual([{ baseline_version: 1 }]);
  });

  it("refuses a non-owner revision when the project requires owner approval", async () => {
    await insertMilestone(MILESTONE_A, p);
    await env.DB.prepare("UPDATE project SET requires_owner_approval = 1 WHERE id = ?").bind(p).run();
    expect(await runGuardedMutation(env.DB, baselineWrite(director, "approval-d", "coord-approval-d", null))).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "project_owner_approval_satisfied",
    });
    expect(await runGuardedMutation(env.DB, baselineWrite(owner, "approval-o", "coord-approval-o", null))).toMatchObject({ ok: true });
  });

  it("refuses a baseline link to another project's milestone", async () => {
    await insertMilestone(MILESTONE_A, q);
    const result = await runGuardedMutation(env.DB, baselineWrite(owner, "foreign-milestone", "coord-foreign", null));
    expect(result).toMatchObject({ ok: false });
    expect(await countRows("project_baseline")).toBe(0);
  });
});

describe("milestone task links", () => {
  const MILESTONE = "coord-links-milestone";

  async function seedTasks(count: number, projectId: string = p): Promise<string[]> {
    const ids = Array.from({ length: count }, (_, index) => `coord-link-task-${projectId}-${index}`);
    for (const id of ids) {
      await insertTask(id, projectId, { status: "done" });
    }
    return ids;
  }

  function links(kind: "insert" | "delete", taskIds: readonly string[], key: string, expectedVersion = 1) {
    return runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: key,
      operation: "milestone.tasks_changed",
      resourceTable: "milestone",
      resourceId: MILESTONE,
      expectedVersion,
      changes: {},
      children: taskIds.map((taskId) =>
        kind === "insert"
          ? { kind, table: "milestone_task" as const, values: { task_id: taskId, required: 1 } }
          : { kind, table: "milestone_task" as const, where: { task_id: taskId } },
      ),
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "milestone_in_statuses", statuses: ["active"] }],
    });
  }

  beforeEach(() => insertMilestone(MILESTONE, p));

  it(`accepts ${MAX_MILESTONE_TASK_CHANGES} inserts or deletes per kind and refuses one more`, async () => {
    const tasks = await seedTasks(MAX_MILESTONE_TASK_CHANGES + 1);
    const tooMany = await links("insert", tasks, "links-too-many");
    expect(tooMany).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await countRows("milestone_task")).toBe(0);
    expect(await links("insert", tasks.slice(0, MAX_MILESTONE_TASK_CHANGES), "links-25")).toMatchObject({ ok: true });
    expect(await countRows("milestone_task")).toBe(MAX_MILESTONE_TASK_CHANGES);
    expect(await links("delete", tasks, "unlinks-too-many", 2)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await links("delete", tasks.slice(0, MAX_MILESTONE_TASK_CHANGES), "unlinks-25", 2)).toMatchObject({ ok: true });
    expect(await countRows("milestone_task")).toBe(0);
  });

  it("refuses a task of another project", async () => {
    const [foreign] = await seedTasks(1, q);
    expect(await links("insert", [foreign ?? ""], "links-foreign")).toMatchObject({ ok: false });
    expect(await countRows("milestone_task")).toBe(0);
  });
});

describe("task dependencies", () => {
  function dependency(child: { kind: "insert"; id: string; predecessor: string } | { kind: "delete"; id: string }, key: string, expectedVersion = 1) {
    return runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: key,
      operation: "task.dependencies_changed",
      resourceTable: "task",
      resourceId: COORD_TASKS.t,
      expectedVersion,
      changes: {},
      children: [
        child.kind === "insert"
          ? { kind: "insert", table: "task_dependency", values: { id: child.id, predecessor_task_id: child.predecessor } }
          : { kind: "delete", table: "task_dependency", where: { id: child.id } },
      ],
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }],
    });
  }

  it("links a predecessor of the same project and removes the link", async () => {
    expect(await dependency({ kind: "insert", id: "dep-1", predecessor: COORD_TASKS.t2 }, "dep-add")).toMatchObject({ ok: true });
    expect(await selectRows("SELECT project_id, predecessor_task_id, successor_task_id, created_by_user_id FROM task_dependency")).toEqual([
      { project_id: p, predecessor_task_id: COORD_TASKS.t2, successor_task_id: COORD_TASKS.t, created_by_user_id: director },
    ]);
    expect(await dependency({ kind: "delete", id: "dep-1" }, "dep-remove", 2)).toMatchObject({ ok: true });
    expect(await countRows("task_dependency")).toBe(0);
  });

  it("refuses a predecessor in another project", async () => {
    const before = await ledgerCounts();
    expect(await dependency({ kind: "insert", id: "dep-foreign", predecessor: COORD_TASKS.q }, "dep-foreign")).toMatchObject({ ok: false });
    expect(await countRows("task_dependency")).toBe(0);
    expect(await ledgerCounts()).toEqual(before);
  });
});

describe("project period KPIs", () => {
  function createKpi(target: unknown, actual: unknown, key: string) {
    return runGuardedCreate(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: key,
      operation: "kpi.created",
      resourceTable: "project_period_kpi",
      values: {
        project_id: p,
        name: "Leads",
        period_start: "2027-01-01",
        period_end: "2027-01-31",
        target_value: target as number,
        actual_value: actual as number | null,
        unit: "leads",
        measurement_source: "CRM export",
      },
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }],
    });
  }

  it("stores finite numbers and an unknown actual as NULL", async () => {
    expect(await createKpi(12.5, null, "kpi-ok")).toMatchObject({ ok: true });
    expect(await selectRows("SELECT target_value, actual_value, created_by_user_id FROM project_period_kpi")).toEqual([
      { target_value: 12.5, actual_value: null, created_by_user_id: director },
    ]);
  });

  it("refuses non-finite or non-number values", async () => {
    for (const [index, [target, actual]] of [
      [Number.NaN, null],
      [Number.POSITIVE_INFINITY, null],
      ["12", null],
      [1, "3"],
      [null, null],
    ].entries()) {
      expect(await createKpi(target, actual, `kpi-bad-${index}`)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    }
    expect(await countRows("project_period_kpi")).toBe(0);
  });

  it("refuses a hidden project", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: outsider,
      transport: "web",
      idempotencyKey: "kpi-hidden",
      operation: "kpi.created",
      resourceTable: "project_period_kpi",
      values: { project_id: p, name: "Leads", period_start: "2027-01-01", period_end: "2027-01-31", target_value: 1 },
      rootConditions: [{ kind: "actor_sees_project" }],
    });
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
  });
});

describe("handover custody, events and notifications", () => {
  async function createHandover(actorId: string = staff, receiving: string = y) {
    return runGuardedCreate(env.DB, {
      actorId,
      transport: "web",
      idempotencyKey: `handover-create-${actorId}-${receiving}`,
      operation: "handover.created",
      resourceTable: "handover",
      values: { project_id: p, title: "Design files", title_normalized: "design files", sending_team_id: x, receiving_team_id: receiving },
      children: [
        { kind: "insert", table: "handover_task", values: { task_id: COORD_TASKS.t } },
        { kind: "insert", table: "handover_event", values: { kind: "created", reason: null } },
      ],
      rootConditions: [
        { kind: "actor_sees_handover" },
        { kind: "project_accepts_task_writes" },
        { kind: "handover_teams_participate" },
      ],
    });
  }

  it("starts in the sending team's custody, then moves custody on acknowledge", async () => {
    const created = await createHandover();
    if (!created.ok) {
      throw new Error(JSON.stringify(created));
    }
    const handoverId = created.result.resourceId;
    expect(await selectRows("SELECT status, custody_team_id, created_by_user_id FROM handover")).toEqual([
      { status: "draft", custody_team_id: x, created_by_user_id: staff },
    ]);
    const offered = await runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "handover-offer",
      operation: "handover.offered",
      resourceTable: "handover",
      resourceId: handoverId,
      expectedVersion: 1,
      changes: { status: "offered", offered_at: "2026-12-21T09:30:00Z" },
      children: [
        { kind: "insert", table: "handover_event", values: { kind: "offered", reason: null } },
        { kind: "insert", table: "notification", values: { recipient_user_id: cto, kind: "handover_offered" } },
      ],
      rootConditions: [
        { kind: "actor_sees_handover" },
        { kind: "handover_in_statuses", statuses: ["draft", "changes_requested"] },
        { kind: "handover_teams_participate" },
      ],
    });
    expect(offered).toMatchObject({ ok: true, result: { version: 2 } });
    const acknowledge = (actorId: string, key: string, custody: string) =>
      runGuardedMutation(env.DB, {
        actorId,
        transport: "web",
        idempotencyKey: key,
        operation: "handover.acknowledged",
        resourceTable: "handover",
        resourceId: handoverId,
        expectedVersion: 2,
        changes: { status: "acknowledged", custody_team_id: custody, acknowledged_at: "2026-12-21T10:00:00Z" },
        children: [
          { kind: "insert", table: "handover_event", values: { kind: "acknowledged", reason: null } },
          { kind: "insert", table: "notification", values: { recipient_user_id: staff, kind: "handover_acknowledged" } },
        ],
        rootConditions: [
          { kind: "actor_sees_handover" },
          { kind: "handover_in_statuses", statuses: ["offered"] },
          { kind: "handover_receiver_eligible" },
        ],
      });
    expect(await acknowledge(director, "ack-director", y)).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "handover_receiver_eligible",
    });
    // Custody must follow the status (`handover_custody_check`).
    expect(await acknowledge(cto, "ack-wrong-custody", x)).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(await acknowledge(cto, "ack-cto", y)).toMatchObject({ ok: true, result: { version: 3 } });
    expect(await selectRows("SELECT status, custody_team_id FROM handover")).toEqual([{ status: "acknowledged", custody_team_id: y }]);
    expect(await selectRows("SELECT kind, actor_user_id FROM handover_event ORDER BY rowid")).toEqual([
      { kind: "created", actor_user_id: staff },
      { kind: "offered", actor_user_id: staff },
      { kind: "acknowledged", actor_user_id: cto },
    ]);
    expect(
      await selectRows(
        "SELECT recipient_user_id, kind, action_required, project_id, handover_id, actor_user_id, source_version, dedup_key FROM notification ORDER BY source_version",
      ),
    ).toEqual([
      {
        recipient_user_id: cto,
        kind: "handover_offered",
        action_required: 1,
        project_id: p,
        handover_id: handoverId,
        actor_user_id: staff,
        source_version: 2,
        dedup_key: `handover_offered:${handoverId}:2`,
      },
      {
        recipient_user_id: staff,
        kind: "handover_acknowledged",
        action_required: 0,
        project_id: p,
        handover_id: handoverId,
        actor_user_id: cto,
        source_version: 3,
        dedup_key: `handover_acknowledged:${handoverId}:3`,
      },
    ]);
  });

  it("refuses a receiving team that does not participate, and teams are fixed after create", async () => {
    expect(await createHandover(staff, COORD_TEAMS.z)).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "handover_teams_participate",
    });
    expect(await countRows("handover")).toBe(0);
    const created = await createHandover();
    if (!created.ok) {
      throw new Error(JSON.stringify(created));
    }
    const moved = await runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "handover-move",
      operation: "handover.updated",
      resourceTable: "handover",
      resourceId: created.result.resourceId,
      expectedVersion: 1,
      changes: { receiving_team_id: COORD_TEAMS.z } as never,
    });
    expect(moved).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
  });
});

describe("comment assignments", () => {
  it("derives the project from the comment and points the item at the comment", async () => {
    await insertComment("coord-comment", { taskId: COORD_TASKS.t }, { projectId: p });
    const result = await runGuardedCreate(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "assign-comment",
      operation: "comment.assigned",
      resourceTable: "comment_assignment",
      values: { comment_id: "coord-comment", assignee_user_id: staff },
      children: [{ kind: "insert", table: "notification", values: { recipient_user_id: staff, kind: "comment_assigned" } }],
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "comment_assignable" },
        { kind: "eligible_task_member", userId: staff },
      ],
    });
    if (!result.ok) {
      throw new Error(JSON.stringify(result));
    }
    const assignmentId = result.result.resourceId;
    expect(await selectRows("SELECT project_id, status, assigned_by_user_id FROM comment_assignment")).toEqual([
      { project_id: p, status: "open", assigned_by_user_id: director },
    ]);
    expect(await selectRows("SELECT kind, comment_id, project_id, actor_user_id, source_version, dedup_key FROM notification")).toEqual([
      {
        kind: "comment_assigned",
        comment_id: "coord-comment",
        project_id: p,
        actor_user_id: director,
        source_version: 1,
        dedup_key: `comment_assigned:${assignmentId}:1`,
      },
    ]);
  });

  it("refuses an assignee who cannot see the project and a second assignment of the comment", async () => {
    await insertComment("coord-comment", { taskId: COORD_TASKS.t }, { projectId: p });
    const assign = (assignee: string, key: string) =>
      runGuardedCreate(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: key,
        operation: "comment.assigned",
        resourceTable: "comment_assignment",
        values: { comment_id: "coord-comment", assignee_user_id: assignee },
        rootConditions: [
          { kind: "actor_sees_project" },
          { kind: "comment_assignable" },
          { kind: "eligible_task_member", userId: assignee },
        ],
      });
    expect(await assign(outsider, "assign-outsider")).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_task_member",
      userId: outsider,
    });
    expect(await assign(staff, "assign-staff")).toMatchObject({ ok: true });
    expect(await assign(cto, "assign-again")).toMatchObject({ ok: false });
    expect(await countRows("comment_assignment")).toBe(1);
  });
});

it("the seed writes no ledger rows", async () => {
  expect(await ledgerCounts()).toEqual(NO_WRITE);
});
