import { milestoneListResponseSchema } from "@dotteam/shared/contracts/milestones";
import { TASK_REOPEN_MAX_SUCCESSORS, taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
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
  taskApi,
  type SeededTask,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";
import {
  addDependencyAs,
  countDependencyLedger,
  insertDependencies,
  insertMilestonesWithBaseline,
  linkMilestoneTasks,
  readMilestoneState,
  readTaskStates,
} from "../helpers/task-dependency-fixture";
import { insertUrlEvidence, readFlowActivity, readFlowNotifications, transitionAs } from "../helpers/task-flow-fixture";

// TASK-083 reopen invalidation (AC-03, `B03-L2-06`): reopening `A` in
// `A → B (done) → C (in_review)` with `B` required on verified `M1` moves
// `B` and `C` to `in_progress` (evidence kept, `dependency_invalidated`,
// `task_reopened` to each assignee but never the actor) and `M1` to `active`
// with recomputed progress, all in one guarded composite; more than 20
// successors is 422 with no write; a concurrent edit, a successor completed
// or a required milestone verified after the read is 409 with no partial
// write.

const A = "reopen-a";
const B = "reopen-b";
const C = "reopen-c";
const D = "reopen-d-in-progress";
const E = "reopen-e-behind-d";
const M1 = "reopen-m1";
const M2 = "reopen-m2";
const REASON = "Regression found";

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
});

function task(id: string, status: SeededTask["status"], extra: Partial<SeededTask> = {}): SeededTask {
  return { id, projectId: TASK_PROJECTS.x, status, createdByUserId: PROJECT_USERS.directorX, ...extra };
}

function link(id: string, predecessorTaskId: string, successorTaskId: string) {
  return { id, projectId: TASK_PROJECTS.x, predecessorTaskId, successorTaskId, createdByUserId: PROJECT_USERS.directorX };
}

interface ChainMilestones {
  m2Status: "active" | "verified";
  m1Links: { taskId: string; required: boolean }[];
  m2Links: { taskId: string; required: boolean }[];
}

/**
 * `A → B (done) → C (in_review)`, `A → D (in_progress) → E (done)`; by
 * default `B` required on verified `M1` (weight 40) and `M2` (60) active.
 */
async function seedChain(
  milestones: ChainMilestones = { m2Status: "active", m1Links: [{ taskId: B, required: true }], m2Links: [] },
): Promise<string> {
  await insertTasks([
    task(A, "done", { assigneeUserId: TASK_USERS.staffX2, reviewerUserId: TASK_USERS.staffX }),
    task(B, "done", { assigneeUserId: TASK_USERS.staffX }),
    // The actor's own task: never notified.
    task(C, "in_review", { assigneeUserId: PROJECT_USERS.directorX }),
    task(D, "in_progress", { assigneeUserId: TASK_USERS.staffX }),
    task(E, "done", { assigneeUserId: TASK_USERS.staffX }),
  ]);
  await insertDependencies([link("l-ab", A, B), link("l-bc", B, C), link("l-ad", A, D), link("l-de", D, E)]);
  await insertMilestonesWithBaseline("reopen-baseline", [
    { id: M1, projectId: TASK_PROJECTS.x, weight: 40, status: "verified", createdByUserId: PROJECT_USERS.directorX },
    { id: M2, projectId: TASK_PROJECTS.x, weight: 60, status: milestones.m2Status, createdByUserId: PROJECT_USERS.directorX },
  ]);
  await linkMilestoneTasks(M1, milestones.m1Links);
  if (milestones.m2Links.length > 0) {
    await linkMilestoneTasks(M2, milestones.m2Links);
  }
  return insertUrlEvidence(B, TASK_USERS.staffX);
}

async function readProgress() {
  const response = await taskApi(fixture.directorX, `/api/v1/projects/${TASK_PROJECTS.x}/milestones`);
  expect(response.status).toBe(200);
  const body = milestoneListResponseSchema.parse(await response.json());
  return body.progress.reportingMode === "finite" ? body.progress.progress : null;
}

