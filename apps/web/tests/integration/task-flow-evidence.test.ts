import { TASK_FLOW_REJECTION_REASONS, taskItemCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { insertSyntheticFileRows } from "../helpers/files-evidence";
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
  insertUrlEvidence,
  readFlowActivity,
  tombstoneFlowFile,
  withRawProtoKey,
} from "../helpers/task-flow-fixture";
import { EVIDENCE_FILE_NOT_ALLOWED_MESSAGE } from "../../src/lib/tasks/task-evidence";

// TASK-063 evidence (DEC-022 (3), `B02-L2-08`): append-only; the assignee or a
// leader adds an http(s) URL or a revision of a live file they created;
// the adder or a leader withdraws before review; history is kept.

const T = "task-flow-e1";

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

function addAs(member: ProjectApiMember, body: unknown, idempotencyKey?: string): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${T}/evidence`, { body, idempotencyKey });
}

function withdrawAs(
  member: ProjectApiMember,
  evidenceId: string,
  body: unknown,
  idempotencyKey?: string,
): Promise<Response> {
  return flowApi(member, `/api/v1/tasks/${T}/evidence/${evidenceId}/withdraw`, { body, idempotencyKey });
}

async function expectItem(response: Response, status: 200 | 201) {
  expect(response.status).toBe(status);
  return taskItemCommandResponseSchema.parse(await response.json());
}

const URL_BODY = { kind: "external_url", url: "https://example.test/pull/42", label: "  Pull request  " };

describe("POST /api/v1/tasks/:taskId/evidence", () => {
  it("adds a URL for the assignee with one activity, audit, receipt and outbox; the task version stays", async () => {
    await seed();
    const body = await expectItem(await addAs(fixture.staffX, URL_BODY), 201);
    expect(body.version).toBe(1);
    expect(body.task.version).toBe(1);
    expect(body.task.evidence).toEqual([
      expect.objectContaining({
        id: body.itemId,
        kind: "external_url",
        url: URL_BODY.url,
        label: "Pull request",
        file: null,
        addedBy: { id: TASK_USERS.staffX, name: expect.any(String) },
        withdrawnAt: null,
      }),
    ]);
    expect((await readFlowActivity(T)).map((row) => [row.kind, row.actor_user_id])).toEqual([
      ["evidence_added", TASK_USERS.staffX],
    ]);
    expect(await countFlowLedger()).toMatchObject({ evidence: 1, auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
    expect(await expectEveryChildInItsTaskProject()).toBe(1);
  });

  it("adds a revision of a live file the actor created, pinned to that revision", async () => {
    await seed();
    const revisionId = await insertSyntheticFileRows("task-flow-own-file", TASK_USERS.staffX);
    const body = await expectItem(await addAs(fixture.staffX, { kind: "file_revision", fileRevisionId: revisionId }), 201);
    expect(body.task.evidence[0]).toMatchObject({
      kind: "file_revision",
      url: null,
      label: "",
      file: { fileId: "task-flow-own-file", revisionId, deleted: false },
    });
  });

  it("lets a leader add evidence to a task assigned to someone else", async () => {
    await seed();
    await expectItem(await addAs(fixture.directorX, URL_BODY), 201);
  });

  it.each([
    ["another member's file", async () => insertSyntheticFileRows("task-flow-other-file", TASK_USERS.staffX2)],
    [
      "a tombstoned own file",
      async () => {
        const revisionId = await insertSyntheticFileRows("task-flow-dead-file", TASK_USERS.staffX);
        await tombstoneFlowFile("task-flow-dead-file", TASK_USERS.staffX);
        return revisionId;
      },
    ],
    ["an unknown revision", async () => "task-flow-no-such-revision"],
  ])("refuses %s with 422 and writes nothing", async (_name, revision) => {
    await seed();
    const fileRevisionId = await revision();
    const ledger = await countFlowLedger();
    await expectApiError(
      await addAs(fixture.staffX, { kind: "file_revision", fileRevisionId }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { fileRevisionId: [EVIDENCE_FILE_NOT_ALLOWED_MESSAGE] } },
    );
    expect(await countFlowLedger()).toEqual(ledger);
  });

  it("refuses a leader attaching a Staff member's file", async () => {
    await seed();
    const fileRevisionId = await insertSyntheticFileRows("task-flow-staff-file", TASK_USERS.staffX);
    await expectApiError(
      await addAs(fixture.directorX, { kind: "file_revision", fileRevisionId }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { fileRevisionId: [EVIDENCE_FILE_NOT_ALLOWED_MESSAGE] } },
    );
  });

  it.each([
    ["a NUL", "https://example.test/a\u0000b"],
    ["a C0 control", "https://example.test/a\u0001b"],
    ["DEL", "https://example.test/a\u007Fb"],
    ["a C1 control", "https://example.test/a\u0085b"],
    ["whitespace", "https://example.test/a b"],
    ["an ftp scheme", "ftp://example.test/file"],
    ["user info", "https://user@example.test/"],
    ["no host", "https:///path"],
    ["2049 characters", `https://example.test/${"a".repeat(2049 - 21)}`],
  ])("refuses a URL with %s", async (_name, url) => {
    await seed();
    const response = await addAs(fixture.staffX, { kind: "external_url", url });
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string; fieldErrors: Record<string, string[]> };
    expect(body.error).toBe("VALIDATION_FAILED");
    expect(Object.keys(body.fieldErrors)).toEqual(["url"]);
    expect(await countFlowLedger()).toMatchObject({ evidence: 0, auditEvents: 0 });
  });

  it("accepts a URL of exactly 2048 characters", async () => {
    await seed();
    const url = `https://example.test/${"a".repeat(2048 - 21)}`;
    expect(url).toHaveLength(2048);
    await expectItem(await addAs(fixture.staffX, { kind: "external_url", url }), 201);
  });

  it("refuses a Staff member who is not the assignee with 403", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX2 });
    await expectApiError(await addAs(fixture.staffX, URL_BODY), 403, "FORBIDDEN");
  });

  it("refuses evidence on a closed project and writes nothing", async () => {
    await seed({ projectId: TASK_PROJECTS.closed });
    const ledger = await countFlowLedger();
    await expectApiError(await addAs(fixture.directorX, URL_BODY), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.projectClosed,
    });
    expect(await countFlowLedger()).toEqual(ledger);
  });

  it.each(["in_review", "done", "canceled"] as const)("refuses evidence while the task is %s", async (status) => {
    await seed({ status });
    await expectApiError(await addAs(fixture.staffX, URL_BODY), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.taskLocked,
    });
    expect(await countFlowLedger()).toMatchObject({ evidence: 0 });
  });

  it("answers a hidden task exactly like an absent one", async () => {
    await insertTasks([
      { id: T, projectId: TASK_PROJECTS.y, status: "in_progress", assigneeUserId: TASK_USERS.ctoY, createdByUserId: TASK_USERS.ctoY },
    ]);
    const hidden = await envelopeWithoutRequestId(await addAs(fixture.staffX, URL_BODY, "hidden"));
    const absent = await envelopeWithoutRequestId(
      await flowApi(fixture.staffX, "/api/v1/tasks/task-flow-absent/evidence", { body: URL_BODY, idempotencyKey: "absent" }),
    );
    expect(hidden).toEqual(absent);
    expect(hidden).toMatchObject({ status: 404 });
  });

  it("replays the same key and body even after the task left in_progress", async () => {
    await seed();
    const first = await expectItem(await addAs(fixture.staffX, URL_BODY, "add-key"), 201);
    await env.DB.prepare("UPDATE task SET status = 'in_review', version = 2 WHERE id = ?").bind(T).run();
    const ledger = await countFlowLedger();
    const again = await expectItem(await addAs(fixture.staffX, URL_BODY, "add-key"), 201);
    expect(again.itemId).toBe(first.itemId);
    expect(again.mutationId).toBe(first.mutationId);
    expect(await countFlowLedger()).toEqual(ledger);
    await expectApiError(
      await addAs(fixture.staffX, { ...URL_BODY, url: "https://example.test/other" }, "add-key"),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
  });

  it.each([
    ["constructor", JSON.stringify({ ...URL_BODY, constructor: 1 })],
    ["__proto__", withRawProtoKey(URL_BODY)],
  ])("answers an unknown %s field with 422 and writes nothing", async (field, bodyText) => {
    await seed();
    await expectUnknownFlowField(await addAs(fixture.staffX, bodyText), field);
    expect(await countFlowLedger()).toMatchObject({ evidence: 0, auditEvents: 0 });
  });
});

