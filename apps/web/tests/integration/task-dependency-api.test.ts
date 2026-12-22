import {
  TASK_FLOW_REJECTION_REASONS,
  projectDependencyListResponseSchema,
  taskCommandResponseSchema,
  taskDetailResponseSchema,
  taskItemCommandResponseSchema,
} from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  TASK_DEPENDENCY_DUPLICATE_MESSAGE,
  TASK_DEPENDENCY_PREDECESSOR_MESSAGE,
  TASK_DEPENDENCY_SELF_MESSAGE,
  prepareCreateTaskDependency,
  prepareDeleteTaskDependency,
} from "../../src/lib/tasks/task-dependency-commands";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import {
  addDependencyAs,
  countDependencyLedger,
  insertDependencies,
  insertMilestonesWithBaseline,
  linkMilestoneTasks,
  readDependencies,
  readTaskStates,
  removeDependencyAs,
  setMemberRole,
  storedDependencyCycle,
} from "../helpers/task-dependency-fixture";
import { readFlowActivity } from "../helpers/task-flow-fixture";

// TASK-083 finish-to-start dependencies (`B03-L2-06`, AC-03):
// `GET /api/v1/projects/:projectId/dependencies`, `POST /api/v1/tasks/:taskId/dependencies`
// and `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId`. Leaders only
// (Staff 403, re-checked in SQL), same project, self, duplicate and cycle
// 422 (re-checked in SQL), guarded with the successor's `expectedVersion`.

const A = "dep-task-a";
const B = "dep-task-b";
const C = "dep-task-c";
const OTHER = "dep-task-other-project";
const CLOSED = "dep-task-closed";

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
  await setMemberRole(PROJECT_USERS.directorX, "director");
  await insertTasks([
    { id: A, projectId: TASK_PROJECTS.x, status: "done", createdByUserId: PROJECT_USERS.directorX },
    { id: B, projectId: TASK_PROJECTS.x, status: "ready", assigneeUserId: TASK_USERS.staffX, createdByUserId: PROJECT_USERS.directorX },
    { id: C, projectId: TASK_PROJECTS.x, status: "backlog", createdByUserId: PROJECT_USERS.directorX },
    { id: OTHER, projectId: TASK_PROJECTS.y, status: "done", createdByUserId: PROJECT_USERS.ctoY },
    { id: CLOSED, projectId: TASK_PROJECTS.closed, status: "ready", createdByUserId: PROJECT_USERS.directorX },
  ]);
});

async function addOk(successor: string, predecessor: string, expectedVersion: number) {
  const response = await addDependencyAs(fixture.directorX, successor, { predecessorTaskId: predecessor, expectedVersion });
  expect(response.status).toBe(201);
  return taskItemCommandResponseSchema.parse(await response.json());
}

