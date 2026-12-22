import { TASK_FLOW_REJECTION_REASONS, taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepareTransitionTask } from "../../src/lib/tasks/task-transition";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import { insertDependencies, readTaskStates, setMemberRole } from "../helpers/task-dependency-fixture";
import { readFlowActivity, transitionAs } from "../helpers/task-flow-fixture";

// TASK-083 `Start` with finish-to-start dependencies (`B03-L2-06`, AC-03):
// an incomplete predecessor (not `done` or `canceled`) is `422
// TRANSITION_REJECTED` `DEPENDENCY_INCOMPLETE` unless a leader sends
// `dependencyOverrideReason` (a `dependency_override` activity); a `Staff`
// override is `403`. Both rules are re-checked in the guarded SQL.

const PRED = "start-pred";
const PRED_CANCELED = "start-pred-canceled";
const SUCC = "start-succ";

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
  await setMemberRole(PROJECT_USERS.directorX, "director");
  await insertTasks([
    { id: PRED, projectId: TASK_PROJECTS.x, status: "in_progress", assigneeUserId: TASK_USERS.staffX2, createdByUserId: PROJECT_USERS.directorX },
    { id: PRED_CANCELED, projectId: TASK_PROJECTS.x, status: "canceled", createdByUserId: PROJECT_USERS.directorX },
    { id: SUCC, projectId: TASK_PROJECTS.x, status: "ready", assigneeUserId: TASK_USERS.staffX, createdByUserId: PROJECT_USERS.directorX },
  ]);
  await insertDependencies([
    { id: "start-link", projectId: TASK_PROJECTS.x, predecessorTaskId: PRED, successorTaskId: SUCC, createdByUserId: PROJECT_USERS.directorX },
    { id: "start-link-canceled", projectId: TASK_PROJECTS.x, predecessorTaskId: PRED_CANCELED, successorTaskId: SUCC, createdByUserId: PROJECT_USERS.directorX },
  ]);
});

async function expectDependencyIncomplete(response: Response) {
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    error: "TRANSITION_REJECTED",
    reason: TASK_FLOW_REJECTION_REASONS.dependencyIncomplete,
  });
}

function prepareStart(actorId: string, body: Record<string, unknown>, key: string) {
  return prepareTransitionTask(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: key,
    bodyText: JSON.stringify(body),
    taskId: SUCC,
  });
}

