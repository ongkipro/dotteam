import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  renderGuardedRootCondition,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import { runGuardedComposite, runGuardedMutation } from "../../src/lib/guarded-mutation";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_USERS,
  conditionHolds,
  countRows,
  insertComment,
  insertHandover,
  insertMilestone,
  linkMilestoneTask,
  seedCoordinationFixture,
} from "../helpers/db-mutation-coordination-fixture";
import { insertBlocker, insertProjectUpdate, insertTask } from "../helpers/db-mutation-execution-fixture";

// TASK-078 coordination root conditions (0006): each new kind holds and fails
// in SQL, the team-sharing pair (`actor_in_teams` on the team delta,
// `project_owner_in_teams` on the next list) gates a guarded project update,
// and composite steps carry their table so project, task and milestone kinds
// resolve against the step row; a hidden step outranks any other failure.

const { owner, director, staff, cto, outsider, suspended } = COORD_USERS;
const { p, q, completed } = COORD_PROJECTS;
const { x, y, z } = COORD_TEAMS;
const MILESTONE = "coord-milestone-m";
const HANDOVER = "coord-handover-h";
const HANDOVER_Q = "coord-handover-q";

beforeEach(async () => {
  await seedCoordinationFixture();
  await insertMilestone(MILESTONE, p);
  await insertHandover(HANDOVER, p, { sending: x, receiving: y }, "offered");
  await insertHandover(HANDOVER_Q, q, { sending: y, receiving: z });
});

function holds(condition: GuardedRootCondition, actorId: string, subject: GuardedConditionSubject | string) {
  return conditionHolds(renderGuardedRootCondition(condition, actorId, subject));
}

const projectRow = (rowId: string): GuardedConditionSubject => ({ table: "project", rowId });
const milestoneRow: GuardedConditionSubject = { table: "milestone", rowId: MILESTONE };
const handoverRow = (rowId = HANDOVER): GuardedConditionSubject => ({ table: "handover", rowId });

function teamUpdate(actorId: string, projectId: string, delta: { add?: string[]; remove?: string[] }, next: string[]) {
  return runGuardedMutation(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: `teams-${actorId}-${projectId}-${next.join("-")}`,
    operation: "project.teams_changed",
    resourceTable: "project",
    resourceId: projectId,
    expectedVersion: 1,
    changes: {},
    children: [
      ...(delta.remove ?? []).map((teamId) => ({ kind: "delete" as const, table: "project_team" as const, where: { team_id: teamId } })),
      ...(delta.add ?? []).map((teamId) => ({ kind: "insert" as const, table: "project_team" as const, values: { team_id: teamId } })),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "actor_in_teams", teamIds: [...(delta.add ?? []), ...(delta.remove ?? [])] },
      { kind: "project_owner_in_teams", teamIds: next },
    ],
  });
}

async function projectTeams(projectId: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT team_id FROM project_team WHERE project_id = ? ORDER BY team_id")
    .bind(projectId)
    .all<{ team_id: string }>();
  return results.map((row) => row.team_id);
}

describe("project team sharing (`B03-L2-02`)", () => {
  it("refuses a Director removing another team's link with actor_in_teams, writing nothing", async () => {
    const result = await teamUpdate(director, p, { remove: [y] }, [x]);
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_in_teams" });
    expect(await projectTeams(p)).toEqual([x, y]);
    expect(await countRows("audit_event")).toBe(0);
  });

  it("lets a Director change only their own team's link", async () => {
    const result = await teamUpdate(director, p, { remove: [x] }, [y]);
    expect(result).toMatchObject({ ok: true, result: { resourceType: "project", version: 2 } });
    expect(await projectTeams(p)).toEqual([y]);
  });

  it("refuses dropping the accountable owner's last team with project_owner_in_teams", async () => {
    const result = await teamUpdate(owner, q, { remove: [y] }, [z]);
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "project_owner_in_teams" });
    expect(await projectTeams(q)).toEqual([y, z]);
    expect(await teamUpdate(owner, q, { remove: [z] }, [y])).toMatchObject({ ok: true });
    expect(await projectTeams(q)).toEqual([y]);
  });

  it("project_owner_in_teams holds for a workspace owner and fails for a suspended accountable owner", async () => {
    expect(await holds({ kind: "project_owner_in_teams", teamIds: [z] }, owner, projectRow(p))).toBe(true);
    expect(await holds({ kind: "project_owner_in_teams", teamIds: [y] }, owner, projectRow(q))).toBe(true);
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(cto).run();
    expect(await holds({ kind: "project_owner_in_teams", teamIds: [y] }, owner, projectRow(q))).toBe(false);
  });

  it("actor_in_teams on a project update holds for the owner and a member of every listed team", async () => {
    expect(await holds({ kind: "actor_in_teams", teamIds: [y, z] }, owner, projectRow(q))).toBe(true);
    expect(await holds({ kind: "actor_in_teams", teamIds: [y] }, cto, projectRow(q))).toBe(true);
    expect(await holds({ kind: "actor_in_teams", teamIds: [y, z] }, cto, projectRow(q))).toBe(false);
  });
});

