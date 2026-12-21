import { TASK_FLOW_REJECTION_REASONS, taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { insertFileEvidence, insertSyntheticFileRows } from "../helpers/files-evidence";
import { PROJECT_USERS } from "../helpers/project-fixture";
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
  insertOpenBlocker,
  insertUrlEvidence,
  readFlowActivity,
  readFlowNotifications,
  readFlowTask,
  tombstoneFlowFile,
  transitionAs,
  withRawProtoKey,
} from "../helpers/task-flow-fixture";

// TASK-063 `POST /api/v1/tasks/:taskId/transitions` (AC-03, AC-05, DEC-022,
// `B02-L2-06`): `transitionTask` decides authority and gates, the guarded
// task update re-checks them in SQL, the activity names the real prior
// status, and each notification reaches only its stated recipient.

const T = "task-flow-t1";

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
      status: "backlog",
      assigneeUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
      ...overrides,
    },
  ]);
}

async function expectMoved(response: Response, status: string, version: number) {
  expect(response.status).toBe(200);
  const body = taskCommandResponseSchema.parse(await response.json());
  expect(body.task.status).toBe(status);
  expect(body.version).toBe(version);
  return body;
}

describe("transition lifecycle", () => {
  it("walks triage → start → submit → request changes → submit → accept → reopen with the expected rows", async () => {
    await seed();
    const { directorX, staffX } = fixture;

    await expectMoved(await transitionAs(directorX, T, { to: "ready", expectedVersion: 1 }), "ready", 2);
    await expectMoved(await transitionAs(staffX, T, { to: "in_progress", expectedVersion: 2 }), "in_progress", 3);
    const evidence = await flowApi(staffX, `/api/v1/tasks/${T}/evidence`, {
      body: { kind: "external_url", url: "https://example.test/pull/7", label: "PR" },
    });
    expect(evidence.status).toBe(201);
    await expectMoved(await transitionAs(staffX, T, { to: "in_review", expectedVersion: 3 }), "in_review", 4);
    const changes = await expectMoved(
      await transitionAs(directorX, T, { to: "in_progress", reason: "  Add the tests  ", expectedVersion: 4 }),
      "in_progress",
      5,
    );
    // Request changes keeps the assignee and the evidence.
    expect(changes.task.assignee?.id).toBe(TASK_USERS.staffX);
    expect(changes.task.evidence).toHaveLength(1);
    expect(changes.task.evidence[0]?.withdrawnAt).toBeNull();
    await expectMoved(await transitionAs(staffX, T, { to: "in_review", expectedVersion: 5 }), "in_review", 6);
    await expectMoved(await transitionAs(directorX, T, { to: "done", expectedVersion: 6 }), "done", 7);
    const reopened = await expectMoved(
      await transitionAs(directorX, T, { to: "in_progress", reason: "Regression found", expectedVersion: 7 }),
      "in_progress",
      8,
    );
    expect(reopened.task.assignee?.id).toBe(TASK_USERS.staffX);

    const statusChanges = (await readFlowActivity(T)).filter((row) => row.kind === "status_changed");
    expect(statusChanges.map((row) => [row.from_status, row.to_status, row.reason, row.actor_user_id])).toEqual([
      ["backlog", "ready", null, TASK_USERS.directorX],
      ["ready", "in_progress", null, TASK_USERS.staffX],
      ["in_progress", "in_review", null, TASK_USERS.staffX],
      ["in_review", "in_progress", "Add the tests", TASK_USERS.directorX],
      ["in_progress", "in_review", null, TASK_USERS.staffX],
      ["in_review", "done", null, TASK_USERS.directorX],
      ["done", "in_progress", "Regression found", TASK_USERS.directorX],
    ]);
    // No reviewer: review requests go to the project's accountable owner (`B02-L2-06`).
    expect(
      (await readFlowNotifications(T)).map((row) => [row.kind, row.recipient_user_id, row.actor_user_id, row.source_version]),
    ).toEqual([
      ["review_requested", TASK_USERS.directorX, TASK_USERS.staffX, 4],
      ["changes_requested", TASK_USERS.staffX, TASK_USERS.directorX, 5],
      ["review_requested", TASK_USERS.directorX, TASK_USERS.staffX, 6],
      ["task_accepted", TASK_USERS.staffX, TASK_USERS.directorX, 7],
      ["task_reopened", TASK_USERS.staffX, TASK_USERS.directorX, 8],
    ]);
    expect(await expectEveryChildInItsTaskProject()).toBe(13);
    const ledger = await countFlowLedger();
    expect(ledger).toMatchObject({ auditEvents: 8, mutationReceipts: 8, outboxEvents: 8, evidence: 1 });
    const audit = await env.DB.prepare(
      "SELECT action, resource_version FROM audit_event WHERE resource_type = 'task' ORDER BY resource_version",
    ).all<{ action: string; resource_version: number }>();
    expect(audit.results.map((row) => row.action)).toEqual(Array(7).fill("task.transitioned"));
  });

  it("stamps status_changed_at with the server clock", async () => {
    await seed();
    const before = (await readFlowTask(T))?.status_changed_at;
    const body = await expectMoved(await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 1 }), "ready", 2);
    expect(body.task.statusChangedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(body.task.statusChangedAt >= (before ?? "")).toBe(true);
  });

  it("cancels for a leader with a reason and notifies nobody", async () => {
    await seed({ status: "in_progress" });
    await expectMoved(
      await transitionAs(fixture.directorX, T, { to: "canceled", reason: "Out of scope", expectedVersion: 1 }),
      "canceled",
      2,
    );
    expect(await readFlowNotifications(T)).toEqual([]);
  });
});

