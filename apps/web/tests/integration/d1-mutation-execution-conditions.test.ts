import { env } from "cloudflare:workers";
import { isReadyEvidence } from "@dotteam/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { readGuardedMutationState } from "../../src/db/guarded-mutation-batch";
import {
  MAX_ELIGIBLE_TASK_MEMBERS,
  renderGuardedRootCondition,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import { notificationChildren } from "../../src/lib/execution/notifications";
import { taskActivityChild } from "../../src/lib/execution/task-activity";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  EXEC_NOW,
  EXEC_PROJECTS,
  EXEC_TASKS,
  EXEC_TEAMS,
  EXEC_USERS,
  countExecutionRows,
  insertBlocker,
  insertChecklistItem,
  insertFileEvidence,
  insertProjectUpdate,
  insertTask,
  insertUrlEvidence,
  readTaskRow,
  removeTeamMember,
  seedExecutionFixture,
  setRowColumn,
  tombstoneFile,
  withdrawEvidence,
} from "../helpers/db-mutation-execution-fixture";

// TASK-057 daily-execution root conditions: each one is rendered by the
// guard, ANDed into the root write's SQL and re-checked after a rejection,
// so a fact that stops holding between the pre-check and the batch writes
// nothing and answers PRECONDITION_FAILED { condition }.

const { owner, director, staff, reviewer, teammate, cto, outsider, suspended } = EXEC_USERS;
const T = EXEC_TASKS.t;
const TASK_T: GuardedConditionSubject = { table: "task", rowId: T };

async function holds(
  condition: GuardedRootCondition,
  actorId: string,
  subject: GuardedConditionSubject,
): Promise<boolean> {
  const rendered = renderGuardedRootCondition(condition, actorId, subject);
  const row = await env.DB.prepare(`SELECT ${rendered.sql} AS holds`)
    .bind(...rendered.params)
    .first<{ holds: number }>();
  return row?.holds === 1;
}

function submitCommand(overrides: Partial<GuardedMutationCommand<"task">> = {}): GuardedMutationCommand<"task"> {
  return {
    actorId: staff,
    transport: "web",
    idempotencyKey: "submit-1",
    operation: "task.submitted_for_review",
    resourceTable: "task",
    resourceId: T,
    expectedVersion: 1,
    changes: { status: "in_review", status_changed_at: EXEC_NOW },
    children: [
      taskActivityChild({ kind: "status_changed", fromStatus: "in_progress", toStatus: "in_review" }),
      ...notificationChildren("task", { actorId: staff, kind: "review_requested", recipientUserIds: [reviewer] }),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "project_accepts_task_writes" },
      { kind: "task_in_statuses", statuses: ["in_progress"] },
      { kind: "task_has_ready_evidence" },
    ],
    ...overrides,
  };
}

function acceptCommand(overrides: Partial<GuardedMutationCommand<"task">> = {}): GuardedMutationCommand<"task"> {
  return {
    actorId: reviewer,
    transport: "web",
    idempotencyKey: "accept-1",
    operation: "task.accepted",
    resourceTable: "task",
    resourceId: T,
    expectedVersion: 1,
    changes: { status: "done", status_changed_at: EXEC_NOW },
    children: [
      taskActivityChild({ kind: "status_changed", fromStatus: "in_review", toStatus: "done" }),
      ...notificationChildren("task", { actorId: reviewer, kind: "task_accepted", recipientUserIds: [staff] }),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "task_in_statuses", statuses: ["in_review"] },
      { kind: "task_criteria_satisfied" },
      { kind: "task_no_open_required_blocker" },
    ],
    ...overrides,
  };
}

function assignCommand(assigneeUserId: string): GuardedMutationCommand<"task"> {
  return {
    actorId: director,
    transport: "web",
    idempotencyKey: `assign-${assigneeUserId}`,
    operation: "task.assigned",
    resourceTable: "task",
    resourceId: T,
    expectedVersion: 1,
    changes: { assignee_user_id: assigneeUserId },
    children: [
      taskActivityChild({ kind: "assigned" }),
      ...notificationChildren("task", { actorId: director, kind: "task_assigned", recipientUserIds: [assigneeUserId] }),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "project_accepts_task_writes" },
      { kind: "eligible_task_member", userId: assigneeUserId },
    ],
  };
}

