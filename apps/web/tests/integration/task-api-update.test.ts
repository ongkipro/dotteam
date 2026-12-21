import { taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS, type ProjectApiMember } from "../helpers/project-fixture";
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

// TASK-060 `PATCH /api/v1/tasks/:taskId` (`B02-L2-02`): leaders edit every
// field, the assignee the description, a creator title and description while
// the task is unassigned in `backlog`; anything else is 403. Guarded with
// `expectedVersion`, idempotent, refused on a closed project, hidden = absent.

const TASK = "task-edit-1";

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
      title: "Synthetic edit target",
      status: "in_progress",
      assigneeUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
      startDate: "2027-01-04",
      ...overrides,
    },
  ]);
}

function patchAs(
  member: ProjectApiMember,
  body: unknown,
  options: { taskId?: string; idempotencyKey?: string } = {},
): Promise<Response> {
  return taskApi(member, `/api/v1/tasks/${options.taskId ?? TASK}`, {
    method: "PATCH",
    body,
    idempotencyKey: options.idempotencyKey ?? "task-edit-key-1",
  });
}

async function expectUpdated(response: Response) {
  expect(response.status).toBe(200);
  return taskCommandResponseSchema.parse(await response.json());
}

async function storedTask() {
  return env.DB.prepare(
    "SELECT title, title_normalized, description, priority, start_date, due_date, reviewer_user_id, status, version FROM task WHERE id = ?",
  )
    .bind(TASK)
    .first();
}

describe("PATCH /api/v1/tasks/:taskId by role", () => {
  it("lets a leader edit every field, writing one activity child in the task's project", async () => {
    await seed();
    const body = await expectUpdated(
      await patchAs(fixture.directorX, {
        expectedVersion: 1,
        title: " Renamed  Task ",
        description: "New text",
        priority: 0,
        startDate: "2027-01-05",
        dueDate: "2027-01-09",
        reviewerUserId: TASK_USERS.staffX2,
      }),
    );
    expect(body.version).toBe(2);
    expect(body.task).toMatchObject({ title: "Renamed  Task", priority: 0, status: "in_progress", version: 2 });
    expect(await storedTask()).toEqual({
      title: "Renamed  Task",
      title_normalized: "renamed task",
      description: "New text",
      priority: 0,
      start_date: "2027-01-05",
      due_date: "2027-01-09",
      reviewer_user_id: TASK_USERS.staffX2,
      status: "in_progress",
      version: 2,
    });
    const children = await expectChildrenInTaskProject(TASK);
    expect(children.map((child) => [child.table, child.kind, child.actor_user_id])).toEqual([
      ["task_activity", "updated", PROJECT_USERS.directorX],
    ]);
    expect(await countTaskLedger()).toMatchObject({ notifications: 0, auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
  });

  it("clears a date and the reviewer with null", async () => {
    await seed({ reviewerUserId: TASK_USERS.staffX2, dueDate: "2027-01-10" });
    const body = await expectUpdated(
      await patchAs(fixture.owner, { expectedVersion: 1, dueDate: null, reviewerUserId: null }),
    );
    expect(body.task).toMatchObject({ dueDate: null, reviewer: null });
  });

  it("lets the Staff assignee edit the description", async () => {
    await seed();
    const body = await expectUpdated(await patchAs(fixture.staffX, { expectedVersion: 1, description: "Progress notes" }));
    expect(body.task.description).toBe("Progress notes");
    expect(body.task.allowedActions.edit).toEqual(["description"]);
  });

  it.each([
    ["the title", { title: "Assignee rename" }],
    ["the priority", { priority: 0 }],
    ["a date", { dueDate: "2027-02-01" }],
    ["the reviewer", { reviewerUserId: TASK_USERS.staffX2 }],
  ])("answers 403 when the Staff assignee changes %s", async (_name, change) => {
    await seed();
    await expectApiError(await patchAs(fixture.staffX, { expectedVersion: 1, ...change }), 403, "FORBIDDEN");
    expect((await storedTask())?.version).toBe(1);
    expect(await countTaskLedger()).toMatchObject({ activities: 0, auditEvents: 0 });
  });

  it("answers 403 to a Staff member who neither holds nor created the task", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX2 });
    await expectApiError(await patchAs(fixture.staffX, { expectedVersion: 1, description: "Not mine" }), 403, "FORBIDDEN");
    expect((await storedTask())?.version).toBe(1);
  });

  it("lets a Staff creator edit title and description while unassigned in backlog, and refuses once assigned", async () => {
    await seed({ status: "backlog", assigneeUserId: null, createdByUserId: PROJECT_USERS.staffX });
    const body = await expectUpdated(
      await patchAs(fixture.staffX, { expectedVersion: 1, title: "Better title", description: "Clearer" }),
    );
    expect(body.task).toMatchObject({ title: "Better title", description: "Clearer" });
    await expectApiError(
      await patchAs(fixture.staffX, { expectedVersion: 2, priority: 1 }, { idempotencyKey: "k-priority" }),
      403,
      "FORBIDDEN",
    );

    await env.DB.prepare("UPDATE task SET assignee_user_id = ?, version = 3 WHERE id = ?")
      .bind(TASK_USERS.staffX2, TASK)
      .run();
    await expectApiError(
      await patchAs(fixture.staffX, { expectedVersion: 3, title: "Too late" }, { idempotencyKey: "k-late" }),
      403,
      "FORBIDDEN",
    );
  });
});