describe("review request recipients (B02-L2-06)", () => {
  it("sends review_requested only to the designated reviewer", async () => {
    await seed({ status: "in_progress", reviewerUserId: TASK_USERS.staffX2 });
    await insertUrlEvidence(T, TASK_USERS.staffX);
    await expectMoved(await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }), "in_review", 2);
    expect((await readFlowNotifications(T)).map((row) => [row.kind, row.recipient_user_id])).toEqual([
      ["review_requested", TASK_USERS.staffX2],
    ]);
  });

  it("never notifies the actor: the accountable owner submitting their own task", async () => {
    await seed({ status: "in_progress", assigneeUserId: TASK_USERS.directorX });
    await insertUrlEvidence(T, TASK_USERS.directorX);
    await expectMoved(await transitionAs(fixture.directorX, T, { to: "in_review", expectedVersion: 1 }), "in_review", 2);
    expect(await readFlowNotifications(T)).toEqual([]);
  });

  it("never notifies the actor: a leader requesting changes on a task assigned to them", async () => {
    await seed({ status: "in_review", assigneeUserId: TASK_USERS.directorX });
    await expectMoved(
      await transitionAs(fixture.directorX, T, { to: "in_progress", expectedVersion: 1 }),
      "in_progress",
      2,
    );
    expect(await readFlowNotifications(T)).toEqual([]);
  });
});

describe("submit gate (task_has_ready_evidence)", () => {
  async function expectSubmitRejected(): Promise<void> {
    const ledger = await countFlowLedger();
    await expectApiError(
      await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.evidenceRequired },
    );
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_progress", version: 1 });
  }

  it("refuses a submit with no evidence", async () => {
    await seed({ status: "in_progress" });
    await expectSubmitRejected();
  });

  it("refuses a submit with only withdrawn evidence", async () => {
    await seed({ status: "in_progress" });
    await insertUrlEvidence(T, TASK_USERS.staffX, { withdrawn: true });
    const revisionId = await insertSyntheticFileRows("task-flow-file-w", TASK_USERS.staffX);
    await insertFileEvidence({ taskId: T, fileRevisionId: revisionId, addedByUserId: TASK_USERS.staffX, withdrawn: true });
    await expectSubmitRejected();
  });

  it("refuses a submit with only tombstoned-file evidence", async () => {
    await seed({ status: "in_progress" });
    const revisionId = await insertSyntheticFileRows("task-flow-file-t", TASK_USERS.staffX);
    await insertFileEvidence({ taskId: T, fileRevisionId: revisionId, addedByUserId: TASK_USERS.staffX });
    await tombstoneFlowFile("task-flow-file-t", TASK_USERS.staffX);
    await expectSubmitRejected();
  });

  it("refuses a submit whose only checklist items are optional or incomplete required ones", async () => {
    await seed({ status: "in_progress" });
    await insertChecklistItems([
      { id: "task-flow-c1", taskId: T, required: false, completedByUserId: TASK_USERS.staffX },
      { id: "task-flow-c2", taskId: T, required: true },
      { id: "task-flow-c3", taskId: T, required: true, completedByUserId: TASK_USERS.staffX },
    ]);
    await expectSubmitRejected();
  });

  it("accepts a live file of the assignee as ready evidence", async () => {
    await seed({ status: "in_progress" });
    const revisionId = await insertSyntheticFileRows("task-flow-file-l", TASK_USERS.staffX);
    await insertFileEvidence({ taskId: T, fileRevisionId: revisionId, addedByUserId: TASK_USERS.staffX });
    await expectMoved(await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }), "in_review", 2);
  });

  it("accepts a completed required checklist as the one aggregate evidence item", async () => {
    await seed({ status: "in_progress" });
    await insertChecklistItems([
      { id: "task-flow-c1", taskId: T, required: true, completedByUserId: TASK_USERS.staffX },
      { id: "task-flow-c2", taskId: T, required: true, completedByUserId: TASK_USERS.staffX },
      { id: "task-flow-c3", taskId: T, required: false },
    ]);
    await expectMoved(await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }), "in_review", 2);
  });
});