function checklistCreate(overrides: Partial<GuardedCreateCommand<"task_checklist_item">> = {}) {
  const command: GuardedCreateCommand<"task_checklist_item"> = {
    actorId: director,
    transport: "web",
    idempotencyKey: "checklist-1",
    operation: "task.checklist_item_added",
    resourceTable: "task_checklist_item",
    values: { task_id: T, label: "Synthetic criterion", required: 1, position: 0 },
    children: [taskActivityChild({ kind: "checklist_changed" })],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "project_accepts_task_writes" },
      { kind: "task_in_statuses", statuses: ["backlog", "ready", "in_progress"] },
    ],
    ...overrides,
  };
  return command;
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

function expectReady(prepared: PreparedGuardedMutation) {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready command, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

let baseline: Awaited<ReturnType<typeof countExecutionRows>>;

async function expectNothingWritten(): Promise<void> {
  expect(await countExecutionRows()).toEqual(baseline);
  expect(await readTaskRow(T)).toMatchObject({ version: 1, last_mutation_id: null });
}

beforeEach(async () => {
  await seedExecutionFixture();
  baseline = await countExecutionRows();
});

describe("actor_sees_project in SQL (the TASK-050 predicate)", () => {
  it.each([
    ["the owner", owner, true],
    ["a member of a participating team", director, true],
    ["another team's member", outsider, false],
    ["a suspended member of the team", suspended, false],
    ["an unknown user", "exec-user-unknown", false],
  ])("holds for %s: %s", async (_label, actorId, expected) => {
    expect(await holds({ kind: "actor_sees_project" }, actorId, TASK_T)).toBe(expected);
  });

  it("holds for the accountable owner outside every participating team", async () => {
    await removeTeamMember(EXEC_TEAMS.y, cto);

    expect(await holds({ kind: "actor_sees_project" }, cto, { table: "task", rowId: EXEC_TASKS.q })).toBe(true);
    expect(await holds({ kind: "actor_sees_project" }, director, { table: "task", rowId: EXEC_TASKS.q })).toBe(false);
  });

  it("never holds for an absent task, so hidden and absent look the same", async () => {
    expect(await holds({ kind: "actor_sees_project" }, owner, { table: "task", rowId: "exec-task-absent" })).toBe(false);
  });

  it("resolves a checklist item, evidence or blocker row through its task", async () => {
    await insertChecklistItem(T, "item-1");
    await insertUrlEvidence(T, "evidence-1");
    await insertBlocker(T, "blocker-1");
    for (const subject of [
      { table: "task_checklist_item", rowId: "item-1" },
      { table: "task_evidence", rowId: "evidence-1" },
      { table: "blocker", rowId: "blocker-1" },
    ] as const) {
      expect(await holds({ kind: "actor_sees_project" }, staff, subject)).toBe(true);
      expect(await holds({ kind: "actor_sees_project" }, outsider, subject)).toBe(false);
    }
  });

  it("resolves a create through its task, its update or its own project", async () => {
    await insertProjectUpdate("update-1", EXEC_PROJECTS.p, staff);
    const subjects: GuardedConditionSubject[] = [
      { table: "task", createValues: { project_id: EXEC_PROJECTS.p } },
      { table: "task_evidence", createValues: { task_id: T } },
      { table: "blocker", createValues: { task_id: T } },
      { table: "comment", createValues: { task_id: T, project_update_id: null } },
      { table: "comment", createValues: { task_id: null, project_update_id: "update-1" } },
      { table: "project_update", createValues: { project_id: EXEC_PROJECTS.p } },
    ];
    for (const subject of subjects) {
      expect(await holds({ kind: "actor_sees_project" }, staff, subject)).toBe(true);
      expect(await holds({ kind: "actor_sees_project" }, outsider, subject)).toBe(false);
    }
  });

  it("refuses an update by another team's member with nothing written, even with a stale version (AC-14)", async () => {
    const hidden = await runGuardedMutation(env.DB, submitCommand({ actorId: outsider, expectedVersion: 99, children: [] }));
    const absent = await runGuardedMutation(
      env.DB,
      submitCommand({ actorId: outsider, resourceId: "exec-task-absent", expectedVersion: 99, children: [] }),
    );

    expect(hidden).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
    expect(absent).toEqual(hidden);
    await expectNothingWritten();
  });
});

describe("project_accepts_task_writes in SQL (B02-L2-05)", () => {
  it.each([
    ["draft", true],
    ["active", true],
    ["on_hold", true],
    ["completed", false],
    ["canceled", false],
  ])("holds on a %s project: %s", async (lifecycle, expected) => {
    await setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", lifecycle);
    await insertBlocker(T, "blocker-1");

    expect(await holds({ kind: "project_accepts_task_writes" }, director, TASK_T)).toBe(expected);
    expect(await holds({ kind: "project_accepts_task_writes" }, director, { table: "blocker", rowId: "blocker-1" })).toBe(
      expected,
    );
  });

  it("refuses a checklist item on a completed project's task with nothing written", async () => {
    await insertTask("exec-task-closed", EXEC_PROJECTS.completed, { status: "in_progress" });
    baseline = await countExecutionRows();

    const result = await runGuardedCreate(
      env.DB,
      checklistCreate({ values: { task_id: "exec-task-closed", label: "Late criterion", required: 1, position: 0 } }),
    );

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "project_accepts_task_writes" });
    expect(await countExecutionRows()).toEqual(baseline);
  });
});