describe("PATCH /api/v1/tasks/:taskId guards", () => {
  it("answers 409 VERSION_CONFLICT for a stale or a future expectedVersion", async () => {
    await seed({ version: 3 });
    await expectApiError(await patchAs(fixture.directorX, { expectedVersion: 2, title: "Stale" }), 409, "VERSION_CONFLICT");
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 4, title: "Future" }, { idempotencyKey: "k-future" }),
      409,
      "VERSION_CONFLICT",
    );
    expect((await storedTask())?.version).toBe(3);
    expect(await countTaskLedger()).toMatchObject({ activities: 0, auditEvents: 0, mutationReceipts: 0 });
  });

  it("replays a committed edit although the row moved on, and refuses a changed payload", async () => {
    await seed();
    const first = await expectUpdated(await patchAs(fixture.directorX, { expectedVersion: 1, priority: 1 }));
    await expectUpdated(
      await patchAs(fixture.directorX, { expectedVersion: 2, priority: 0 }, { idempotencyKey: "k-second" }),
    );
    const replay = await expectUpdated(await patchAs(fixture.directorX, { expectedVersion: 1, priority: 1 }));
    expect(replay.mutationId).toBe(first.mutationId);
    expect(replay.version).toBe(2);
    expect(replay.task.version).toBe(3);
    expect(await countTaskLedger()).toMatchObject({ activities: 2, auditEvents: 2, mutationReceipts: 2 });

    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, priority: 3 }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });

  it("answers 422 when the new reviewer is the assignee", async () => {
    await seed();
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, reviewerUserId: TASK_USERS.staffX }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reviewerUserId: ["The reviewer cannot be the assignee."] } },
    );
  });

  it("answers 422 for a reviewer who cannot see the project", async () => {
    await seed();
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, reviewerUserId: PROJECT_USERS.staffZ }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reviewerUserId: ["Choose an active member who can see this project."] } },
    );
    expect((await storedTask())?.version).toBe(1);
  });

  it("answers 422 when one changed date breaks the order with the stored one", async () => {
    await seed({ startDate: "2027-01-04" });
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, dueDate: "2027-01-01" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { dueDate: ["The due date cannot be before the start date."] } },
    );
  });

  it("answers 422 PROJECT_CLOSED on a completed project", async () => {
    await seed({ projectId: TASK_PROJECTS.closed });
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, title: "Closed" }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { body: ["This project is closed; its tasks cannot change."] },
        reason: "PROJECT_CLOSED",
      },
    );
    expect((await storedTask())?.version).toBe(1);
  });

  it("answers a hidden task with the same 404 as an absent id", async () => {
    await seed({ projectId: TASK_PROJECTS.y, assigneeUserId: null });
    const hidden = await envelopeWithoutRequestId(await patchAs(fixture.staffX, { expectedVersion: 1, title: "Peek" }));
    const absent = await envelopeWithoutRequestId(
      await patchAs(fixture.staffX, { expectedVersion: 1, title: "Peek" }, { taskId: "task-absent" }),
    );
    expect(hidden).toEqual({
      status: 404,
      body: { ok: false, error: "NOT_FOUND", message: "The requested resource was not found." },
    });
    expect(absent).toEqual(hidden);
    expect((await storedTask())?.version).toBe(1);
  });

  it("answers 422 for an empty change and an unknown field", async () => {
    await seed();
    await expectApiError(await patchAs(fixture.directorX, { expectedVersion: 1 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { body: ["Change at least one field."] },
    });
    await expectApiError(
      await patchAs(fixture.directorX, { expectedVersion: 1, assigneeUserId: TASK_USERS.staffX2 }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { assigneeUserId: ["This field is not accepted."], body: ["Change at least one field."] },
      },
    );
  });
});