describe("accept authority and gates", () => {
  it("refuses a Staff assignee accepting their own task with 403 and writes nothing", async () => {
    await seed({ status: "in_review" });
    const ledger = await countFlowLedger();
    await expectApiError(await transitionAs(fixture.staffX, T, { to: "done", expectedVersion: 1 }), 403, "FORBIDDEN");
    expect(await countFlowLedger()).toEqual(ledger);
    expect(await readFlowTask(T)).toMatchObject({ status: "in_review", version: 1 });
  });

  it("lets a designated Staff reviewer accept", async () => {
    await seed({ status: "in_review", assigneeUserId: TASK_USERS.staffX2, reviewerUserId: TASK_USERS.staffX });
    await expectMoved(await transitionAs(fixture.staffX, T, { to: "done", expectedVersion: 1 }), "done", 2);
    expect((await readFlowNotifications(T)).map((row) => [row.kind, row.recipient_user_id])).toEqual([
      ["task_accepted", TASK_USERS.staffX2],
    ]);
  });

  it.each([
    ["an open required", { required: true }],
    ["a mitigating required", { required: true, status: "mitigating" as const }],
    ["an open critical", { required: true, critical: true }],
  ])("refuses accept with %s blocker", async (_name, blockerOptions) => {
    await seed({ status: "in_review" });
    await insertOpenBlocker(T, TASK_USERS.staffX, blockerOptions);
    const ledger = await countFlowLedger();
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "done", expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen },
    );
    expect(await countFlowLedger()).toEqual(ledger);
  });

  it("accepts with only a non-required open blocker or a resolved required one", async () => {
    await seed({ status: "in_review" });
    await insertOpenBlocker(T, TASK_USERS.staffX, { required: false });
    await insertOpenBlocker(T, TASK_USERS.staffX, { required: true, status: "resolved" });
    await expectMoved(await transitionAs(fixture.directorX, T, { to: "done", expectedVersion: 1 }), "done", 2);
  });

  it("refuses accept while a required checklist item is incomplete", async () => {
    await seed({ status: "in_review" });
    await insertChecklistItems([{ id: "task-flow-c1", taskId: T, required: true }]);
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "done", expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.criteriaNotSatisfied },
    );
  });
});

describe("transition refusals", () => {
  it("refuses a pair transitionTask does not allow", async () => {
    await seed();
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "done", expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.transitionNotAllowed },
    );
  });

  it("needs a reason to reopen", async () => {
    await seed({ status: "done" });
    const body = await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "in_progress", reason: "   ", expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reason: ["Reopening a task requires a reason."] } },
    );
    expect(body.error).toBe("VALIDATION_FAILED");
  });

  it("needs an assignee to triage", async () => {
    await seed({ assigneeUserId: null });
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 1 }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { to: ["A task needs one accountable assignee before it is Ready."] } },
    );
  });

  it("refuses Staff triage and cancel with 403", async () => {
    await seed();
    await expectApiError(await transitionAs(fixture.staffX, T, { to: "ready", expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectApiError(
      await transitionAs(fixture.staffX, T, { to: "canceled", reason: "No", expectedVersion: 1 }),
      403,
      "FORBIDDEN",
    );
  });

  it("refuses a stale or future expectedVersion with 409", async () => {
    await seed({ version: 3 });
    await expectApiError(await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 2 }), 409, "VERSION_CONFLICT");
    await expectApiError(await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 4 }), 409, "VERSION_CONFLICT");
    expect(await readFlowTask(T)).toMatchObject({ status: "backlog", version: 3 });
  });

  it("answers a hidden task exactly like an absent one", async () => {
    await insertTasks([
      { id: T, projectId: TASK_PROJECTS.y, status: "backlog", assigneeUserId: TASK_USERS.ctoY, createdByUserId: TASK_USERS.ctoY },
    ]);
    const hidden = await envelopeWithoutRequestId(
      await transitionAs(fixture.staffX, T, { to: "ready", expectedVersion: 1 }, "hidden-key"),
    );
    const absent = await envelopeWithoutRequestId(
      await transitionAs(fixture.staffX, "task-flow-absent", { to: "ready", expectedVersion: 1 }, "absent-key"),
    );
    expect(hidden).toEqual(absent);
    expect(hidden).toMatchObject({ status: 404 });
  });

  it("refuses any transition on a closed project", async () => {
    await insertTasks([
      {
        id: T,
        projectId: TASK_PROJECTS.closed,
        status: "backlog",
        assigneeUserId: TASK_USERS.staffX,
        createdByUserId: TASK_USERS.directorX,
      },
    ]);
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.projectClosed },
    );
  });

  it("needs an Idempotency-Key and a strict body", async () => {
    await seed();
    await expectApiError(
      await flowApi(fixture.directorX, `/api/v1/tasks/${T}/transitions`, {
        body: { to: "ready", expectedVersion: 1 },
        idempotencyKey: null,
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 1, status: "done" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { status: ["This field is not accepted."] } },
    );
    await expectUnknownFlowField(
      await transitionAs(fixture.directorX, T, JSON.stringify({ to: "ready", expectedVersion: 1, constructor: 1 })),
      "constructor",
    );
    await expectUnknownFlowField(
      await transitionAs(fixture.directorX, T, withRawProtoKey({ to: "ready", expectedVersion: 1 })),
      "__proto__",
    );
    expect(await readFlowTask(T)).toMatchObject({ status: "backlog", version: 1 });
  });
});

