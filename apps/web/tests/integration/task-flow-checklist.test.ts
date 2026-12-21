import {
  TASK_FLOW_REJECTION_REASONS,
  taskCommandResponseSchema,
  taskItemCommandResponseSchema,
} from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS, type ProjectApiMember } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  envelopeWithoutRequestId,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import {
  countFlowLedger,
  expectEveryChildInItsTaskProject,
  expectUnknownFlowField,
  flowApi,
  insertChecklistItems,
  readFlowActivity,
  readFlowTask,
  transitionAs,
  withRawProtoKey,
} from "../helpers/task-flow-fixture";
import { deletedChecklistItemReason } from "../../src/lib/tasks/task-checklist";

// TASK-063 checklist (`B02-L2-07`): leaders create, edit and delete items;
// the assignee or a leader toggles `completed`; required items are the
// acceptance criteria and are locked once the task leaves in_progress.

const T = "task-flow-k1";
const ITEM = "task-flow-k1-item";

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

function createAs(member: ProjectApiMember, body: unknown, idempotencyKey?: string): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${T}/checklist`, { body, idempotencyKey });
}

function patchAs(member: ProjectApiMember, body: unknown, idempotencyKey?: string, itemId = ITEM): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${T}/checklist/${itemId}`, { method: "PATCH", body, idempotencyKey });
}

