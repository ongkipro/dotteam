import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  renderGuardedRootCondition,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import { runGuardedComposite, runGuardedCreate, runGuardedMutation } from "../../src/lib/guarded-mutation";
import { buildVerifyMilestoneCommand } from "../../src/lib/milestones/milestone-commands";
import { ownerTransferStep } from "../../src/lib/offboarding/owner-reassignment";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_USERS,
  conditionHolds,
  countRows,
  insertMilestone,
  seedCoordinationFixture,
} from "../helpers/db-mutation-coordination-fixture";

// TASK-081: `eligible_project_owner_of_row` is anchored on the written row's
// project, so the project-plan leader rule (`owner`, or an active
// Director/CTO in a participating team) holds or fails in SQL on `milestone`
// and `project_period_kpi` writes, not only in the service's JS pre-check.
// These writes call the guard directly (no service pre-check), so a demoted
// or visible non-leader actor is refused by the condition itself. Project P is
// shared by team X (Director D, Staff S) and team Y (CTO Y); project Q by
// teams Y and Z.

const { owner, director, staff, cto } = COORD_USERS;
const { p, q } = COORD_PROJECTS;
const MILESTONE_P = "plan-leader-milestone-p";
const MILESTONE_Q = "plan-leader-milestone-q";
const KPI_P = "plan-leader-kpi-p";
const LEADER: (userId: string) => GuardedRootCondition = (userId) => ({
  kind: "eligible_project_owner_of_row",
  userId,
});

beforeEach(async () => {
  await seedCoordinationFixture();
  await insertMilestone(MILESTONE_P, p);
  await insertMilestone(MILESTONE_Q, q);
  await env.DB.prepare(
    `INSERT INTO project_period_kpi (id, project_id, name, period_start, period_end, target_value, created_by_user_id)
     VALUES (?, ?, 'Monthly leads', '2026-12-01', '2026-12-31', 10, ?)`,
  )
    .bind(KPI_P, p, director)
    .run();
});

function holds(condition: GuardedRootCondition, subject: GuardedConditionSubject) {
  return conditionHolds(renderGuardedRootCondition(condition, owner, subject));
}

async function demote(userId: string): Promise<void> {
  await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(userId).run();
}

async function milestoneState(id: string) {
  return env.DB.prepare("SELECT status, version FROM milestone WHERE id = ?")
    .bind(id)
    .first<{ status: string; version: number }>();
}

function verifyCommand(actorId: string, milestoneId = MILESTONE_P) {
  return buildVerifyMilestoneCommand({
    actorId,
    transport: "web",
    idempotencyKey: `verify-${actorId}-${milestoneId}`,
    milestoneId,
    expectedVersion: 1,
    verifiedAt: "2026-12-21T09:30:00Z",
  });
}

function kpiCreate(actorId: string) {
  return runGuardedCreate(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: `kpi-create-${actorId}`,
    operation: "period_kpi.created",
    resourceTable: "project_period_kpi",
    values: {
      project_id: p,
      name: "Qualified leads",
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      target_value: 20,
      actual_value: null,
      unit: "",
      measurement_source: "",
    },
    rootConditions: [{ kind: "actor_sees_project" }, LEADER(actorId), { kind: "project_accepts_task_writes" }],
  });
}

function kpiUpdate(actorId: string) {
  return runGuardedMutation(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: `kpi-update-${actorId}`,
    operation: "period_kpi.updated",
    resourceTable: "project_period_kpi",
    resourceId: KPI_P,
    expectedVersion: 1,
    changes: { actual_value: 7 },
    rootConditions: [{ kind: "actor_sees_project" }, LEADER(actorId), { kind: "project_accepts_task_writes" }],
  });
}

const REFUSED = { ok: false, code: "PRECONDITION_FAILED", condition: "eligible_project_owner_of_row" } as const;

