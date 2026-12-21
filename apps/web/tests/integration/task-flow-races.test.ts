import { TASK_FLOW_REJECTION_REASONS } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertFileEvidence, insertSyntheticFileRows } from "../helpers/files-evidence";
import { PROJECT_USERS } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import {
  countFlowLedger,
  insertChecklistItems,
  insertOpenBlocker,
  insertUrlEvidence,
  readFlowActivity,
  readFlowNotifications,
  readFlowTask,
  tombstoneFlowFile,
  transitionAs,
} from "../helpers/task-flow-fixture";
import { createDb } from "../../src/db/client";
import {
  prepareCreateChecklistItem,
  prepareDeleteChecklistItem,
  prepareUpdateChecklistItem,
} from "../../src/lib/tasks/task-checklist";
import { prepareAddTaskEvidence, prepareWithdrawTaskEvidence } from "../../src/lib/tasks/task-evidence";
import { prepareTransitionTask, readTransitionGates } from "../../src/lib/tasks/task-transition";
import type { PreparedTaskFlowCommand, TaskFlowOutcome } from "../../src/lib/tasks/task-flow-command";

// TASK-063 transition races (AC-INT-04, DEC-022): the gates `transitionTask`
// passed on the read are re-checked in the SQL of the guarded task update, so
// a change landing between the checks and the write makes the write a no-op
// (no status, activity, notification, audit, receipt or outbox row).

const T = "task-flow-race-1";

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
});

function seed(overrides: Partial<SeededTask> = {}): Promise<void> {
  return insertTasks([
    {
      id: T,
      projectId: TASK_PROJECTS.x,
      status: "in_progress",
      assigneeUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
      ...overrides,
    },
  ]);
}

function prepare(actorId: string, to: string, idempotencyKey: string): Promise<PreparedTaskFlowCommand> {
  return prepareTransitionTask(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey,
    bodyText: JSON.stringify({ to, expectedVersion: 1 }),
    taskId: T,
  });
}

async function commit(prepared: PreparedTaskFlowCommand): Promise<TaskFlowOutcome> {
  expect(prepared.status).toBe("ready");
  return prepared.status === "ready" ? prepared.commit() : prepared.outcome;
}

describe("simultaneous accepts", () => {
  it("gives one done and one 409", async () => {
    await seed({ status: "in_review" });
    const responses = await Promise.all([
      transitionAs(fixture.directorX, T, { to: "done", expectedVersion: 1 }, "accept-a"),
      transitionAs(fixture.owner, T, { to: "done", expectedVersion: 1 }, "accept-b"),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const conflict = responses.find((response) => response.status === 409);
    expect(((await conflict?.json()) as { error: string }).error).toBe("VERSION_CONFLICT");
    expect(await readFlowTask(T)).toMatchObject({ status: "done", version: 2 });
    expect((await readFlowActivity(T)).filter((row) => row.to_status === "done")).toHaveLength(1);
    expect((await readFlowNotifications(T)).map((row) => row.kind)).toEqual(["task_accepted"]);
    expect(await countFlowLedger()).toMatchObject({ auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
  });

  it("gives one done and one 409 when both checks pass before either write", async () => {
    await seed({ status: "in_review" });
    const first = await prepare(TASK_USERS.directorX, "done", "accept-c");
    const second = await prepare(fixture.owner.userId, "done", "accept-d");
    expect(await commit(first)).toMatchObject({ ok: true, version: 2 });
    expect(await commit(second)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect((await readFlowNotifications(T)).map((row) => row.kind)).toEqual(["task_accepted"]);
  });
});

describe("submit after the checks", () => {
  it("writes nothing when the only evidence is withdrawn concurrently", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    const prepared = await prepare(TASK_USERS.staffX, "in_review", "submit-race-1");
    await env.DB.prepare(
      `UPDATE task_evidence SET withdrawn_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), withdrawn_by_user_id = ?,
         version = version + 1 WHERE id = ?`,
    )
      .bind(TASK_USERS.staffX, evidenceId)
      .run();
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: TASK_FLOW_REJECTION_REASONS.evidenceRequired,
    });
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_progress", version: 1 });
    expect(await readFlowActivity(T)).toEqual([]);
  });

  it("writes nothing when the only evidence file is tombstoned concurrently", async () => {
    await seed();
    const revisionId = await insertSyntheticFileRows("task-flow-race-file", TASK_USERS.staffX);
    await insertFileEvidence({ taskId: T, fileRevisionId: revisionId, addedByUserId: TASK_USERS.staffX });
    const prepared = await prepare(TASK_USERS.staffX, "in_review", "submit-race-2");
    await tombstoneFlowFile("task-flow-race-file", TASK_USERS.staffX);
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toMatchObject({ code: "TRANSITION_REJECTED", reason: "EVIDENCE_REQUIRED" });
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_progress", version: 1 });
  });
});

describe("accept after the checks", () => {
  it("writes nothing when a required blocker is raised concurrently", async () => {
    await seed({ status: "in_review" });
    const prepared = await prepare(TASK_USERS.directorX, "done", "accept-race-1");
    await insertOpenBlocker(T, TASK_USERS.staffX, { required: true });
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen,
    });
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 1 });
  });

  it("writes nothing when a required checklist item is reopened concurrently", async () => {
    await seed({ status: "in_review" });
    await insertChecklistItems([{ id: "task-flow-race-c1", taskId: T, required: true, completedByUserId: TASK_USERS.staffX }]);
    const prepared = await prepare(TASK_USERS.directorX, "done", "accept-race-2");
    await env.DB.prepare(
      "UPDATE task_checklist_item SET completed_at = NULL, completed_by_user_id = NULL, version = version + 1 WHERE id = ?",
    )
      .bind("task-flow-race-c1")
      .run();
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: TASK_FLOW_REJECTION_REASONS.criteriaNotSatisfied,
    });
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 1 });
  });

  it("still accepts when only a non-required blocker lands in between", async () => {
    await seed({ status: "in_review" });
    const prepared = await prepare(TASK_USERS.directorX, "done", "accept-race-3");
    await insertOpenBlocker(T, TASK_USERS.staffX, { required: false });
    expect(await commit(prepared)).toMatchObject({ ok: true, version: 2 });
    expect(await readFlowTask(T)).toMatchObject({ status: "done" });
  });
});

