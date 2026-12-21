import { taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS, memberName, type ProjectApiMember } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  countTaskLedger,
  envelopeWithoutRequestId,
  expectChildrenInTaskProject,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";

// TASK-060 `PUT /api/v1/tasks/:taskId/assignee` (`B02-L2-03`, `B02-L2-04`):
// leaders only; the status is kept; unassign only in `backlog`; the new
// assignee is an active member who sees the project, never the reviewer, and
// gets `task_assigned` unless they are the actor.

const TASK = "task-assign-1";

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
      id: TASK,
      projectId: TASK_PROJECTS.x,
      status: "in_progress",
      assigneeUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
      ...overrides,
    },
  ]);
}

function assignAs(
  member: ProjectApiMember,
  body: unknown,
  options: { taskId?: string; idempotencyKey?: string } = {},
): Promise<Response> {
  return taskApi(member, `/api/v1/tasks/${options.taskId ?? TASK}/assignee`, {
    method: "PUT",
    body,
    idempotencyKey: options.idempotencyKey ?? "task-assign-key-1",
  });
}

async function expectAssigned(response: Response) {
  expect(response.status).toBe(200);
  return taskCommandResponseSchema.parse(await response.json());
}

async function storedTask() {
  return env.DB.prepare("SELECT assignee_user_id, status, version FROM task WHERE id = ?").bind(TASK).first();
}

describe("PUT /api/v1/tasks/:taskId/assignee success", () => {
  it("reassigns keeping the status and notifies only the new assignee, in the task's project", async () => {
    await seed();
    const body = await expectAssigned(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
    );
    expect(body.version).toBe(2);
    expect(body.task).toMatchObject({
      status: "in_progress",
      assignee: { id: TASK_USERS.staffX2, name: memberName(TASK_USERS.staffX2) },
      version: 2,
    });
    expect(await storedTask()).toEqual({ assignee_user_id: TASK_USERS.staffX2, status: "in_progress", version: 2 });
    const children = await expectChildrenInTaskProject(TASK);
    expect(children.map((child) => [child.table, child.kind, child.recipient_user_id, child.actor_user_id])).toEqual([
      ["notification", "task_assigned", TASK_USERS.staffX2, PROJECT_USERS.directorX],
      ["task_activity", "assigned", null, PROJECT_USERS.directorX],
    ]);
    const notification = await env.DB.prepare("SELECT dedup_key, source_version, action_required FROM notification").first();
    expect(notification).toEqual({ dedup_key: `task_assigned:${TASK}:2`, source_version: 2, action_required: 1 });
    expect(await countTaskLedger()).toMatchObject({ auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
  });

  it("never notifies the actor: a leader assigning themselves writes no notification", async () => {
    await seed({ status: "backlog", assigneeUserId: null });
    await expectAssigned(await assignAs(fixture.directorX, { assigneeUserId: PROJECT_USERS.directorX, expectedVersion: 1 }));
    expect(await countTaskLedger()).toMatchObject({ activities: 1, notifications: 0 });
  });

  it("unassigns a backlog task without a notification", async () => {
    await seed({ status: "backlog" });
    const body = await expectAssigned(await assignAs(fixture.owner, { assigneeUserId: null, expectedVersion: 1 }));
    expect(body.task.assignee).toBeNull();
    expect(await countTaskLedger()).toMatchObject({ activities: 1, notifications: 0 });
  });

  it("replays a retry and refuses a changed payload under the same key", async () => {
    await seed();
    const first = await expectAssigned(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
    );
    const replay = await expectAssigned(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
    );
    expect(replay).toEqual(first);
    expect(await countTaskLedger()).toMatchObject({ activities: 1, notifications: 1, mutationReceipts: 1 });
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: PROJECT_USERS.directorX, expectedVersion: 1 }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });
});

describe("PUT /api/v1/tasks/:taskId/assignee refusals", () => {
  it("answers 403 to Staff, even the current assignee", async () => {
    await seed();
    await expectApiError(
      await assignAs(fixture.staffX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    expect(await storedTask()).toMatchObject({ assignee_user_id: TASK_USERS.staffX, version: 1 });
    expect(await countTaskLedger()).toMatchObject({ activities: 0, notifications: 0, auditEvents: 0 });
  });

  it("answers 422 for an assignee who cannot see the project", async () => {
    await seed();
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: PROJECT_USERS.staffZ, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["Choose an active member who can see this project."] } },
    );
    expect(await countTaskLedger()).toMatchObject({ activities: 0, notifications: 0 });
  });

  it("answers 422 for a suspended assignee", async () => {
    await seed();
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: PROJECT_USERS.suspendedDirector, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["Choose an active member who can see this project."] } },
    );
  });

  it("answers 422 when the new assignee is the reviewer", async () => {
    await seed({ reviewerUserId: TASK_USERS.staffX2 });
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["The reviewer cannot be the assignee."] } },
    );
  });

  it("answers 422 UNASSIGN_OUTSIDE_BACKLOG for an unassign outside backlog", async () => {
    await seed({ status: "ready" });
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: null, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { assigneeUserId: ["A task can only be unassigned while it is in Backlog."] },
        reason: "UNASSIGN_OUTSIDE_BACKLOG",
      },
    );
    expect(await storedTask()).toMatchObject({ assignee_user_id: TASK_USERS.staffX, version: 1 });
  });

  it("answers 422 for the current assignee again", async () => {
    await seed();
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["This member is already the assignee."] } },
    );
  });

  it("answers 422 PROJECT_CLOSED on a completed project", async () => {
    await seed({ projectId: TASK_PROJECTS.closed });
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { body: ["This project is closed; its tasks cannot change."] },
        reason: "PROJECT_CLOSED",
      },
    );
    expect(await countTaskLedger()).toMatchObject({ activities: 0, notifications: 0 });
  });

  it("answers 409 VERSION_CONFLICT for a stale expectedVersion", async () => {
    await seed({ version: 2 });
    await expectApiError(
      await assignAs(fixture.directorX, { assigneeUserId: TASK_USERS.staffX2, expectedVersion: 1 }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await countTaskLedger()).toMatchObject({ activities: 0, notifications: 0, mutationReceipts: 0 });
  });

  it("answers a hidden task with the same 404 as an absent id", async () => {
    await seed({ projectId: TASK_PROJECTS.y, assigneeUserId: null, status: "backlog" });
    const hidden = await envelopeWithoutRequestId(
      await assignAs(fixture.directorX, { assigneeUserId: PROJECT_USERS.directorX, expectedVersion: 1 }),
    );
    const absent = await envelopeWithoutRequestId(
      await assignAs(
        fixture.directorX,
        { assigneeUserId: PROJECT_USERS.directorX, expectedVersion: 1 },
        { taskId: "task-absent" },
      ),
    );
    expect(hidden).toEqual({
      status: 404,
      body: { ok: false, error: "NOT_FOUND", message: "The requested resource was not found." },
    });
    expect(absent).toEqual(hidden);
    expect(await storedTask()).toMatchObject({ assignee_user_id: null, version: 1 });
  });
});