describe("task_in_statuses in SQL", () => {
  it("holds only for a listed status and resolves a row through its task", async () => {
    await insertChecklistItem(T, "item-1");

    expect(await holds({ kind: "task_in_statuses", statuses: ["in_progress"] }, director, TASK_T)).toBe(true);
    expect(await holds({ kind: "task_in_statuses", statuses: ["backlog", "done"] }, director, TASK_T)).toBe(false);
    expect(
      await holds({ kind: "task_in_statuses", statuses: ["in_progress"] }, director, {
        table: "task_checklist_item",
        rowId: "item-1",
      }),
    ).toBe(true);
  });

  it("never holds for a non-string status smuggled past validation", async () => {
    const condition = { kind: "task_in_statuses", statuses: [null] } as unknown as GuardedRootCondition;

    expect(await holds(condition, director, TASK_T)).toBe(false);
  });

  it("refuses a blocker on a done task with nothing written", async () => {
    await setRowColumn("task", T, "status", "done");

    const result = await runGuardedCreate(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "blocker-1",
      operation: "blocker.raised",
      resourceTable: "blocker",
      values: {
        task_id: T,
        owner_user_id: staff,
        impact: "Synthetic impact",
        next_action: "Synthetic next action",
        follow_up_date: "2026-12-31",
      },
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "task_in_statuses", statuses: ["backlog", "ready", "in_progress", "in_review"] },
      ],
    });

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_in_statuses" });
    expect(await countExecutionRows()).toEqual(baseline);
  });
});

describe("eligible_task_member in SQL", () => {
  it.each([
    ["a member of a participating team", staff, true],
    ["the owner in no team", owner, true],
    ["another team's member", outsider, false],
    ["a suspended member of the team", suspended, false],
    ["an unknown user", "exec-user-unknown", false],
  ])("holds for %s: %s", async (_label, userId, expected) => {
    expect(await holds({ kind: "eligible_task_member", userId }, director, TASK_T)).toBe(expected);
  });

  it("assigns an eligible member and refuses another team's member, naming the user", async () => {
    expectSuccess(await runGuardedMutation(env.DB, assignCommand(teammate)));
    await seedExecutionFixture();
    baseline = await countExecutionRows();

    const result = await runGuardedMutation(env.DB, assignCommand(outsider));

    expect(result).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_task_member",
      userId: outsider,
    });
    await expectNothingWritten();
  });

  it("reports the first ineligible of several members", async () => {
    const command = assignCommand(staff);
    const result = await runGuardedMutation(env.DB, {
      ...command,
      changes: { assignee_user_id: staff, reviewer_user_id: outsider },
      rootConditions: [
        ...(command.rootConditions ?? []),
        { kind: "eligible_task_member", userId: outsider },
      ],
    });

    expect(result).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_task_member",
      userId: outsider,
    });
    await expectNothingWritten();
  });
});

describe("task_has_ready_evidence URL rule matches isReadyEvidence", () => {
  it.each([
    ["https://example.test/pull/1", true],
    ["HTTPS://example.test", true],
    ["https://example.test/path?x=a@b", true],
    ["https://example.test#a@b", true],
    ["https://example.test:8443/x", true],
    ["https://user@example.test/x", false],
    ["https://user:pw@example.test", false],
    ["http://@example.test", false],
    ["https://example.test/a\u00a0b", false],
    ["https://example.test/a\u2028b", false],
    ["https://example.test/a\u3000b", false],
    ["https://example.test/a\ufeffb", false],
    ["https://example.test/a\tb", false],
    ["https://", false],
    ["https:///path", false],
    ["mailto:a@example.test", false],
  ])("%s → %s in SQL and in packages/shared", async (url, ready) => {
    await insertUrlEvidence(T, "e-1", { url });
    expect(isReadyEvidence({ kind: "external_url", url })).toBe(ready);
    expect(await holds({ kind: "task_has_ready_evidence" }, staff, TASK_T)).toBe(ready);
  });
});