describe("new coordination conditions in SQL", () => {
  it("project_owner_approval_satisfied: only the owner when the project requires owner approval", async () => {
    const condition: GuardedRootCondition = { kind: "project_owner_approval_satisfied" };
    expect(await holds(condition, director, projectRow(p))).toBe(true);
    await env.DB.prepare("UPDATE project SET requires_owner_approval = 1 WHERE id = ?").bind(p).run();
    expect(await holds(condition, director, projectRow(p))).toBe(false);
    expect(await holds(condition, cto, projectRow(p))).toBe(false);
    expect(await holds(condition, owner, projectRow(p))).toBe(true);
  });

  it("milestone_tasks_done: required non-canceled tasks done without an open required blocker", async () => {
    const condition: GuardedRootCondition = { kind: "milestone_tasks_done" };
    expect(await holds(condition, director, milestoneRow)).toBe(true);
    await linkMilestoneTask(MILESTONE, COORD_TASKS.t2);
    expect(await holds(condition, director, milestoneRow)).toBe(true);
    await linkMilestoneTask(MILESTONE, COORD_TASKS.t, false);
    expect(await holds(condition, director, milestoneRow)).toBe(true);
    await insertBlocker(COORD_TASKS.t2, "coord-blocker-required", { required: true });
    expect(await holds(condition, director, milestoneRow)).toBe(false);
    await env.DB.prepare("UPDATE blocker SET status = 'resolved', resolution_reason = 'Done', resolved_by_user_id = ?, resolved_at = '2026-12-21T09:30:00Z' WHERE id = 'coord-blocker-required'")
      .bind(staff)
      .run();
    expect(await holds(condition, director, milestoneRow)).toBe(true);
    await env.DB.prepare("UPDATE milestone_task SET required = 1 WHERE task_id = ?").bind(COORD_TASKS.t).run();
    expect(await holds(condition, director, milestoneRow)).toBe(false);
    await env.DB.prepare("UPDATE task SET status = 'canceled' WHERE id = ?").bind(COORD_TASKS.t).run();
    expect(await holds(condition, director, milestoneRow)).toBe(true);
    // An absent milestone never holds, like every stored-row condition.
    expect(await holds(condition, director, { table: "milestone", rowId: "absent" })).toBe(false);
  });

  it("milestone_in_statuses and handover_in_statuses read the stored row", async () => {
    expect(await holds({ kind: "milestone_in_statuses", statuses: ["active"] }, director, milestoneRow)).toBe(true);
    expect(await holds({ kind: "milestone_in_statuses", statuses: ["verified", "excluded"] }, director, milestoneRow)).toBe(false);
    expect(await holds({ kind: "handover_in_statuses", statuses: ["offered"] }, director, handoverRow())).toBe(true);
    expect(await holds({ kind: "handover_in_statuses", statuses: ["draft", "changes_requested"] }, director, handoverRow())).toBe(false);
    expect(await holds({ kind: "milestone_in_statuses", statuses: ["active"] }, director, { table: "milestone", rowId: "absent" })).toBe(false);
  });

  it("handover_receiver_eligible: the owner or an active Director/CTO of the receiving team", async () => {
    const condition: GuardedRootCondition = { kind: "handover_receiver_eligible" };
    expect(await holds(condition, cto, handoverRow())).toBe(true);
    expect(await holds(condition, owner, handoverRow())).toBe(true);
    expect(await holds(condition, director, handoverRow())).toBe(false);
    expect(await holds(condition, outsider, handoverRow())).toBe(false);
    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(y, staff).run();
    expect(await holds(condition, staff, handoverRow())).toBe(false);
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(cto).run();
    expect(await holds(condition, cto, handoverRow())).toBe(false);
  });

  it("handover_teams_participate: both teams participate, for a create and a stored handover", async () => {
    const condition: GuardedRootCondition = { kind: "handover_teams_participate" };
    const create = (receiving: string): GuardedConditionSubject => ({
      table: "handover",
      createValues: { project_id: p, sending_team_id: x, receiving_team_id: receiving },
    });
    expect(await holds(condition, director, create(y))).toBe(true);
    expect(await holds(condition, director, create(z))).toBe(false);
    expect(await holds(condition, director, handoverRow())).toBe(true);
    await env.DB.prepare("DELETE FROM project_team WHERE project_id = ? AND team_id = ?").bind(p, y).run();
    expect(await holds(condition, director, handoverRow())).toBe(false);
    expect(await holds(condition, director, create(y))).toBe(false);
  });

  it("actor_sees_handover follows the handover's project", async () => {
    const condition: GuardedRootCondition = { kind: "actor_sees_handover" };
    expect(await holds(condition, outsider, handoverRow(HANDOVER_Q))).toBe(true);
    expect(await holds(condition, director, handoverRow(HANDOVER_Q))).toBe(false);
    expect(await holds(condition, director, handoverRow())).toBe(true);
    expect(await holds(condition, suspended, handoverRow())).toBe(false);
    expect(await holds(condition, director, { table: "handover", createValues: { project_id: q } })).toBe(false);
    expect(await holds(condition, cto, { table: "handover", createValues: { project_id: q } })).toBe(true);
  });

  it("comment_assignable: a top-level comment on a task or a posted update in a writable project", async () => {
    await insertProjectUpdate("coord-update-draft", p, staff);
    await insertProjectUpdate("coord-update-posted", p, staff);
    await env.DB.prepare("UPDATE project_update SET status = 'posted', posted_at = '2026-12-21T09:30:00Z' WHERE id = 'coord-update-posted'").run();
    await insertTask("coord-task-closed", completed);
    await insertComment("c-task", { taskId: COORD_TASKS.t }, { projectId: p });
    await insertComment("c-reply", { taskId: COORD_TASKS.t }, { projectId: p, replyTo: "c-task" });
    await insertComment("c-draft", { updateId: "coord-update-draft" }, { projectId: p });
    await insertComment("c-posted", { updateId: "coord-update-posted" }, { projectId: p });
    await insertComment("c-closed", { taskId: "coord-task-closed" }, { projectId: completed });
    const create = (commentId: string): GuardedConditionSubject => ({
      table: "comment_assignment",
      createValues: { comment_id: commentId, assignee_user_id: staff },
    });
    const condition: GuardedRootCondition = { kind: "comment_assignable" };
    expect(await holds(condition, director, create("c-task"))).toBe(true);
    expect(await holds(condition, director, create("c-posted"))).toBe(true);
    expect(await holds(condition, director, create("c-reply"))).toBe(false);
    expect(await holds(condition, director, create("c-draft"))).toBe(false);
    expect(await holds(condition, director, create("c-closed"))).toBe(false);
    expect(await holds(condition, director, create("c-absent"))).toBe(false);
    // The project anchor of an assignment create is its comment's project.
    expect(await holds({ kind: "actor_sees_project" }, outsider, create("c-task"))).toBe(false);
    expect(await holds({ kind: "actor_sees_project" }, cto, create("c-task"))).toBe(true);
    expect(await holds({ kind: "eligible_task_member", userId: outsider }, director, create("c-task"))).toBe(false);
    expect(await holds({ kind: "eligible_task_member", userId: cto }, director, create("c-task"))).toBe(true);
  });

  it("anchors project_accepts_task_writes on a project, milestone and handover row", async () => {
    const condition: GuardedRootCondition = { kind: "project_accepts_task_writes" };
    expect(await holds(condition, owner, projectRow(p))).toBe(true);
    expect(await holds(condition, owner, projectRow(completed))).toBe(false);
    expect(await holds(condition, owner, milestoneRow)).toBe(true);
    expect(await holds(condition, owner, handoverRow())).toBe(true);
    await env.DB.prepare("UPDATE project SET lifecycle = 'canceled' WHERE id = ?").bind(p).run();
    expect(await holds(condition, owner, milestoneRow)).toBe(false);
    expect(await holds(condition, owner, handoverRow())).toBe(false);
  });
});