describe("POST /api/v1/tasks/:taskId/dependencies", () => {
  it("links a same-project predecessor for a leader, with activity on both tasks and both versions moved", async () => {
    const body = await addOk(B, A, 1);
    expect(body.version).toBe(2);
    expect(body.task.predecessors).toEqual([
      { dependencyId: body.itemId, task: { id: A, title: `Synthetic task ${A}`, status: "done", version: 2 } },
    ]);
    expect(await readDependencies()).toEqual([
      {
        id: body.itemId,
        project_id: TASK_PROJECTS.x,
        predecessor_task_id: A,
        successor_task_id: B,
        created_by_user_id: PROJECT_USERS.directorX,
      },
    ]);
    expect(await readTaskStates([A, B])).toEqual({ [A]: ["done", 2], [B]: ["ready", 2] });
    expect((await readFlowActivity(A)).map((row) => [row.kind, row.actor_user_id])).toEqual([
      ["dependency_added", PROJECT_USERS.directorX],
    ]);
    expect((await readFlowActivity(B)).map((row) => row.kind)).toEqual(["dependency_added"]);
    // One composite: one receipt, one audit and outbox row per task.
    expect(await countDependencyLedger()).toMatchObject({ links: 1, auditEvents: 2, mutationReceipts: 1, outboxEvents: 2 });

    const detail = taskDetailResponseSchema.parse(await (await taskApi(fixture.staffX, `/api/v1/tasks/${A}`)).json());
    expect(detail.task.successors.map((link) => [link.dependencyId, link.task.id])).toEqual([[body.itemId, B]]);
    expect(detail.task.predecessors).toEqual([]);
  });

  it("replays a committed link under the same key with the same id", async () => {
    const first = await addDependencyAs(fixture.directorX, B, { predecessorTaskId: A, expectedVersion: 1 }, "dep-replay");
    const firstBody = taskItemCommandResponseSchema.parse(await first.json());
    const replay = await addDependencyAs(fixture.directorX, B, { predecessorTaskId: A, expectedVersion: 1 }, "dep-replay");
    expect(replay.status).toBe(201);
    const replayBody = taskItemCommandResponseSchema.parse(await replay.json());
    expect([replayBody.itemId, replayBody.version, replayBody.mutationId]).toEqual([
      firstBody.itemId,
      firstBody.version,
      firstBody.mutationId,
    ]);
    await expectApiError(
      await addDependencyAs(fixture.directorX, B, { predecessorTaskId: C, expectedVersion: 1 }, "dep-replay"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await readDependencies()).toHaveLength(1);
  });

  it("refuses Staff with 403, a hidden task with 404 and writes nothing", async () => {
    await expectApiError(
      await addDependencyAs(fixture.staffX, B, { predecessorTaskId: A, expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    await expectApiError(
      await addDependencyAs(fixture.ctoY, B, { predecessorTaskId: A, expectedVersion: 1 }),
      404,
      "NOT_FOUND",
    );
    expect(await countDependencyLedger()).toMatchObject({ links: 0, auditEvents: 0, mutationReceipts: 0 });
  });

  it("refuses a self link, a cross-project predecessor, a duplicate and a closed project with 422", async () => {
    await expectApiError(
      await addDependencyAs(fixture.directorX, B, { predecessorTaskId: B, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { predecessorTaskId: [TASK_DEPENDENCY_SELF_MESSAGE] } },
    );
    // The owner sees project y, yet a link never leaves its project.
    await expectApiError(
      await addDependencyAs(fixture.owner, B, { predecessorTaskId: OTHER, expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { predecessorTaskId: [TASK_DEPENDENCY_PREDECESSOR_MESSAGE] } },
    );
    await addOk(B, A, 1);
    await expectApiError(
      await addDependencyAs(fixture.directorX, B, { predecessorTaskId: A, expectedVersion: 2 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { predecessorTaskId: [TASK_DEPENDENCY_DUPLICATE_MESSAGE] } },
    );
    const closed = await addDependencyAs(fixture.directorX, CLOSED, { predecessorTaskId: A, expectedVersion: 1 });
    expect(closed.status).toBe(422);
    expect(await closed.json()).toMatchObject({ error: "TRANSITION_REJECTED", reason: TASK_FLOW_REJECTION_REASONS.projectClosed });
    expect(await readDependencies()).toHaveLength(1);
  });

  it("refuses 2- and 3-node cycles with 422", async () => {
    await addOk(B, A, 1); // A → B
    const twoNode = await addDependencyAs(fixture.directorX, A, { predecessorTaskId: B, expectedVersion: 2 });
    expect(twoNode.status).toBe(422);
    expect(await twoNode.json()).toMatchObject({
      error: "VALIDATION_FAILED",
      fieldErrors: { predecessorTaskId: ["This link would create a dependency cycle."] },
    });
    await addOk(C, B, 1); // A → B → C
    const threeNode = await addDependencyAs(fixture.directorX, A, { predecessorTaskId: C, expectedVersion: 2 });
    expect(threeNode.status).toBe(422);
    expect(await threeNode.json()).toMatchObject({ error: "VALIDATION_FAILED" });
    expect(await readDependencies()).toHaveLength(2);
    expect(await storedDependencyCycle()).toBe(false);
  });

  it("answers a stale successor version with 409", async () => {
    await expectApiError(
      await addDependencyAs(fixture.directorX, B, { predecessorTaskId: A, expectedVersion: 2 }),
      409,
      "VERSION_CONFLICT",
    );
    await insertTasks([{ id: "dep-task-v3", projectId: TASK_PROJECTS.x, version: 3, createdByUserId: PROJECT_USERS.directorX }]);
    await expectApiError(
      await addDependencyAs(fixture.directorX, "dep-task-v3", { predecessorTaskId: A, expectedVersion: 2 }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await readDependencies()).toEqual([]);
  });

  it("never commits two concurrent opposite links", async () => {
    const forward = await prepareCreateTaskDependency(env.DB, {
      actorId: PROJECT_USERS.directorX,
      transport: "web",
      idempotencyKey: "dep-race-forward",
      bodyText: JSON.stringify({ predecessorTaskId: A, expectedVersion: 1 }),
      taskId: B,
    });
    const backward = await prepareCreateTaskDependency(env.DB, {
      actorId: PROJECT_USERS.directorX,
      transport: "web",
      idempotencyKey: "dep-race-backward",
      bodyText: JSON.stringify({ predecessorTaskId: B, expectedVersion: 1 }),
      taskId: A,
    });
    expect(forward.status).toBe("ready");
    expect(backward.status).toBe("ready");
    if (forward.status !== "ready" || backward.status !== "ready") {
      return;
    }
    expect((await forward.commit()).ok).toBe(true);
    // The opposite link was decided before the first committed: its
    // composite pins both tasks' versions, which the first link moved.
    expect(await backward.commit()).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readDependencies()).toHaveLength(1);
    expect(await storedDependencyCycle()).toBe(false);
  });

  it("refuses with SQL alone a cycle closed by a link landing after the checks", async () => {
    // A → B decided and ready; meanwhile B → A lands directly (no version bump on A or B).
    const prepared = await prepareCreateTaskDependency(env.DB, {
      actorId: PROJECT_USERS.directorX,
      transport: "web",
      idempotencyKey: "dep-sql-cycle",
      bodyText: JSON.stringify({ predecessorTaskId: A, expectedVersion: 1 }),
      taskId: B,
    });
    await insertDependencies([
      { id: "dep-direct-ba", projectId: TASK_PROJECTS.x, predecessorTaskId: B, successorTaskId: A, createdByUserId: PROJECT_USERS.directorX },
    ]);
    expect(prepared.status).toBe("ready");
    const outcome = prepared.status === "ready" ? await prepared.commit() : null;
    expect(outcome).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { predecessorTaskId: ["This link would create a dependency cycle."] },
    });
    expect((await readDependencies()).map((row) => row.id)).toEqual(["dep-direct-ba"]);
    expect(await countDependencyLedger()).toMatchObject({ auditEvents: 0, mutationReceipts: 0 });
  });

  it("refuses with SQL alone a leader demoted after the checks (403)", async () => {
    const prepared = await prepareCreateTaskDependency(env.DB, {
      actorId: PROJECT_USERS.directorX,
      transport: "web",
      idempotencyKey: "dep-demoted",
      bodyText: JSON.stringify({ predecessorTaskId: A, expectedVersion: 1 }),
      taskId: B,
    });
    await setMemberRole(PROJECT_USERS.directorX, "staff");
    expect(prepared.status).toBe("ready");
    const outcome = prepared.status === "ready" ? await prepared.commit() : null;
    expect(outcome).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readDependencies()).toEqual([]);
  });
});

describe("DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId", () => {
  beforeEach(async () => {
    await insertDependencies([
      { id: "dep-ab", projectId: TASK_PROJECTS.x, predecessorTaskId: A, successorTaskId: B, createdByUserId: PROJECT_USERS.directorX },
    ]);
  });

  it("removes the link for a leader with a dependency_removed activity", async () => {
    const response = await removeDependencyAs(fixture.directorX, B, "dep-ab", { expectedVersion: 1 });
    expect(response.status).toBe(200);
    const body = taskCommandResponseSchema.parse(await response.json());
    expect(body.version).toBe(2);
    expect(body.task.predecessors).toEqual([]);
    expect(await readDependencies()).toEqual([]);
    expect((await readFlowActivity(B)).map((row) => [row.kind, row.actor_user_id])).toEqual([
      ["dependency_removed", PROJECT_USERS.directorX],
    ]);
  });

  it("replays a committed delete under the same key and refuses another dependency id", async () => {
    const first = await removeDependencyAs(fixture.directorX, B, "dep-ab", { expectedVersion: 1 }, "dep-del-replay");
    expect(first.status).toBe(200);
    const firstBody = taskCommandResponseSchema.parse(await first.json());
    const replay = await removeDependencyAs(fixture.directorX, B, "dep-ab", { expectedVersion: 1 }, "dep-del-replay");
    expect(replay.status).toBe(200);
    const replayBody = taskCommandResponseSchema.parse(await replay.json());
    expect([replayBody.version, replayBody.mutationId]).toEqual([firstBody.version, firstBody.mutationId]);
    await expectApiError(
      await removeDependencyAs(fixture.directorX, B, "dep-other", { expectedVersion: 1 }, "dep-del-replay"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await readFlowActivity(B)).toHaveLength(1);
  });

  it("refuses Staff 403, the predecessor's path 404, an unknown link 404, a stale version 409", async () => {
    await expectApiError(await removeDependencyAs(fixture.staffX, B, "dep-ab", { expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectApiError(await removeDependencyAs(fixture.directorX, A, "dep-ab", { expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(await removeDependencyAs(fixture.directorX, B, "dep-none", { expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(await removeDependencyAs(fixture.ctoY, B, "dep-ab", { expectedVersion: 1 }), 404, "NOT_FOUND");
    await expectApiError(
      await removeDependencyAs(fixture.directorX, B, "dep-ab", { expectedVersion: 2 }),
      409,
      "VERSION_CONFLICT",
    );
    expect(await readDependencies()).toHaveLength(1);
  });

  it("refuses with SQL alone a leader demoted after the checks (403)", async () => {
    const prepared = await prepareDeleteTaskDependency(env.DB, {
      actorId: PROJECT_USERS.directorX,
      transport: "web",
      idempotencyKey: "dep-delete-demoted",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      taskId: B,
      dependencyId: "dep-ab",
    });
    await setMemberRole(PROJECT_USERS.directorX, "staff");
    expect(prepared.status).toBe("ready");
    const outcome = prepared.status === "ready" ? await prepared.commit() : null;
    expect(outcome).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readDependencies()).toHaveLength(1);
  });
});

describe("GET /api/v1/projects/:projectId/dependencies and the task detail", () => {
  it("lists the project's links oldest first with remove rights; hidden is 404", async () => {
    await insertDependencies([
      { id: "dep-bc", projectId: TASK_PROJECTS.x, predecessorTaskId: B, successorTaskId: C, createdByUserId: PROJECT_USERS.directorX, createdAt: "2026-12-20T09:00:00Z" },
      { id: "dep-ab", projectId: TASK_PROJECTS.x, predecessorTaskId: A, successorTaskId: B, createdByUserId: PROJECT_USERS.directorX, createdAt: "2026-12-20T09:00:00Z" },
      { id: "dep-ac", projectId: TASK_PROJECTS.x, predecessorTaskId: A, successorTaskId: C, createdByUserId: PROJECT_USERS.directorX, createdAt: "2026-12-20T08:00:00Z" },
    ]);
    const leader = projectDependencyListResponseSchema.parse(
      await (await taskApi(fixture.directorX, `/api/v1/projects/${TASK_PROJECTS.x}/dependencies?limit=2`)).json(),
    );
    expect(leader.items.map((item) => [item.id, item.predecessor.id, item.successor.id, item.allowedActions.remove])).toEqual([
      ["dep-ac", A, C, true],
      ["dep-ab", A, B, true],
    ]);
    expect(leader.nextCursor).not.toBeNull();
    const next = projectDependencyListResponseSchema.parse(
      await (
        await taskApi(
          fixture.directorX,
          `/api/v1/projects/${TASK_PROJECTS.x}/dependencies?limit=2&cursor=${encodeURIComponent(leader.nextCursor ?? "")}`,
        )
      ).json(),
    );
    expect(next.items.map((item) => item.id)).toEqual(["dep-bc"]);
    expect(next.nextCursor).toBeNull();

    const staff = projectDependencyListResponseSchema.parse(
      await (await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/dependencies`)).json(),
    );
    expect(staff.items.every((item) => !item.allowedActions.remove)).toBe(true);
    await expectApiError(
      await taskApi(fixture.staffZ, `/api/v1/projects/${TASK_PROJECTS.x}/dependencies`),
      404,
      "NOT_FOUND",
    );
  });

  it("shows predecessors, successors and the milestone link on the task detail", async () => {
    await insertDependencies([
      { id: "dep-ab", projectId: TASK_PROJECTS.x, predecessorTaskId: A, successorTaskId: B, createdByUserId: PROJECT_USERS.directorX },
      { id: "dep-bc", projectId: TASK_PROJECTS.x, predecessorTaskId: B, successorTaskId: C, createdByUserId: PROJECT_USERS.directorX },
    ]);
    await insertMilestonesWithBaseline("dep-baseline", [
      { id: "dep-m1", projectId: TASK_PROJECTS.x, name: "Synthetic Phase 1", weight: 40, status: "active", createdByUserId: PROJECT_USERS.directorX },
    ]);
    await linkMilestoneTasks("dep-m1", [{ taskId: B, required: true }]);
    const detail = taskDetailResponseSchema.parse(await (await taskApi(fixture.staffX, `/api/v1/tasks/${B}`)).json());
    expect(detail.task.predecessors.map((link) => [link.dependencyId, link.task.id, link.task.status])).toEqual([
      ["dep-ab", A, "done"],
    ]);
    expect(detail.task.successors.map((link) => [link.dependencyId, link.task.id])).toEqual([["dep-bc", C]]);
    expect(detail.task.milestone).toEqual({ id: "dep-m1", name: "Synthetic Phase 1", status: "active", required: true });
    expect(detail.task.allowedActions.manageDependencies).toBe(false);
  });
});