describe("task_has_ready_evidence in SQL (isReadyEvidence)", () => {
  it.each([
    ["no evidence", async () => undefined, false],
    ["a live https URL", () => insertUrlEvidence(T, "e-1"), true],
    ["a live http URL in upper case", () => insertUrlEvidence(T, "e-1", { url: "HTTP://example.test/x" }), true],
    ["a non-http URL", () => insertUrlEvidence(T, "e-1", { url: "ftp://example.test/x" }), false],
    ["a bare https scheme with no host", () => insertUrlEvidence(T, "e-1", { url: "https://" }), false],
    ["an https URL with an empty host", () => insertUrlEvidence(T, "e-1", { url: "https:///path" }), false],
    ["an https URL with whitespace", () => insertUrlEvidence(T, "e-1", { url: "https://example.test/a b" }), false],
    ["only a withdrawn URL", () => insertUrlEvidence(T, "e-1", { withdrawn: true }), false],
    ["a live file", () => insertFileEvidence(T, "e-1"), true],
    ["only a withdrawn file", () => insertFileEvidence(T, "e-1", { withdrawn: true }), false],
    ["only a tombstoned file", () => insertFileEvidence(T, "e-1", { tombstoned: true }), false],
    [
      "required checklist items, all complete",
      async () => {
        await insertChecklistItem(T, "i-1", { required: true, completed: true });
        await insertChecklistItem(T, "i-2", { required: true, completed: true });
        await insertChecklistItem(T, "i-3", { required: false });
      },
      true,
    ],
    [
      "required checklist items, one incomplete",
      async () => {
        await insertChecklistItem(T, "i-1", { required: true, completed: true });
        await insertChecklistItem(T, "i-2", { required: true });
      },
      false,
    ],
    ["only complete optional checklist items", () => insertChecklistItem(T, "i-1", { completed: true }), false],
    ["evidence on another task only", () => insertUrlEvidence(EXEC_TASKS.q, "e-1"), false],
  ])("with %s: %s", async (_label, setup, expected) => {
    await setup();

    expect(await holds({ kind: "task_has_ready_evidence" }, staff, TASK_T)).toBe(expected);
    const result = await runGuardedMutation(env.DB, submitCommand());
    if (expected) {
      expectSuccess(result);
      expect(await readTaskRow(T)).toMatchObject({ status: "in_review", version: 2 });
    } else {
      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_has_ready_evidence" });
      expect(await readTaskRow(T)).toMatchObject({ status: "in_progress", version: 1 });
    }
  });
});

describe("task_criteria_satisfied and task_no_open_required_blocker in SQL", () => {
  beforeEach(async () => {
    await setRowColumn("task", T, "status", "in_review");
  });

  it.each([
    ["no checklist item", async () => undefined, true],
    ["a complete required item", () => insertChecklistItem(T, "i-1", { required: true, completed: true }), true],
    ["an incomplete optional item", () => insertChecklistItem(T, "i-1"), true],
    ["an incomplete required item", () => insertChecklistItem(T, "i-1", { required: true }), false],
  ])("task_criteria_satisfied with %s: %s", async (_label, setup, expected) => {
    await setup();

    expect(await holds({ kind: "task_criteria_satisfied" }, reviewer, TASK_T)).toBe(expected);
  });

  it.each([
    ["no blocker", async () => undefined, true],
    ["an open optional blocker", () => insertBlocker(T, "b-1"), true],
    ["a resolved required blocker", () => insertBlocker(T, "b-1", { required: true, status: "resolved" }), true],
    ["an open required blocker", () => insertBlocker(T, "b-1", { required: true }), false],
    ["a mitigating critical blocker", () => insertBlocker(T, "b-1", { critical: true, status: "mitigating" }), false],
    ["a required blocker on another task", () => insertBlocker(EXEC_TASKS.q, "b-1", { required: true }), true],
  ])("task_no_open_required_blocker with %s: %s", async (_label, setup, expected) => {
    await setup();

    expect(await holds({ kind: "task_no_open_required_blocker" }, reviewer, TASK_T)).toBe(expected);
    const result = await runGuardedMutation(env.DB, acceptCommand());
    if (expected) {
      expectSuccess(result);
      expect(await readTaskRow(T)).toMatchObject({ status: "done", version: 2 });
    } else {
      expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_no_open_required_blocker" });
      expect(await readTaskRow(T)).toMatchObject({ status: "in_review", version: 1 });
    }
  });

  it("refuses an accept with an incomplete required item with nothing written", async () => {
    await insertChecklistItem(T, "i-1", { required: true });
    baseline = await countExecutionRows();

    const result = await runGuardedMutation(env.DB, acceptCommand());

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_criteria_satisfied" });
    await expectNothingWritten();
  });

  it("never holds a task gate for an absent task", async () => {
    const absent: GuardedConditionSubject = { table: "task", rowId: "exec-task-absent" };

    expect(await holds({ kind: "task_criteria_satisfied" }, reviewer, absent)).toBe(false);
    expect(await holds({ kind: "task_no_open_required_blocker" }, reviewer, absent)).toBe(false);
  });
});