describe("composite steps carry their table", () => {
  const taskStep = {
    resourceTable: "task" as const,
    resourceId: COORD_TASKS.t,
    expectedVersion: 1,
    changes: { status: "in_review" as const },
    rootConditions: [{ kind: "task_in_statuses" as const, statuses: ["in_progress" as const] }],
  };

  it("rejects the whole composite on a false milestone step condition, naming the step", async () => {
    const result = await runGuardedComposite(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "composite-milestone",
      operation: "task.reopened",
      steps: [
        taskStep,
        {
          resourceTable: "milestone",
          resourceId: MILESTONE,
          expectedVersion: 1,
          changes: { status: "active" },
          rootConditions: [
            { kind: "actor_sees_project" },
            { kind: "milestone_in_statuses", statuses: ["verified"] },
          ],
        },
      ],
    });
    expect(result).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "milestone_in_statuses",
      stepIndex: 1,
    });
    expect(await countRows("task", "id = ? AND version = 1", COORD_TASKS.t)).toBe(1);
  });

  it("commits when every step condition holds", async () => {
    await env.DB.prepare("UPDATE milestone SET status = 'verified', verified_at = '2026-12-21T09:30:00Z', verified_by_user_id = ? WHERE id = ?")
      .bind(director, MILESTONE)
      .run();
    const result = await runGuardedComposite(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "composite-ok",
      operation: "task.reopened",
      steps: [
        { ...taskStep, rootConditions: [...taskStep.rootConditions, { kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }] },
        {
          resourceTable: "milestone",
          resourceId: MILESTONE,
          expectedVersion: 1,
          changes: { status: "active", verified_at: null, verified_by_user_id: null },
          rootConditions: [{ kind: "actor_sees_project" }, { kind: "milestone_in_statuses", statuses: ["verified"] }],
        },
      ],
    });
    expect(result).toMatchObject({ ok: true, result: { steps: [{ version: 2 }, { version: 2 }] } });
  });

  it("reports a hidden step before an earlier step's failed condition", async () => {
    const result = await runGuardedComposite(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "composite-hidden",
      operation: "task.reopened",
      steps: [
        {
          resourceTable: "milestone",
          resourceId: MILESTONE,
          expectedVersion: 1,
          changes: { status: "active" },
          rootConditions: [{ kind: "milestone_in_statuses", statuses: ["verified"] }],
        },
        {
          resourceTable: "task",
          resourceId: COORD_TASKS.q,
          expectedVersion: 99,
          changes: { status: "in_review" },
          rootConditions: [{ kind: "actor_sees_project" }],
        },
      ],
    });
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project", stepIndex: 1 });
  });

  it("rejects a condition kind that is not allowlisted for the table and shape", async () => {
    const wrongTable = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "wrong-table",
      operation: "milestone.updated",
      resourceTable: "milestone",
      resourceId: MILESTONE,
      expectedVersion: 1,
      changes: { name: "Renamed" },
      rootConditions: [{ kind: "handover_receiver_eligible" }],
    });
    expect(wrongTable).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    const wrongStatus = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "wrong-status",
      operation: "milestone.updated",
      resourceTable: "milestone",
      resourceId: MILESTONE,
      expectedVersion: 1,
      changes: { name: "Renamed" },
      rootConditions: [{ kind: "milestone_in_statuses", statuses: ["done" as "active"] }],
    });
    expect(wrongStatus).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].statuses" }],
    });
  });

  it("reports a hidden handover as actor_sees_handover before its version (AC-14)", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "hidden-handover",
      operation: "handover.offered",
      resourceTable: "handover",
      resourceId: HANDOVER_Q,
      expectedVersion: 7,
      changes: { title: "Probe" },
      rootConditions: [{ kind: "handover_in_statuses", statuses: ["draft"] }, { kind: "actor_sees_handover" }],
    });
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_handover" });
  });
});