function deleteAs(member: ProjectApiMember, body: unknown, idempotencyKey?: string, itemId = ITEM): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${T}/checklist/${itemId}`, { method: "DELETE", body, idempotencyKey });
}

async function expectItem(response: Response, status: 200 | 201) {
  expect(response.status).toBe(status);
  return taskItemCommandResponseSchema.parse(await response.json());
}

async function readItem(itemId = ITEM) {
  return env.DB.prepare(
    "SELECT label, required, position, completed_at, completed_by_user_id, version FROM task_checklist_item WHERE id = ?",
  )
    .bind(itemId)
    .first<{
      label: string;
      required: number;
      position: number;
      completed_at: string | null;
      completed_by_user_id: string | null;
      version: number;
    }>();
}

describe("POST /api/v1/tasks/:taskId/checklist", () => {
  it("creates items in order for a leader, trimmed, with one activity each", async () => {
    await seed();
    const first = await expectItem(await createAs(fixture.directorX, { label: "  Tests pass  ", required: true }), 201);
    const second = await expectItem(await createAs(fixture.directorX, { label: "Docs" }), 201);
    expect(second.task.checklist.map((item) => [item.id, item.label, item.required, item.position])).toEqual([
      [first.itemId, "Tests pass", true, 0],
      [second.itemId, "Docs", false, 1],
    ]);
    expect(second.task.version).toBe(1);
    expect((await readFlowActivity(T)).map((row) => row.kind)).toEqual(["checklist_changed", "checklist_changed"]);
    expect(await countFlowLedger()).toMatchObject({ checklistItems: 2, auditEvents: 2, mutationReceipts: 2 });
    expect(await expectEveryChildInItsTaskProject()).toBe(2);
  });

  it("refuses Staff, even the assignee, with 403", async () => {
    await seed();
    await expectApiError(await createAs(fixture.staffX, { label: "Mine" }), 403, "FORBIDDEN");
    expect(await countFlowLedger()).toMatchObject({ checklistItems: 0, auditEvents: 0 });
  });

  it("refuses a new item on a closed project and writes nothing", async () => {
    await seed({ projectId: TASK_PROJECTS.closed });
    const ledger = await countFlowLedger();
    await expectApiError(await createAs(fixture.directorX, { label: "Late criterion" }), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.projectClosed,
    });
    expect(await countFlowLedger()).toEqual(ledger);
  });

  it.each(["in_review", "done", "canceled"] as const)("refuses a new item while the task is %s", async (status) => {
    await seed({ status });
    await expectApiError(await createAs(fixture.directorX, { label: "Late criterion", required: true }), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
    });
  });

  it("replays the same key without a second item and refuses another body", async () => {
    await seed();
    const first = await expectItem(await createAs(fixture.directorX, { label: "Once" }, "create-key"), 201);
    const again = await expectItem(await createAs(fixture.directorX, { label: "Once" }, "create-key"), 201);
    expect(again.itemId).toBe(first.itemId);
    expect(await countFlowLedger()).toMatchObject({ checklistItems: 1, auditEvents: 1 });
    await expectApiError(await createAs(fixture.directorX, { label: "Twice" }, "create-key"), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
  });

  it.each([
    ["constructor", JSON.stringify({ label: "X", constructor: 1 })],
    ["__proto__", withRawProtoKey({ label: "X" })],
  ])("answers an unknown %s field with 422", async (field, bodyText) => {
    await seed();
    await expectUnknownFlowField(await createAs(fixture.directorX, bodyText), field);
  });
});

describe("PATCH /api/v1/tasks/:taskId/checklist/:itemId", () => {
  it("lets the assignee complete and reopen an item, stamping who did it", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T, required: true }]);
    const done = await expectItem(await patchAs(fixture.staffX, { expectedVersion: 1, completed: true }), 200);
    expect(done).toMatchObject({ itemId: ITEM, version: 2 });
    expect(done.task.checklist[0]).toMatchObject({
      completedAt: expect.stringMatching(/Z$/),
      completedBy: { id: TASK_USERS.staffX },
    });
    const reopened = await expectItem(await patchAs(fixture.staffX, { expectedVersion: 2, completed: false }), 200);
    expect(reopened.task.checklist[0]).toMatchObject({ completedAt: null, completedBy: null, version: 3 });
  });

  it("keeps the completion time and author when toggled to the state it is in", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T, completedByUserId: TASK_USERS.directorX }]);
    const before = await readItem();
    await expectItem(await patchAs(fixture.staffX, { expectedVersion: 1, completed: true }), 200);
    expect(await readItem()).toMatchObject({
      completed_at: before?.completed_at,
      completed_by_user_id: TASK_USERS.directorX,
      version: 2,
    });
  });

  it("lets a leader edit label, required and position", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    await expectItem(
      await patchAs(fixture.directorX, { expectedVersion: 1, label: " Renamed ", required: true, position: 5 }),
      200,
    );
    expect(await readItem()).toMatchObject({ label: "Renamed", required: 1, position: 5, version: 2 });
  });

  it.each([
    ["label", { label: "Mine" }],
    ["required", { required: false }],
    ["position", { position: 3 }],
  ])("refuses the assignee changing %s with 403", async (_field, change) => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T, required: true }]);
    await expectApiError(await patchAs(fixture.staffX, { expectedVersion: 1, ...change }), 403, "FORBIDDEN");
    expect(await readItem()).toMatchObject({ required: 1, version: 1 });
  });

  it("refuses a Staff member who is not the assignee toggling completion", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX2 });
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    await expectApiError(await patchAs(fixture.staffX, { expectedVersion: 1, completed: true }), 403, "FORBIDDEN");
  });

  it.each(["in_review", "done"] as const)("refuses any change while the task is %s", async (status) => {
    await seed({ status });
    await insertChecklistItems([{ id: ITEM, taskId: T, required: true }]);
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, required: false }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.taskLocked },
    );
    expect(await readItem()).toMatchObject({ required: 1, version: 1 });
  });

  it("answers an item of another task with 404 and a stale version with 409", async () => {
    await seed();
    await insertTasks([{ id: "task-flow-k2", projectId: TASK_PROJECTS.x, createdByUserId: TASK_USERS.directorX }]);
    await insertChecklistItems([
      { id: "task-flow-k2-item", taskId: "task-flow-k2" },
      { id: ITEM, taskId: T },
    ]);
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, completed: true }, undefined, "task-flow-k2-item"),
      404,
      "NOT_FOUND",
    );
    await expectApiError(await patchAs(fixture.directorX, { expectedVersion: 2, completed: true }), 409, "VERSION_CONFLICT");
  });

  it("needs at least one change", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    await expectApiError(await patchAs(fixture.directorX, { expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { body: ["Change at least one field."] },
    });
  });

  it("replays a completion with its stored time, without a second write", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    const first = await expectItem(await patchAs(fixture.staffX, { expectedVersion: 1, completed: true }, "toggle-key"), 200);
    const ledger = await countFlowLedger();
    const again = await expectItem(await patchAs(fixture.staffX, { expectedVersion: 1, completed: true }, "toggle-key"), 200);
    expect(again.mutationId).toBe(first.mutationId);
    expect(again.version).toBe(2);
    expect(await countFlowLedger()).toEqual(ledger);
  });
});

describe("DELETE /api/v1/tasks/:taskId/checklist/:itemId", () => {
  it("deletes one item for a leader, bumps the task version and records the item's id and label", async () => {
    await seed();
    await insertChecklistItems([
      { id: ITEM, taskId: T, label: "Gone", required: true },
      { id: "task-flow-k1-keep", taskId: T, label: "Kept" },
    ]);
    const response = await deleteAs(fixture.directorX, { expectedVersion: 1 });
    expect(response.status).toBe(200);
    const body = taskCommandResponseSchema.parse(await response.json());
    expect(body.version).toBe(2);
    expect(body.task.checklist.map((item) => item.id)).toEqual(["task-flow-k1-keep"]);
    expect((await readFlowActivity(T)).map((row) => [row.kind, row.reason])).toEqual([
      ["checklist_changed", deletedChecklistItemReason({ id: ITEM, label: "Gone" })],
    ]);
    expect(await readFlowTask(T)).toMatchObject({ version: 2 });
    // The delete child names only the item: its sibling stays.
    expect(await readItem()).toBeNull();
    expect(await readItem("task-flow-k1-keep")).toMatchObject({ label: "Kept", version: 1 });
  });

  it("answers an item already deleted with 404 on the fresh read", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    expect((await deleteAs(fixture.directorX, { expectedVersion: 1 })).status).toBe(200);
    const ledger = await countFlowLedger();
    await expectApiError(await deleteAs(fixture.directorX, { expectedVersion: 2 }), 404, "NOT_FOUND");
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ version: 2 });
  });

  it("refuses Staff with 403", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    await expectApiError(await deleteAs(fixture.staffX, { expectedVersion: 1 }), 403, "FORBIDDEN");
    expect(await readItem()).not.toBeNull();
  });

  it.each(["in_review", "done"] as const)("refuses deleting a criterion while the task is %s", async (status) => {
    await seed({ status });
    await insertChecklistItems([{ id: ITEM, taskId: T, required: true }]);
    await expectApiError(await deleteAs(fixture.directorX, { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
    });
    expect(await readItem()).not.toBeNull();
    expect(await readFlowTask(T)).toMatchObject({ version: 1 });
  });

  it("answers an item of another task with 404 and never deletes it", async () => {
    await seed();
    await insertTasks([{ id: "task-flow-k2", projectId: TASK_PROJECTS.x, createdByUserId: TASK_USERS.directorX }]);
    await insertChecklistItems([{ id: "task-flow-k2-item", taskId: "task-flow-k2" }]);
    await expectApiError(
      await deleteAs(fixture.directorX, { expectedVersion: 1 }, undefined, "task-flow-k2-item"),
      404,
      "NOT_FOUND",
    );
    expect(await readItem("task-flow-k2-item")).not.toBeNull();
  });

  it("refuses a stale task version with 409", async () => {
    await seed({ version: 2 });
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    const ledger = await countFlowLedger();
    await expectApiError(await deleteAs(fixture.directorX, { expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    expect(await readItem()).not.toBeNull();
    expect(await countFlowLedger()).toEqual(ledger);
  });

  it("replays a committed delete without a second activity", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    const first = taskCommandResponseSchema.parse(await (await deleteAs(fixture.directorX, { expectedVersion: 1 }, "del-key")).json());
    const ledger = await countFlowLedger();
    const again = await deleteAs(fixture.directorX, { expectedVersion: 1 }, "del-key");
    expect(again.status).toBe(200);
    expect(taskCommandResponseSchema.parse(await again.json()).mutationId).toBe(first.mutationId);
    expect(await countFlowLedger()).toEqual(ledger);
  });
});

describe("checklist and the review lock", () => {
  it("keeps a required criterion once the task is submitted, so accept still sees it", async () => {
    await seed();
    await insertChecklistItems([{ id: ITEM, taskId: T, required: true, completedByUserId: TASK_USERS.staffX }]);
    expect((await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 })).status).toBe(200);
    await expectApiError(await patchAs(fixture.staffX, { expectedVersion: 1, completed: false }), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
    });
    expect(await readItem()).toMatchObject({ completed_by_user_id: TASK_USERS.staffX, version: 1 });
  });

  it("answers a hidden task exactly like an absent one", async () => {
    await insertTasks([
      { id: T, projectId: TASK_PROJECTS.y, status: "in_progress", assigneeUserId: TASK_USERS.ctoY, createdByUserId: TASK_USERS.ctoY },
    ]);
    await insertChecklistItems([{ id: ITEM, taskId: T }]);
    const body = { expectedVersion: 1, completed: true };
    const hidden = await envelopeWithoutRequestId(await patchAs(fixture.staffX, body, "hidden"));
    const absent = await envelopeWithoutRequestId(
      await flowApi(fixture.staffX, `/api/v1/tasks/task-flow-absent/checklist/${ITEM}`, {
        method: "PATCH",
        body,
        idempotencyKey: "absent",
      }),
    );
    expect(hidden).toEqual(absent);
    expect(hidden).toMatchObject({ status: 404 });
    // Leader-only commands refuse a Staff caller before any task read, so they leak nothing either.
    expect(await envelopeWithoutRequestId(await createAs(fixture.staffX, { label: "X" }, "hidden-create"))).toMatchObject({
      status: 403,
    });
  });
});