describe("races between the pre-check and the guarded batch", () => {
  async function raceUpdate(
    command: GuardedMutationCommand<"task">,
    concurrent: () => Promise<void>,
  ): Promise<GuardedMutationResult> {
    const commit = expectReady(await prepareGuardedMutation(env.DB, command));
    await concurrent();
    baseline = await countExecutionRows();
    return commit();
  }

  it("writes nothing when an evidence withdrawal lands before a submit", async () => {
    await insertUrlEvidence(T, "e-1");

    const result = await raceUpdate(submitCommand(), () => withdrawEvidence("e-1"));

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_has_ready_evidence" });
    await expectNothingWritten();
    expect(baseline).toMatchObject({
      audit_event: 0,
      mutation_receipt: 0,
      outbox_event: 0,
      task_activity: 0,
      notification: 0,
    });
  });

  it("writes nothing when the only evidence file is tombstoned before a submit", async () => {
    await insertFileEvidence(T, "e-1");

    const result = await raceUpdate(submitCommand(), () => tombstoneFile("e-1-file"));

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_has_ready_evidence" });
    await expectNothingWritten();
  });

  it("writes nothing when a required blocker lands before an accept", async () => {
    await setRowColumn("task", T, "status", "in_review");

    const result = await raceUpdate(acceptCommand(), () => insertBlocker(T, "b-1", { required: true }));

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_no_open_required_blocker" });
    await expectNothingWritten();
    expect(baseline).toMatchObject({
      audit_event: 0,
      mutation_receipt: 0,
      outbox_event: 0,
      task_activity: 0,
      notification: 0,
    });
  });

  it("writes nothing when a required checklist item lands before an accept", async () => {
    await setRowColumn("task", T, "status", "in_review");

    const result = await raceUpdate(acceptCommand(), () => insertChecklistItem(T, "i-1", { required: true }));

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_criteria_satisfied" });
    await expectNothingWritten();
  });

  it("refuses eligible_task_member when the assignee leaves the team before the batch", async () => {
    const result = await raceUpdate(assignCommand(teammate), () => removeTeamMember(EXEC_TEAMS.x, teammate));

    expect(result).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_task_member",
      userId: teammate,
    });
    await expectNothingWritten();
  });

  it("refuses actor_sees_project when the actor leaves the team before the batch", async () => {
    const result = await raceUpdate(assignCommand(teammate), () => removeTeamMember(EXEC_TEAMS.x, director));

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
    await expectNothingWritten();
  });

  it("refuses project_accepts_task_writes when the project completes before the batch", async () => {
    const result = await raceUpdate(assignCommand(teammate), () =>
      setRowColumn("project", EXEC_PROJECTS.p, "lifecycle", "completed"),
    );

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "project_accepts_task_writes" });
    await expectNothingWritten();
  });

  it("refuses task_in_statuses on a checklist create when the task moves on before the batch", async () => {
    const commit = expectReady(await prepareGuardedCreate(env.DB, checklistCreate()));
    await setRowColumn("task", T, "status", "in_review");

    const result = await commit();

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "task_in_statuses" });
    expect(await countExecutionRows()).toEqual(baseline);
  });

  it("refuses actor_sees_project without leaking a concurrent version bump when the actor leaves the team", async () => {
    const result = await raceUpdate(assignCommand(teammate), async () => {
      await removeTeamMember(EXEC_TEAMS.x, director);
      await env.DB.prepare("UPDATE task SET version = version + 1 WHERE id = ?").bind(T).run();
    });

    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
    expect(await countExecutionRows()).toEqual(baseline);
  });

  it("reports VERSION_CONFLICT before a condition when a concurrent writer bumped the task", async () => {
    await insertUrlEvidence(T, "e-1");

    const result = await raceUpdate(submitCommand(), async () => {
      await withdrawEvidence("e-1");
      await env.DB.prepare("UPDATE task SET version = version + 1 WHERE id = ?").bind(T).run();
    });

    expect(result).toEqual({ ok: false, code: "VERSION_CONFLICT", currentVersion: 2 });
  });
});