function prepareReopen(actorId: string, key: string, taskId = A) {
  return prepareTransitionTask(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: key,
    bodyText: JSON.stringify({ to: "in_progress", reason: REASON, expectedVersion: 1 }),
    taskId,
  });
}

async function expectNothingWritten(evidenceId: string | null = null) {
  expect(await readTaskStates([A, B, C])).toEqual({ [A]: ["done", 1], [B]: ["done", 1], [C]: ["in_review", 1] });
  expect(await readMilestoneState(M1)).toMatchObject({ status: "verified", version: 1 });
  expect(await countDependencyLedger()).toMatchObject({
    activities: 0,
    notifications: 0,
    auditEvents: 0,
    mutationReceipts: 0,
    outboxEvents: 0,
  });
  if (evidenceId !== null) {
    const row = await env.DB.prepare("SELECT withdrawn_at FROM task_evidence WHERE id = ?").bind(evidenceId).first();
    expect(row).toEqual({ withdrawn_at: null });
  }
}

describe("Reopen invalidates dependent completions and verified milestones", () => {
  it("moves B and C to in_progress with evidence kept and M1 to active with recomputed progress, atomically", async () => {
    const evidenceId = await seedChain();
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 40 });

    const response = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(200);
    const body = taskCommandResponseSchema.parse(await response.json());
    expect([body.task.status, body.version]).toEqual(["in_progress", 2]);
    expect(body.task.successors.map((item) => [item.task.id, item.task.status])).toEqual([
      [B, "in_progress"],
      [D, "in_progress"],
    ]);

    // D was not complete, so the walk stops there and E keeps its completion.
    expect(await readTaskStates([A, B, C, D, E])).toEqual({
      [A]: ["in_progress", 2],
      [B]: ["in_progress", 2],
      [C]: ["in_progress", 2],
      [D]: ["in_progress", 1],
      [E]: ["done", 1],
    });
    expect(await readMilestoneState(M1)).toEqual({
      id: M1,
      status: "active",
      verified_at: null,
      verified_by_user_id: null,
      version: 2,
    });
    expect(await readMilestoneState(M2)).toMatchObject({ status: "active", version: 1 });
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 0 });

    // Evidence and assignee kept.
    const evidence = await env.DB.prepare("SELECT withdrawn_at FROM task_evidence WHERE id = ?").bind(evidenceId).first();
    expect(evidence).toEqual({ withdrawn_at: null });
    expect((await readTaskStates([B]))[B]).toEqual(["in_progress", 2]);

    expect((await readFlowActivity(A)).map((row) => [row.kind, row.from_status, row.to_status, row.reason])).toEqual([
      ["status_changed", "done", "in_progress", REASON],
    ]);
    expect((await readFlowActivity(B)).map((row) => [row.kind, row.from_status, row.to_status, row.reason, row.actor_user_id])).toEqual([
      ["dependency_invalidated", "done", "in_progress", REASON, PROJECT_USERS.directorX],
    ]);
    expect((await readFlowActivity(C)).map((row) => [row.kind, row.from_status, row.to_status])).toEqual([
      ["dependency_invalidated", "in_review", "in_progress"],
    ]);
    expect(await readFlowActivity(D)).toEqual([]);

    // `task_reopened` to each assignee; C is the actor's own task.
    expect((await readFlowNotifications(A)).map((row) => [row.kind, row.recipient_user_id, row.actor_user_id])).toEqual([
      ["task_reopened", TASK_USERS.staffX2, PROJECT_USERS.directorX],
    ]);
    expect((await readFlowNotifications(B)).map((row) => [row.kind, row.recipient_user_id, row.source_version])).toEqual([
      ["task_reopened", TASK_USERS.staffX, 2],
    ]);
    expect(await readFlowNotifications(C)).toEqual([]);

    // One composite: one receipt, one audit and outbox row per moved row (A, B, C, M1).
    expect(await countDependencyLedger()).toMatchObject({ mutationReceipts: 1, auditEvents: 4, outboxEvents: 4 });
    const audit = await env.DB.prepare(
      "SELECT DISTINCT mutation_id, action FROM audit_event",
    ).all<{ mutation_id: string; action: string }>();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]?.action).toBe("task.transitioned");
  });

  it("leaves a verified milestone linking an invalidated task only as optional verified", async () => {
    await seedChain({ m2Status: "active", m1Links: [{ taskId: B, required: false }], m2Links: [] });
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 40 });

    const response = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect(await readTaskStates([A, B, C])).toEqual({
      [A]: ["in_progress", 2],
      [B]: ["in_progress", 2],
      [C]: ["in_progress", 2],
    });
    expect(await readMilestoneState(M1)).toEqual({
      id: M1,
      status: "verified",
      verified_at: expect.any(String),
      verified_by_user_id: PROJECT_USERS.directorX,
      version: 1,
    });
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 40 });
    // Audit and outbox only for the three tasks.
    expect(await countDependencyLedger()).toMatchObject({ mutationReceipts: 1, auditEvents: 3, outboxEvents: 3 });
  });

  it("resets only the milestone requiring an invalidated task when another links one as optional", async () => {
    // M1 requires B; M2 (verified) links C only as optional.
    await seedChain({
      m2Status: "verified",
      m1Links: [{ taskId: B, required: true }],
      m2Links: [{ taskId: C, required: false }],
    });
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 100 });

    const response = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(200);
    expect(await readMilestoneState(M1)).toMatchObject({ status: "active", verified_at: null, version: 2 });
    expect(await readMilestoneState(M2)).toMatchObject({ status: "verified", version: 1 });
    expect(await readProgress()).toMatchObject({ kind: "known", percent: 60 });
    expect(await countDependencyLedger()).toMatchObject({ mutationReceipts: 1, auditEvents: 4, outboxEvents: 4 });
  });

  it("replays a committed reopen under the same key without writing again", async () => {
    await seedChain();
    const first = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 }, "reopen-replay");
    const firstBody = taskCommandResponseSchema.parse(await first.json());
    const replay = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 }, "reopen-replay");
    expect(replay.status).toBe(200);
    const replayBody = taskCommandResponseSchema.parse(await replay.json());
    expect([replayBody.mutationId, replayBody.version]).toEqual([firstBody.mutationId, firstBody.version]);
    await expectApiError(
      await transitionAs(fixture.directorX, A, { to: "in_progress", reason: "Other", expectedVersion: 1 }, "reopen-replay"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect(await countDependencyLedger()).toMatchObject({ mutationReceipts: 1, auditEvents: 4 });
  });

  it("lets the designated reviewer reopen, and refuses with SQL alone one replaced after the checks", async () => {
    await seedChain();
    const prepared = await prepareReopen(TASK_USERS.staffX, "reopen-reviewer-replaced");
    await env.DB.prepare("UPDATE task SET reviewer_user_id = NULL WHERE id = ?").bind(A).run();
    expect(prepared.status).toBe("ready");
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "FORBIDDEN" });
    await expectNothingWritten();

    await env.DB.prepare("UPDATE task SET reviewer_user_id = ? WHERE id = ?").bind(TASK_USERS.staffX, A).run();
    const response = await transitionAs(fixture.staffX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(200);
    // The reviewer is B's assignee and the actor: B is invalidated but not notified.
    expect(await readFlowNotifications(B)).toEqual([]);
    expect((await readTaskStates([B]))[B]).toEqual(["in_progress", 2]);
  });

  it("refuses Staff without sign-off with 403 and writes nothing", async () => {
    await seedChain();
    await env.DB.prepare("UPDATE task SET reviewer_user_id = NULL WHERE id = ?").bind(A).run();
    await expectApiError(
      await transitionAs(fixture.staffX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
    await expectNothingWritten();
  });

  it("answers a concurrent successor edit with 409 and no partial write", async () => {
    const evidenceId = await seedChain();
    const prepared = await prepareReopen(PROJECT_USERS.directorX, "reopen-successor-race");
    await env.DB.prepare("UPDATE task SET title = 'Synthetic edited', version = version + 1 WHERE id = ?").bind(C).run();
    expect(prepared.status).toBe("ready");
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readTaskStates([A, B, C])).toEqual({ [A]: ["done", 1], [B]: ["done", 1], [C]: ["in_review", 2] });
    expect(await readMilestoneState(M1)).toMatchObject({ status: "verified", version: 1 });
    expect(await countDependencyLedger()).toMatchObject({ activities: 0, notifications: 0, auditEvents: 0, mutationReceipts: 0 });
    const evidence = await env.DB.prepare("SELECT withdrawn_at FROM task_evidence WHERE id = ?").bind(evidenceId).first();
    expect(evidence).toEqual({ withdrawn_at: null });
  });

  it("answers a concurrent milestone edit with 409 and no partial write", async () => {
    await seedChain();
    const prepared = await prepareReopen(PROJECT_USERS.directorX, "reopen-milestone-race");
    await env.DB.prepare("UPDATE milestone SET name = 'Synthetic renamed', version = version + 1 WHERE id = ?").bind(M1).run();
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readTaskStates([A, B, C])).toEqual({ [A]: ["done", 1], [B]: ["done", 1], [C]: ["in_review", 1] });
    expect(await readMilestoneState(M1)).toMatchObject({ status: "verified", version: 2 });
  });

  it("answers a successor linked after the read with 409 (the link moves the predecessor's version)", async () => {
    await seedChain();
    await insertTasks([task("reopen-late", "done", { assigneeUserId: TASK_USERS.staffX })]);
    const prepared = await prepareReopen(PROJECT_USERS.directorX, "reopen-late-link");
    const linked = await addDependencyAs(fixture.directorX, "reopen-late", { predecessorTaskId: A, expectedVersion: 1 });
    expect(linked.status).toBe(201);
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readTaskStates([A, "reopen-late"])).toEqual({ [A]: ["done", 2], "reopen-late": ["done", 2] });
  });

  it("answers a required milestone verified after the read with 409 and no partial write", async () => {
    await seedChain();
    // M2 (active) requires the reopened task itself; the read finds only M1.
    await linkMilestoneTasks(M2, [{ taskId: A, required: true }]);
    const prepared = await prepareReopen(PROJECT_USERS.directorX, "reopen-verify-race");
    const verified = await taskApi(fixture.directorX, `/api/v1/projects/${TASK_PROJECTS.x}/milestones/${M2}/verify`, {
      body: { expectedVersion: 1 },
      idempotencyKey: "reopen-verify-race-m2",
    });
    expect(verified.status).toBe(200);
    expect(await readMilestoneState(M2)).toMatchObject({ status: "verified", version: 2 });

    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readTaskStates([A, B, C])).toEqual({ [A]: ["done", 1], [B]: ["done", 1], [C]: ["in_review", 1] });
    expect(await readMilestoneState(M1)).toMatchObject({ status: "verified", version: 1 });
    expect(await readMilestoneState(M2)).toMatchObject({ status: "verified", version: 2 });
    expect(await countDependencyLedger()).toMatchObject({ activities: 0, notifications: 0 });

    // A fresh read covers M2: the retry resets both milestones.
    const retry = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(retry.status).toBe(200);
    expect(await readMilestoneState(M1)).toMatchObject({ status: "active", version: 2 });
    expect(await readMilestoneState(M2)).toMatchObject({ status: "active", verified_at: null, version: 3 });
  });

  it("answers a linked successor submitted after the read with 409 and no partial write", async () => {
    await seedChain();
    // D (in_progress) stopped the walk at the read, so neither D nor E (done) is covered.
    await insertUrlEvidence(D, TASK_USERS.staffX);
    const prepared = await prepareReopen(PROJECT_USERS.directorX, "reopen-submit-race");
    const submitted = await transitionAs(fixture.staffX, D, { to: "in_review", expectedVersion: 1 });
    expect(submitted.status).toBe(200);

    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await readTaskStates([A, B, C, D, E])).toEqual({
      [A]: ["done", 1],
      [B]: ["done", 1],
      [C]: ["in_review", 1],
      [D]: ["in_review", 2],
      [E]: ["done", 1],
    });
    expect(await readMilestoneState(M1)).toMatchObject({ status: "verified", version: 1 });
    for (const taskId of [A, B, C, E]) {
      expect(await readFlowActivity(taskId)).toEqual([]);
      expect(await readFlowNotifications(taskId)).toEqual([]);
    }

    // A fresh read walks through D to E: the retry moves both.
    const retry = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(retry.status).toBe(200);
    expect(await readTaskStates([D, E])).toEqual({ [D]: ["in_progress", 3], [E]: ["in_progress", 2] });
  });
});