describe("POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw", () => {
  it("withdraws for the adder, keeps the row and records the activity", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    const body = await expectItem(await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }), 200);
    expect(body).toMatchObject({ itemId: evidenceId, version: 2 });
    expect(body.task.evidence).toEqual([
      expect.objectContaining({ id: evidenceId, withdrawnAt: expect.stringMatching(/Z$/), version: 2 }),
    ]);
    const row = await env.DB.prepare("SELECT withdrawn_by_user_id FROM task_evidence WHERE id = ?")
      .bind(evidenceId)
      .first<{ withdrawn_by_user_id: string }>();
    expect(row?.withdrawn_by_user_id).toBe(TASK_USERS.staffX);
    expect((await readFlowActivity(T)).map((activity) => activity.kind)).toEqual(["evidence_withdrawn"]);
    expect(await expectEveryChildInItsTaskProject()).toBe(1);
  });

  it("lets a leader withdraw another member's evidence", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    await expectItem(await withdrawAs(fixture.directorX, evidenceId, { expectedVersion: 1 }), 200);
  });

  it("refuses a Staff member who did not add it with 403", async () => {
    await seed({ assigneeUserId: TASK_USERS.staffX });
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX2);
    await expectApiError(await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }), 403, "FORBIDDEN");
  });

  it.each(["in_review", "done"] as const)("refuses a withdrawal while the task is %s", async (status) => {
    await seed({ status });
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    await expectApiError(
      await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.taskLocked },
    );
  });

  it("refuses withdrawing twice", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX, { withdrawn: true });
    await expectApiError(
      await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }),
      422,
      "TRANSITION_REJECTED",
      { reason: TASK_FLOW_REJECTION_REASONS.evidenceWithdrawn },
    );
  });

  it("answers evidence of another task with 404 and stale versions with 409", async () => {
    await seed();
    await insertTasks([
      { id: "task-flow-e2", projectId: TASK_PROJECTS.x, status: "in_progress", createdByUserId: TASK_USERS.directorX },
    ]);
    const otherEvidence = await insertUrlEvidence("task-flow-e2", TASK_USERS.staffX);
    await expectApiError(await withdrawAs(fixture.staffX, otherEvidence, { expectedVersion: 1 }), 404, "NOT_FOUND");
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    await expectApiError(await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 2 }), 409, "VERSION_CONFLICT");
  });

  it("replays a committed withdrawal with its stored time", async () => {
    await seed();
    const evidenceId = await insertUrlEvidence(T, TASK_USERS.staffX);
    const first = await expectItem(await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }, "w-key"), 200);
    const ledger = await countFlowLedger();
    const again = await expectItem(await withdrawAs(fixture.staffX, evidenceId, { expectedVersion: 1 }, "w-key"), 200);
    expect(again.mutationId).toBe(first.mutationId);
    expect(await countFlowLedger()).toEqual(ledger);
  });
});