describe("activity prior status", () => {
  it("records the status of the row written over, not a value the request could state", async () => {
    await seed({ status: "in_review" });
    const prepared = await prepare(TASK_USERS.directorX, "in_progress", "changes-race");
    // Every guarded write bumps the version; this raw write does not, so only
    // the SQL `task_in_statuses` re-check of the source status can stop it.
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(T).run();
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "done", version: 1 });
  });

  it("records the loaded source status on the written activity row", async () => {
    await seed({ status: "in_review" });
    expect(await commit(await prepare(TASK_USERS.directorX, "in_progress", "changes-ok"))).toMatchObject({ ok: true });
    expect((await readFlowActivity(T)).map((row) => [row.from_status, row.to_status])).toEqual([
      ["in_review", "in_progress"],
    ]);
  });
});

describe("checklist delete after the checks", () => {
  it("deletes nothing when the task is submitted before the write (the guard stamps no row)", async () => {
    await seed();
    await insertChecklistItems([
      { id: "task-flow-race-d1", taskId: T, required: true },
      { id: "task-flow-race-d2", taskId: T },
    ]);
    const prepared = await prepareDeleteChecklistItem(env.DB, {
      actorId: TASK_USERS.directorX,
      transport: "web",
      idempotencyKey: "delete-race",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      taskId: T,
      itemId: "task-flow-race-d1",
    });
    // A raw status change without a version bump: only `task_in_statuses` can refuse it.
    await env.DB.prepare("UPDATE task SET status = 'in_review' WHERE id = ?").bind(T).run();
    const ledger = await countFlowLedger();
    expect(await commit(prepared)).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
    });
    expect(await countFlowLedger()).toEqual(ledger);
    const { results } = await env.DB.prepare("SELECT id FROM task_checklist_item WHERE task_id = ? ORDER BY id")
      .bind(T)
      .all<{ id: string }>();
    expect(results.map((row) => row.id)).toEqual(["task-flow-race-d1", "task-flow-race-d2"]);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 1 });
  });
});

/** Moves the task to `in_review` without a version bump: only the SQL `task_in_statuses` can refuse the write. */
async function submitBehindTheChecks(): Promise<void> {
  await env.DB.prepare("UPDATE task SET status = 'in_review' WHERE id = ?").bind(T).run();
}