describe("Reopen bounds", () => {
  async function seedFanOut(count: number, withMilestones: boolean) {
    const successors = Array.from({ length: count }, (_, index) => `reopen-fan-${String(index).padStart(2, "0")}`);
    await insertTasks([
      task(A, "done", { assigneeUserId: TASK_USERS.staffX2 }),
      ...successors.map((id, index) => task(id, index % 2 === 0 ? "done" : "in_review", { assigneeUserId: TASK_USERS.staffX })),
    ]);
    await insertDependencies(successors.map((id) => link(`l-${id}`, A, id)));
    if (withMilestones) {
      const owned = [A, ...successors];
      await insertMilestonesWithBaseline(
        "reopen-fan-baseline",
        owned.map((id) => ({
          id: `m-${id}`,
          projectId: TASK_PROJECTS.x,
          weight: 1,
          status: "verified" as const,
          createdByUserId: PROJECT_USERS.directorX,
        })),
      );
      for (const id of owned) {
        await linkMilestoneTasks(`m-${id}`, [{ taskId: id, required: true }]);
      }
    }
    return successors;
  }

  it(`refuses ${TASK_REOPEN_MAX_SUCCESSORS + 1} successors with 422 before any write`, async () => {
    const successors = await seedFanOut(TASK_REOPEN_MAX_SUCCESSORS + 1, false);
    const response = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "VALIDATION_FAILED", fieldErrors: { to: [expect.stringContaining("20")] } });
    const states = await readTaskStates([A, ...successors]);
    expect(Object.values(states).every(([, version]) => version === 1)).toBe(true);
    expect(await countDependencyLedger()).toMatchObject({ activities: 0, notifications: 0, auditEvents: 0, mutationReceipts: 0 });
  });

  it(`moves exactly ${TASK_REOPEN_MAX_SUCCESSORS} successors and 21 verified milestones in one composite (42 steps, 42 children)`, async () => {
    const successors = await seedFanOut(TASK_REOPEN_MAX_SUCCESSORS, true);
    const response = await transitionAs(fixture.directorX, A, { to: "in_progress", reason: REASON, expectedVersion: 1 });
    expect(response.status).toBe(200);
    const states = await readTaskStates([A, ...successors]);
    expect(Object.values(states).every(([status, version]) => status === "in_progress" && version === 2)).toBe(true);
    const verified = await env.DB.prepare("SELECT COUNT(*) AS n FROM milestone WHERE status = 'verified'").first<{ n: number }>();
    expect(verified?.n).toBe(0);
    expect(await countDependencyLedger()).toMatchObject({
      activities: 21,
      notifications: 21,
      auditEvents: 42,
      outboxEvents: 42,
      mutationReceipts: 1,
    });
  });
});