describe("daily-execution condition validation", () => {
  it("refuses a task gate on a table or shape that does not allow it", async () => {
    await insertBlocker(T, "b-1");

    const result = await runGuardedMutation(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "blocker-update",
      operation: "blocker.updated",
      resourceTable: "blocker",
      resourceId: "b-1",
      expectedVersion: 1,
      changes: { status: "mitigating" },
      rootConditions: [{ kind: "task_has_ready_evidence" }],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].kind", message: "is not allowed on blocker" }],
    });
  });

  it("refuses a task condition on a daily check-in, which has no project", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "checkin-1",
      operation: "checkin.saved",
      resourceTable: "daily_checkin",
      values: { wib_date: "2026-12-21" },
      rootConditions: [{ kind: "actor_sees_project" }],
    });

    expect(result).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
  });

  it("lets eligible_task_member repeat for distinct users only, up to the mention limit", async () => {
    const repeated = await runGuardedMutation(env.DB, {
      ...assignCommand(staff),
      rootConditions: [
        { kind: "eligible_task_member", userId: staff },
        { kind: "eligible_task_member", userId: staff },
      ],
    });
    expect(repeated).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[1].kind", message: "repeats an earlier condition" }],
    });

    const tooMany = await runGuardedMutation(env.DB, {
      ...assignCommand(staff),
      rootConditions: Array.from({ length: MAX_ELIGIBLE_TASK_MEMBERS + 1 }, (_, index) => ({
        kind: "eligible_task_member" as const,
        userId: `exec-user-${index}`,
      })),
    });
    expect(tooMany).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [
        { field: `rootConditions[${MAX_ELIGIBLE_TASK_MEMBERS}].kind`, message: "must name at most 20 members" },
      ],
    });
  });

  it.each([
    ["an empty list", []],
    ["an unknown status", ["blocked"]],
    ["a repeated status", ["done", "done"]],
  ])("refuses task_in_statuses with %s", async (_label, statuses) => {
    const result = await runGuardedMutation(env.DB, {
      ...assignCommand(staff),
      rootConditions: [{ kind: "task_in_statuses", statuses } as unknown as GuardedRootCondition],
    });

    expect(result).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "rootConditions[0].statuses" }],
    });
  });

  it("refuses a non-composite daily-execution condition on a composite step", async () => {
    const result = await runGuardedComposite(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "composite-1",
      operation: "task.bulk",
      steps: [
        {
          resourceTable: "task",
          resourceId: T,
          expectedVersion: 1,
          changes: { priority: 1 },
          rootConditions: [{ kind: "task_has_ready_evidence" }],
        },
      ],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "steps[0].rootConditions[0].kind", message: "is not allowed on task" }],
    });
  });

  it("throws before any SQL when a task condition is rendered or re-read without its table", async () => {
    expect(() => renderGuardedRootCondition({ kind: "actor_sees_project" }, director, T)).toThrow(TypeError);
    expect(() => renderGuardedRootCondition({ kind: "task_has_ready_evidence" }, director)).toThrow(TypeError);
    expect(() =>
      renderGuardedRootCondition({ kind: "task_has_ready_evidence" }, director, {
        table: "comment",
        createValues: {},
      }),
    ).toThrow(TypeError);
    await expect(
      readGuardedMutationState(env.DB, {
        actorId: director,
        idempotencyKey: "read-only",
        resources: [],
        rootConditions: [{ kind: "actor_sees_project" }],
        rootResourceId: T,
      }),
    ).rejects.toThrow(TypeError);
  });
});