async function expectLockedAndNothingWritten(prepared: PreparedTaskFlowCommand): Promise<void> {
  await submitBehindTheChecks();
  const ledger = await countFlowLedger();
  expect(await commit(prepared)).toEqual({
    ok: false,
    code: "TRANSITION_REJECTED",
    reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
  });
  expect(await countFlowLedger()).toEqual(ledger);
  expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 1 });
  expect(await readFlowActivity(T)).toEqual([]);
}

describe("evidence and checklist writes after the checks (task_in_statuses in SQL)", () => {
  it("adds no evidence when the task is submitted before the write", async () => {
    await seed();
    const prepared = await prepareAddTaskEvidence(env.DB, {
      actorId: TASK_USERS.staffX,
      transport: "web",
      idempotencyKey: "add-race",
      bodyText: JSON.stringify({ kind: "external_url", url: "https://example.test/pull/9" }),
      taskId: T,
    });
    await expectLockedAndNothingWritten(prepared);
  });

  it("withdraws nothing when the task is submitted before the write, so review keeps its evidence", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    const prepared = await prepareWithdrawTaskEvidence(env.DB, {
      actorId: TASK_USERS.staffX,
      transport: "web",
      idempotencyKey: "withdraw-race",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      taskId: T,
      evidenceId,
    });
    await expectLockedAndNothingWritten(prepared);
    const row = await env.DB.prepare("SELECT withdrawn_at, version FROM task_evidence WHERE id = ?")
      .bind(evidenceId)
      .first<{ withdrawn_at: string | null; version: number }>();
    expect(row).toEqual({ withdrawn_at: null, version: 1 });
  });

  it("creates no checklist item when the task is submitted before the write", async () => {
    await seed();
    const prepared = await prepareCreateChecklistItem(env.DB, {
      actorId: TASK_USERS.directorX,
      transport: "web",
      idempotencyKey: "create-race",
      bodyText: JSON.stringify({ label: "Late criterion", required: true }),
      taskId: T,
    });
    await expectLockedAndNothingWritten(prepared);
  });

  it("changes no checklist item when the task is submitted before the write", async () => {
    await seed();
    await insertChecklistItems([{ id: "task-flow-race-u1", taskId: T, required: true, completedByUserId: TASK_USERS.staffX }]);
    const prepared = await prepareUpdateChecklistItem(env.DB, {
      actorId: TASK_USERS.staffX,
      transport: "web",
      idempotencyKey: "update-race",
      bodyText: JSON.stringify({ expectedVersion: 1, completed: false }),
      taskId: T,
      itemId: "task-flow-race-u1",
    });
    await expectLockedAndNothingWritten(prepared);
    const row = await env.DB.prepare("SELECT completed_by_user_id, version FROM task_checklist_item WHERE id = ?")
      .bind("task-flow-race-u1")
      .first<{ completed_by_user_id: string | null; version: number }>();
    expect(row).toEqual({ completed_by_user_id: TASK_USERS.staffX, version: 1 });
  });
});

describe("readTransitionGates checklist aggregate", () => {
  async function checklistItems() {
    const gates = await readTransitionGates(createDb(env.DB), T);
    return gates.evidence.filter((item) => item.kind === "checklist");
  }

  it("enters a task without required items as one not-required item", async () => {
    await seed();
    await insertChecklistItems([{ id: "task-flow-agg-o", taskId: T, required: false }]);
    expect(await checklistItems()).toEqual([{ kind: "checklist", checklist_id: T, required: false, completed: true }]);
  });

  it("enters required items with one incomplete as one incomplete item", async () => {
    await seed();
    await insertChecklistItems([
      { id: "task-flow-agg-1", taskId: T, required: true, completedByUserId: TASK_USERS.staffX },
      { id: "task-flow-agg-2", taskId: T, required: true },
      { id: "task-flow-agg-3", taskId: T, required: false, completedByUserId: TASK_USERS.staffX },
    ]);
    expect(await checklistItems()).toEqual([{ kind: "checklist", checklist_id: T, required: true, completed: false }]);
  });

  it("enters all required items complete as one completed item", async () => {
    await seed();
    await insertChecklistItems([
      { id: "task-flow-agg-1", taskId: T, required: true, completedByUserId: TASK_USERS.staffX },
      { id: "task-flow-agg-2", taskId: T, required: true, completedByUserId: TASK_USERS.directorX },
      { id: "task-flow-agg-3", taskId: T, required: false },
    ]);
    expect(await checklistItems()).toEqual([{ kind: "checklist", checklist_id: T, required: true, completed: true }]);
  });
});
