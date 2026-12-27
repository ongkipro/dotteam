import { taskCommandResponseSchema } from "@dotteam/shared/contracts/tasks";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UNKNOWN_FIELD_MESSAGE } from "../../src/lib/projects/project-create";
import { expectApiError } from "../helpers/api-envelope";
import { PROJECT_USERS, memberName, type ProjectApiMember } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  countTaskLedger,
  envelopeWithoutRequestId,
  expectChildrenInTaskProject,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";

// TASK-060 `POST /api/v1/projects/:projectId/tasks`: a guarded, idempotent
// `backlog` task create by any member who sees the project (`B02-L2-01`),
// leader-only priority, dates, assignee and reviewer (`B02-L2-02`,
// `B02-L2-03`), refused on a closed project (`B02-L2-05`), hidden = absent.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const EMPTY_LEDGER = {
  tasks: 0,
  activities: 0,
  notifications: 0,
  auditEvents: 0,
  mutationReceipts: 0,
  outboxEvents: 0,
};

let fixture: TaskApiFixture;

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
});

function tasksPath(projectId: string): string {
  return `/api/v1/projects/${projectId}/tasks`;
}

function createAs(
  member: ProjectApiMember,
  body: unknown,
  options: { projectId?: string; idempotencyKey?: string | null } = {},
): Promise<Response> {
  return taskApi(member, tasksPath(options.projectId ?? TASK_PROJECTS.x), {
    method: "POST",
    body,
    idempotencyKey: options.idempotencyKey === null ? undefined : (options.idempotencyKey ?? "task-create-1"),
  });
}

async function expectCreated(response: Response) {
  expect(response.status).toBe(201);
  return taskCommandResponseSchema.parse(await response.json());
}

/**
 * `body` as JSON text plus a raw `"__proto__":1` member; in an object literal
 * `__proto__` would set the prototype instead of adding a key.
 */
function withRawProtoKey(body: Record<string, unknown>): string {
  return `${JSON.stringify(body).slice(0, -1)},"__proto__":1}`;
}

/**
 * Asserts a 422 that names exactly `field`, checked by own keys:
 * `expectApiError` compares with object literals, where `__proto__` is no key.
 */
async function expectUnknownFieldNamed(response: Response, field: string): Promise<void> {
  expect(response.status).toBe(422);
  const body = (await response.json()) as {
    ok: boolean;
    error: string;
    requestId: string;
    fieldErrors: Record<string, string[]>;
  };
  expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
  expect(body.ok).toBe(false);
  expect(body.error).toBe("VALIDATION_FAILED");
  expect(response.headers.get("x-request-id")).toBe(body.requestId);
  expect(Object.keys(body.fieldErrors)).toEqual([field]);
  expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([UNKNOWN_FIELD_MESSAGE]);
}

const LEADER_BODY = {
  title: "  Synthetic   Launch Checklist ",
  description: "Synthetic description",
  priority: 1,
  startDate: "2027-01-04",
  dueDate: "2027-01-08",
  assigneeUserId: TASK_USERS.staffX,
  reviewerUserId: TASK_USERS.staffX2,
};