const NOW = "2026-12-21T09:30:00Z";
const ASSIGNMENT = "coord-assignment-a";

async function insertCommentAssignment(): Promise<void> {
  await insertComment("c-assigned", { taskId: COORD_TASKS.t }, { projectId: p });
  await env.DB.prepare(
    `INSERT INTO comment_assignment (id, comment_id, project_id, assignee_user_id, assigned_by_user_id)
     VALUES (?, 'c-assigned', ?, ?, ?)`,
  )
    .bind(ASSIGNMENT, p, staff, director)
    .run();
}

async function ledgerRows(): Promise<{ audit: number; receipts: number }> {
  return { audit: await countRows("audit_event"), receipts: await countRows("mutation_receipt") };
}

describe("guarded rejections over stored coordination rows", () => {
  it("comment_assignable on a stored assignment holds while its project is writable", async () => {
    await insertCommentAssignment();
    const condition: GuardedRootCondition = { kind: "comment_assignable" };
    const assignmentRow: GuardedConditionSubject = { table: "comment_assignment", rowId: ASSIGNMENT };
    expect(await holds(condition, director, assignmentRow)).toBe(true);
    expect(await holds(condition, director, { table: "comment_assignment", rowId: "absent" })).toBe(false);
    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(p).run();
    expect(await holds(condition, director, assignmentRow)).toBe(false);
    await env.DB.prepare("UPDATE project SET lifecycle = 'canceled' WHERE id = ?").bind(p).run();
    expect(await holds(condition, director, assignmentRow)).toBe(false);
  });

  it("refuses acknowledging an assignment in a closed project with comment_assignable, writing nothing", async () => {
    await insertCommentAssignment();
    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(p).run();
    const result = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "assignment-closed",
      operation: "comment_assignment.acknowledged",
      resourceTable: "comment_assignment",
      resourceId: ASSIGNMENT,
      expectedVersion: 1,
      changes: { status: "acknowledged", acknowledged_at: NOW },
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "comment_assignable" }],
    });
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "comment_assignable" });
    expect(await countRows("comment_assignment", "id = ? AND version = 1 AND status = 'open'", ASSIGNMENT)).toBe(1);
    expect(await ledgerRows()).toEqual({ audit: 0, receipts: 0 });
  });

  it("refuses verifying a milestone with an incomplete or blocked required task (milestone_tasks_done)", async () => {
    await linkMilestoneTask(MILESTONE, COORD_TASKS.t);
    const verify = (key: string) =>
      runGuardedMutation(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: key,
        operation: "milestone.verified",
        resourceTable: "milestone",
        resourceId: MILESTONE,
        expectedVersion: 1,
        changes: { status: "verified", verified_at: NOW, verified_by_user_id: director },
        rootConditions: [
          { kind: "actor_sees_project" },
          { kind: "milestone_in_statuses", statuses: ["active"] },
          { kind: "milestone_tasks_done" },
        ],
      });
    const rejected = { ok: false, code: "PRECONDITION_FAILED", condition: "milestone_tasks_done" };
    // Task T is required and still in progress.
    expect(await verify("verify-incomplete")).toEqual(rejected);
    // Task T is done but has an open required blocker.
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(COORD_TASKS.t).run();
    await insertBlocker(COORD_TASKS.t, "coord-blocker-open", { required: true });
    expect(await verify("verify-blocked")).toEqual(rejected);
    expect(await countRows("milestone", "id = ? AND version = 1 AND status = 'active'", MILESTONE)).toBe(1);
    expect(await ledgerRows()).toEqual({ audit: 0, receipts: 0 });
  });

  it("refuses an offered handover update outside the listed statuses with handover_in_statuses", async () => {
    const result = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "handover-wrong-status",
      operation: "handover.updated",
      resourceTable: "handover",
      resourceId: HANDOVER,
      expectedVersion: 1,
      changes: { title: "Probe", title_normalized: "probe" },
      rootConditions: [{ kind: "actor_sees_handover" }, { kind: "handover_in_statuses", statuses: ["draft", "changes_requested"] }],
    });
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "handover_in_statuses" });
    expect(await countRows("handover", "id = ? AND version = 1 AND title = ?", HANDOVER, `Handover ${HANDOVER}`)).toBe(1);
    expect(await ledgerRows()).toEqual({ audit: 0, receipts: 0 });
  });
});