describe("Start with an incomplete predecessor", () => {
  it("refuses the assignee and a leader without an override with 422 DEPENDENCY_INCOMPLETE", async () => {
    await expectDependencyIncomplete(await transitionAs(fixture.staffX, SUCC, { to: "in_progress", expectedVersion: 1 }));
    await expectDependencyIncomplete(await transitionAs(fixture.directorX, SUCC, { to: "in_progress", expectedVersion: 1 }));
    expect(await readTaskStates([SUCC])).toEqual({ [SUCC]: ["ready", 1] });
  });

  it("refuses a Staff override with 403", async () => {
    await expectApiError(
      await transitionAs(fixture.staffX, SUCC, {
        to: "in_progress",
        dependencyOverrideReason: "Client asked to start now",
        expectedVersion: 1,
      }),
      403,
      "FORBIDDEN",
    );
    expect(await readTaskStates([SUCC])).toEqual({ [SUCC]: ["ready", 1] });
  });

  it("starts for a leader with a reason and records a dependency_override activity", async () => {
    const response = await transitionAs(fixture.directorX, SUCC, {
      to: "in_progress",
      dependencyOverrideReason: "  Client asked to start now  ",
      expectedVersion: 1,
    });
    expect(response.status).toBe(200);
    const body = taskCommandResponseSchema.parse(await response.json());
    expect(body.task.status).toBe("in_progress");
    expect((await readFlowActivity(SUCC)).map((row) => [row.kind, row.from_status, row.to_status, row.reason, row.actor_user_id])).toEqual([
      ["status_changed", "ready", "in_progress", null, PROJECT_USERS.directorX],
      ["dependency_override", null, null, "Client asked to start now", PROJECT_USERS.directorX],
    ]);
  });

  it("needs a non-blank override reason and accepts it only on Start", async () => {
    await expectApiError(
      await transitionAs(fixture.directorX, SUCC, { to: "in_progress", dependencyOverrideReason: "   ", expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { dependencyOverrideReason: ["Enter a reason for the override."] } },
    );
    const cancel = await transitionAs(fixture.directorX, SUCC, {
      to: "canceled",
      reason: "Scope cut",
      dependencyOverrideReason: "Not a start",
      expectedVersion: 1,
    });
    expect(cancel.status).toBe(422);
    expect(await cancel.json()).toMatchObject({ error: "VALIDATION_FAILED", fieldErrors: { dependencyOverrideReason: expect.any(Array) } });
    expect(await readTaskStates([SUCC])).toEqual({ [SUCC]: ["ready", 1] });
  });

  it("starts without an override once every predecessor is done or canceled", async () => {
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(PRED).run();
    const response = await transitionAs(fixture.staffX, SUCC, { to: "in_progress", expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect((await readFlowActivity(SUCC)).map((row) => row.kind)).toEqual(["status_changed"]);
  });

  it("refuses with SQL alone a predecessor reopened after the checks", async () => {
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(PRED).run();
    const prepared = await prepareStart(TASK_USERS.staffX, { to: "in_progress", expectedVersion: 1 }, "start-race");
    await env.DB.prepare("UPDATE task SET status = 'in_progress' WHERE id = ?").bind(PRED).run();
    expect(prepared.status).toBe("ready");
    const outcome = prepared.status === "ready" ? await prepared.commit() : null;
    expect(outcome).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: TASK_FLOW_REJECTION_REASONS.dependencyIncomplete,
    });
    expect(await readTaskStates([SUCC])).toEqual({ [SUCC]: ["ready", 1] });
  });

  it("refuses with SQL alone an override by a leader demoted after the checks (403)", async () => {
    const prepared = await prepareStart(
      PROJECT_USERS.directorX,
      { to: "in_progress", dependencyOverrideReason: "Client asked", expectedVersion: 1 },
      "start-override-demoted",
    );
    await setMemberRole(PROJECT_USERS.directorX, "staff");
    expect(prepared.status).toBe("ready");
    const outcome = prepared.status === "ready" ? await prepared.commit() : null;
    expect(outcome).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await readTaskStates([SUCC])).toEqual({ [SUCC]: ["ready", 1] });
    expect(await readFlowActivity(SUCC)).toEqual([]);
  });

  it("digests an override reason sent with every predecessor complete, so another reason under the key is 409", async () => {
    await env.DB.prepare("UPDATE task SET status = 'done' WHERE id = ?").bind(PRED).run();
    const body = { to: "in_progress", dependencyOverrideReason: "Client asked", expectedVersion: 1 };
    const first = await transitionAs(fixture.directorX, SUCC, body, "start-override-complete");
    expect(first.status).toBe(200);
    // Nothing was overridden, so no override activity.
    expect((await readFlowActivity(SUCC)).map((row) => row.kind)).toEqual(["status_changed"]);
    const replay = await transitionAs(fixture.directorX, SUCC, body, "start-override-complete");
    expect(replay.status).toBe(200);
    expect(taskCommandResponseSchema.parse(await replay.json()).mutationId).toBe(
      taskCommandResponseSchema.parse(await first.json()).mutationId,
    );
    await expectApiError(
      await transitionAs(fixture.directorX, SUCC, { ...body, dependencyOverrideReason: "Another" }, "start-override-complete"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    await expectApiError(
      await transitionAs(fixture.directorX, SUCC, { to: "in_progress", expectedVersion: 1 }, "start-override-complete"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });

  it("replays a committed override under the same key and refuses another reason", async () => {
    const body = { to: "in_progress", dependencyOverrideReason: "Client asked", expectedVersion: 1 };
    const first = await transitionAs(fixture.directorX, SUCC, body, "start-override-replay");
    expect(first.status).toBe(200);
    const replay = await transitionAs(fixture.directorX, SUCC, body, "start-override-replay");
    expect(replay.status).toBe(200);
    expect(taskCommandResponseSchema.parse(await replay.json()).mutationId).toBe(
      taskCommandResponseSchema.parse(await first.json()).mutationId,
    );
    await expectApiError(
      await transitionAs(fixture.directorX, SUCC, { ...body, dependencyOverrideReason: "Another" }, "start-override-replay"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect((await readFlowActivity(SUCC)).filter((row) => row.kind === "dependency_override")).toHaveLength(1);
  });
});