describe("POST /api/v1/projects/:projectId/tasks success", () => {
  it("creates a leader's assigned backlog task with activity, audit, receipt, outbox and one notification", async () => {
    const body = await expectCreated(await createAs(fixture.directorX, LEADER_BODY));

    expect(body.version).toBe(1);
    expect(body.mutationId).toMatch(UUID_PATTERN);
    expect(body.task).toEqual({
      id: expect.stringMatching(UUID_PATTERN),
      projectId: TASK_PROJECTS.x,
      projectName: "Synthetic Task Project X",
      title: "Synthetic   Launch Checklist",
      status: "backlog",
      priority: 1,
      assignee: { id: TASK_USERS.staffX, name: memberName(TASK_USERS.staffX) },
      reviewer: { id: TASK_USERS.staffX2, name: memberName(TASK_USERS.staffX2) },
      startDate: "2027-01-04",
      dueDate: "2027-01-08",
      blocked: false,
      needsReassignment: false,
      updatedAt: expect.stringMatching(INSTANT_PATTERN),
      version: 1,
      description: "Synthetic description",
      createdBy: { id: PROJECT_USERS.directorX, name: memberName(PROJECT_USERS.directorX) },
      statusChangedAt: expect.stringMatching(INSTANT_PATTERN),
      createdAt: expect.stringMatching(INSTANT_PATTERN),
      checklist: [],
      evidence: [],
      blockers: [],
      predecessors: [],
      successors: [],
      milestone: null,
      allowedActions: {
        edit: ["title", "description", "priority", "startDate", "dueDate", "reviewerUserId"],
        assign: true,
        unassign: true,
        transitions: ["ready", "canceled"],
        raiseBlocker: true,
        manageDependencies: true,
      },
    });
    expect(await countTaskLedger()).toEqual({
      tasks: 1,
      activities: 1,
      notifications: 1,
      auditEvents: 1,
      mutationReceipts: 1,
      outboxEvents: 1,
    });

    const children = await expectChildrenInTaskProject(body.task.id);
    expect(children).toEqual([
      {
        table: "notification",
        task_id: body.task.id,
        project_id: TASK_PROJECTS.x,
        actor_user_id: PROJECT_USERS.directorX,
        kind: "task_assigned",
        recipient_user_id: TASK_USERS.staffX,
      },
      {
        table: "task_activity",
        task_id: body.task.id,
        project_id: TASK_PROJECTS.x,
        actor_user_id: PROJECT_USERS.directorX,
        kind: "created",
        recipient_user_id: null,
      },
    ]);
    const stored = await env.DB.prepare(
      `SELECT t.title_normalized, t.created_by_user_id, t.last_mutation_id, a.action, a.resource_type,
              a.resource_id, o.event_type, r.idempotency_key, n.dedup_key, n.source_version
       FROM task t, audit_event a, outbox_event o, mutation_receipt r, notification n WHERE t.id = ?`,
    )
      .bind(body.task.id)
      .first();
    expect(stored).toEqual({
      title_normalized: "synthetic launch checklist",
      created_by_user_id: PROJECT_USERS.directorX,
      last_mutation_id: body.mutationId,
      action: "task.created",
      resource_type: "task",
      resource_id: body.task.id,
      event_type: "task.created",
      idempotency_key: "task-create-1",
      dedup_key: `task_assigned:${body.task.id}:1`,
      source_version: 1,
    });
  });

  it("lets Staff create an unassigned P2 backlog task with title and description only", async () => {
    const body = await expectCreated(
      await createAs(fixture.staffX, { title: "Found work", description: "Seen during a site visit" }),
    );
    expect(body.task).toMatchObject({
      title: "Found work",
      description: "Seen during a site visit",
      status: "backlog",
      priority: 2,
      assignee: null,
      reviewer: null,
      startDate: null,
      dueDate: null,
      createdBy: { id: PROJECT_USERS.staffX, name: memberName(PROJECT_USERS.staffX) },
      allowedActions: { edit: ["title", "description"], assign: false, unassign: false, transitions: [] },
    });
    expect(await countTaskLedger()).toEqual({ ...EMPTY_LEDGER, tasks: 1, activities: 1, auditEvents: 1, mutationReceipts: 1, outboxEvents: 1 });
    await expectChildrenInTaskProject(body.task.id);
  });

  it("never notifies the actor: a leader assigning themselves writes no notification", async () => {
    const body = await expectCreated(
      await createAs(fixture.directorX, { title: "Own task", assigneeUserId: PROJECT_USERS.directorX }),
    );
    expect(body.task.assignee?.id).toBe(PROJECT_USERS.directorX);
    expect((await countTaskLedger()).notifications).toBe(0);
  });

  it("replays a retry with the same key and payload, and refuses a changed payload", async () => {
    const first = await expectCreated(await createAs(fixture.directorX, LEADER_BODY));
    const replay = await expectCreated(await createAs(fixture.directorX, LEADER_BODY));
    expect(replay).toEqual(first);
    expect((await countTaskLedger()).tasks).toBe(1);
    expect((await countTaskLedger()).notifications).toBe(1);

    await expectApiError(
      await createAs(fixture.directorX, { ...LEADER_BODY, title: "Another title" }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect((await countTaskLedger()).tasks).toBe(1);
  });
});

describe("POST /api/v1/projects/:projectId/tasks refusals", () => {
  it.each([
    ["priority", { priority: 1 }],
    ["priority at its default", { priority: 2 }],
    ["startDate", { startDate: "2027-01-04" }],
    ["dueDate", { dueDate: "2027-01-08" }],
    ["a null dueDate", { dueDate: null }],
    ["assigneeUserId", { assigneeUserId: TASK_USERS.staffX }],
    ["reviewerUserId", { reviewerUserId: TASK_USERS.staffX2 }],
  ])("answers 403 when Staff sends %s", async (_name, extra) => {
    await expectApiError(await createAs(fixture.staffX, { title: "Staff task", ...extra }), 403, "FORBIDDEN");
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers 422 for an assignee who cannot see the project", async () => {
    await expectApiError(
      await createAs(fixture.directorX, { title: "Wrong team", assigneeUserId: PROJECT_USERS.staffZ }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["Choose an active member who can see this project."] } },
    );
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers 422 for a reviewer who is not an active member", async () => {
    await expectApiError(
      await createAs(fixture.directorX, {
        title: "Suspended reviewer",
        assigneeUserId: TASK_USERS.staffX,
        reviewerUserId: PROJECT_USERS.suspendedDirector,
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reviewerUserId: ["Choose an active member who can see this project."] } },
    );
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers 422 when the reviewer is the assignee", async () => {
    await expectApiError(
      await createAs(fixture.directorX, {
        title: "Self review",
        assigneeUserId: TASK_USERS.staffX,
        reviewerUserId: TASK_USERS.staffX,
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { reviewerUserId: ["The reviewer cannot be the assignee."] } },
    );
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers 422 PROJECT_CLOSED on a completed project", async () => {
    await expectApiError(
      await createAs(fixture.directorX, { title: "Late task" }, { projectId: TASK_PROJECTS.closed }),
      422,
      "VALIDATION_FAILED",
      {
        fieldErrors: { body: ["This project is closed; its tasks cannot change."] },
        reason: "PROJECT_CLOSED",
      },
    );
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers a hidden project with the same 404 as an absent id", async () => {
    const hidden = await envelopeWithoutRequestId(
      await createAs(fixture.staffX, { title: "Hidden" }, { projectId: TASK_PROJECTS.y }),
    );
    const absent = await envelopeWithoutRequestId(
      await createAs(fixture.staffX, { title: "Hidden" }, { projectId: "task-project-absent", idempotencyKey: "k2" }),
    );
    expect(hidden).toEqual({
      status: 404,
      body: { ok: false, error: "NOT_FOUND", message: "The requested resource was not found." },
    });
    expect(absent).toEqual(hidden);
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });

  it("answers 422 for a missing key, an inverted date range and an unknown field", async () => {
    await expectApiError(await createAs(fixture.directorX, { title: "No key" }, { idempotencyKey: null }), 422, "VALIDATION_FAILED", {
      fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] },
    });
    await expectApiError(
      await createAs(fixture.directorX, { title: "Dates", startDate: "2027-02-01", dueDate: "2027-01-01" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { dueDate: ["The due date cannot be before the start date."] } },
    );
    await expectApiError(
      await createAs(fixture.directorX, { title: "Status", status: "ready" }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { status: ["This field is not accepted."] } },
    );
    await expectApiError(await createAs(fixture.directorX, { title: "   " }), 422, "VALIDATION_FAILED", {
      fieldErrors: { title: ["Enter a task title."] },
    });
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });
});

describe("POST /api/v1/projects/:projectId/tasks unknown fields named like Object members", () => {
  it.each([
    ["constructor", JSON.stringify({ ...LEADER_BODY, constructor: 1 })],
    ["__proto__", withRawProtoKey(LEADER_BODY)],
  ])("answers a %s field with 422, not 503, and writes nothing", async (field, bodyText) => {
    await expectUnknownFieldNamed(await createAs(fixture.directorX, bodyText), field);
    expect(await countTaskLedger()).toEqual(EMPTY_LEDGER);
  });
});