describe("transition idempotency", () => {
  it("replays the same key and body without a second write, also after the task moved on", async () => {
    await seed({ status: "in_progress" });
    await insertUrlEvidence(T, TASK_USERS.staffX);
    const first = await expectMoved(
      await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }, "submit-key"),
      "in_review",
      2,
    );
    const ledger = await countFlowLedger();
    const again = await expectMoved(
      await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }, "submit-key"),
      "in_review",
      2,
    );
    expect(again.mutationId).toBe(first.mutationId);
    expect(await countFlowLedger()).toEqual(ledger);

    // A leader requests changes; the assignee's late retry still replays its receipt.
    await expectMoved(
      await transitionAs(fixture.directorX, T, { to: "in_progress", reason: "More", expectedVersion: 2 }),
      "in_progress",
      3,
    );
    const ledgerAfter = await countFlowLedger();
    const late = await transitionAs(fixture.staffX, T, { to: "in_review", expectedVersion: 1 }, "submit-key");
    expect(late.status).toBe(200);
    const lateBody = taskCommandResponseSchema.parse(await late.json());
    expect(lateBody.mutationId).toBe(first.mutationId);
    expect(lateBody.version).toBe(2);
    expect(lateBody.task.status).toBe("in_progress");
    expect(await countFlowLedger()).toEqual(ledgerAfter);
  });

  it("refuses the same key with another body", async () => {
    await seed();
    await expectMoved(await transitionAs(fixture.directorX, T, { to: "ready", expectedVersion: 1 }, "triage-key"), "ready", 2);
    await expectApiError(
      await transitionAs(fixture.directorX, T, { to: "canceled", reason: "No", expectedVersion: 1 }, "triage-key"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });
});

describe("child rows (builder)", () => {
  it("writes each activity and notification row in its own task's project", async () => {
    await insertTasks([
      { id: "task-flow-px", projectId: TASK_PROJECTS.x, status: "in_review", assigneeUserId: TASK_USERS.staffX, createdByUserId: TASK_USERS.directorX },
      { id: "task-flow-py", projectId: TASK_PROJECTS.y, status: "in_review", assigneeUserId: TASK_USERS.ctoY, createdByUserId: TASK_USERS.ctoY },
    ]);
    await expectMoved(await transitionAs(fixture.owner, "task-flow-px", { to: "done", expectedVersion: 1 }), "done", 2);
    await expectMoved(await transitionAs(fixture.owner, "task-flow-py", { to: "done", expectedVersion: 1 }), "done", 2);
    expect((await readFlowActivity("task-flow-px")).map((row) => row.project_id)).toEqual([TASK_PROJECTS.x]);
    expect((await readFlowActivity("task-flow-py")).map((row) => row.project_id)).toEqual([TASK_PROJECTS.y]);
    expect((await readFlowNotifications("task-flow-px")).map((row) => row.project_id)).toEqual([TASK_PROJECTS.x]);
    expect((await readFlowNotifications("task-flow-py")).map((row) => row.project_id)).toEqual([TASK_PROJECTS.y]);
    expect(await expectEveryChildInItsTaskProject()).toBe(4);
  });
});