describe("eligible_project_owner_of_row anchored on the written row's project (TASK-081)", () => {
  it("renders the leader rule against a project, milestone and period-KPI row and a KPI create", async () => {
    for (const subject of [
      { table: "project", rowId: p },
      { table: "milestone", rowId: MILESTONE_P },
      { table: "project_period_kpi", rowId: KPI_P },
      { table: "project_period_kpi", createValues: { project_id: p } },
    ] satisfies GuardedConditionSubject[]) {
      expect(await holds(LEADER(owner), subject)).toBe(true);
      expect(await holds(LEADER(director), subject)).toBe(true);
      expect(await holds(LEADER(cto), subject)).toBe(true);
      expect(await holds(LEADER(staff), subject)).toBe(false);
    }
    // Director D leads team X only, which does not participate in Q.
    expect(await holds(LEADER(director), { table: "project", rowId: q })).toBe(false);
    expect(await holds(LEADER(director), { table: "milestone", rowId: MILESTONE_Q })).toBe(false);
    expect(await holds(LEADER(director), { table: "project_period_kpi", createValues: { project_id: q } })).toBe(false);
    expect(await holds(LEADER(cto), { table: "milestone", rowId: MILESTONE_Q })).toBe(true);
    // An absent row never holds for a Director/CTO.
    expect(await holds(LEADER(director), { table: "milestone", rowId: "plan-leader-absent" })).toBe(false);
  });

  it("allows the condition only on the plan tables and shapes that use it", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "leader-on-task",
      operation: "task.updated",
      resourceTable: "task",
      resourceId: COORD_TASKS.t,
      expectedVersion: 1,
      changes: { title: "Renamed" },
      rootConditions: [LEADER(owner)],
    });
    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(result.ok ? [] : "fieldErrors" in result ? result.fieldErrors : []).toContainEqual({
      field: "rootConditions[0].kind",
      message: "is not allowed on task",
    });
  });

  it("refuses a Staff actor's milestone verification in SQL and writes nothing", async () => {
    expect(await runGuardedMutation(env.DB, verifyCommand(staff))).toEqual(REFUSED);
    expect(await milestoneState(MILESTONE_P)).toEqual({ status: "active", version: 1 });
    expect(await countRows("audit_event")).toBe(0);
    expect(await countRows("outbox_event")).toBe(0);
  });

  it("refuses a Director demoted to Staff after the pre-check, then lets a leader verify", async () => {
    await demote(director);
    expect(await runGuardedMutation(env.DB, verifyCommand(director))).toEqual(REFUSED);
    expect(await milestoneState(MILESTONE_P)).toEqual({ status: "active", version: 1 });

    expect(await runGuardedMutation(env.DB, verifyCommand(cto))).toMatchObject({
      ok: true,
      result: { resourceType: "milestone", version: 2 },
    });
    expect(await milestoneState(MILESTONE_P)).toEqual({ status: "verified", version: 2 });
  });

  it("refuses a Director who left every participating team (visibility ranks first: hidden reads as absent)", async () => {
    await env.DB.prepare("DELETE FROM team_membership WHERE user_id = ?").bind(director).run();
    // Director D now sees no project through a team; the visibility kind fails first.
    expect(await runGuardedMutation(env.DB, verifyCommand(director))).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "actor_sees_project",
    });
    expect(await milestoneState(MILESTONE_P)).toEqual({ status: "active", version: 1 });
  });

  it("refuses a demoted leader's milestone task links in SQL", async () => {
    await demote(cto);
    const result = await runGuardedMutation(env.DB, {
      actorId: cto,
      transport: "web",
      idempotencyKey: "link-demoted-cto",
      operation: "milestone.tasks_changed",
      resourceTable: "milestone",
      resourceId: MILESTONE_P,
      expectedVersion: 1,
      changes: {},
      children: [{ kind: "insert", table: "milestone_task", values: { task_id: COORD_TASKS.t2, required: 1 } }],
      rootConditions: [
        { kind: "actor_sees_project" },
        LEADER(cto),
        { kind: "project_accepts_task_writes" },
        { kind: "milestone_in_statuses", statuses: ["active"] },
      ],
    });
    expect(result).toEqual(REFUSED);
    expect(await countRows("milestone_task")).toBe(0);
  });

  it("rolls back a baseline-exclusion composite whose milestone step loses the leader", async () => {
    const result = await runGuardedComposite(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "exclude-staff",
      operation: "project.baseline_created",
      steps: [
        {
          resourceTable: "milestone",
          resourceId: MILESTONE_P,
          expectedVersion: 1,
          changes: { status: "excluded", verified_at: null, verified_by_user_id: null },
          rootConditions: [LEADER(staff), { kind: "milestone_in_statuses", statuses: ["active", "verified"] }],
        },
      ],
    });
    expect(result).toEqual({ ...REFUSED, stepIndex: 0 });
    expect(await milestoneState(MILESTONE_P)).toEqual({ status: "active", version: 1 });
  });

  it("refuses a Staff or demoted actor's period-KPI create and update in SQL", async () => {
    expect(await kpiCreate(staff)).toEqual(REFUSED);
    await demote(director);
    expect(await kpiUpdate(director)).toEqual(REFUSED);
    expect(await countRows("project_period_kpi")).toBe(1);
    expect(
      await env.DB.prepare("SELECT actual_value, version FROM project_period_kpi WHERE id = ?").bind(KPI_P).first(),
    ).toEqual({ actual_value: null, version: 1 });

    expect(await kpiCreate(cto)).toMatchObject({ ok: true, result: { resourceType: "project_period_kpi" } });
    expect(await kpiUpdate(owner)).toMatchObject({ ok: true, result: { version: 2 } });
    expect(await countRows("project_period_kpi")).toBe(2);
  });

  it("still gates the TASK-051 owner transfer on a project exactly as before", async () => {
    const transfer = (ownerUserId: string, projectId: string) =>
      runGuardedMutation(env.DB, {
        actorId: owner,
        transport: "web",
        idempotencyKey: `owner-transfer-${ownerUserId}-${projectId}`,
        operation: "project.owner_reassigned",
        ...ownerTransferStep(projectId, 1, ownerUserId),
      });
    // Director D leads team X only, which does not participate in Q.
    expect(await transfer(director, q)).toEqual(REFUSED);
    expect(await transfer(staff, p)).toEqual(REFUSED);
    expect(await transfer(director, p)).toMatchObject({ ok: true, result: { resourceType: "project", version: 2 } });
  });
});
