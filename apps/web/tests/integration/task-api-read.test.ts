import {
  projectPeopleResponseSchema,
  taskActivityResponseSchema,
  taskDetailResponseSchema,
  taskListResponseSchema,
} from "@dotteam/shared/contracts/tasks";
import { and, eq } from "drizzle-orm";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { project } from "../../src/db/schema";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import { expectApiError } from "../helpers/api-envelope";
import { TEST_OWNER } from "../helpers/auth-fixtures";
import { insertFileEvidence, insertSyntheticFileRows } from "../helpers/files-evidence";
import { PROJECT_USERS, memberName, type ProjectApiMember } from "../helpers/project-fixture";
import {
  TASK_PROJECTS,
  TASK_USERS,
  envelopeWithoutRequestId,
  insertTasks,
  resetTaskRows,
  setupTaskApiFixture,
  taskApi,
  type TaskApiFixture,
} from "../helpers/task-api-fixture";

// TASK-060 reads through the TASK-050 predicate (AC-14, hidden = absent):
// the task detail with checklist, evidence, blockers, derived `blocked`,
// `needsReassignment` and role-permitted `allowedActions`; the filtered
// project task list; the task activity; and the project people picker
// (active members who see the project, names only, never an email).

let fixture: TaskApiFixture;

const NOT_FOUND_ENVELOPE = {
  status: 404,
  body: { ok: false, error: "NOT_FOUND", message: "The requested resource was not found." },
};

beforeAll(async () => {
  fixture = await setupTaskApiFixture();
});

beforeEach(async () => {
  await resetTaskRows();
});

const T = Object.freeze({
  main: "task-read-main",
  inactive: "task-read-inactive",
  done: "task-read-done",
  review: "task-read-review",
  closed: "task-read-closed",
  hidden: "task-read-hidden",
});

async function seedReadFixture(): Promise<{ fileRevisionId: string }> {
  await insertTasks([
    {
      id: T.main,
      projectId: TASK_PROJECTS.x,
      title: "Synthetic Launch plan",
      status: "in_progress",
      priority: 1,
      assigneeUserId: TASK_USERS.staffX,
      reviewerUserId: TASK_USERS.staffX2,
      createdByUserId: PROJECT_USERS.directorX,
      dueDate: "2027-01-08",
    },
    {
      id: T.inactive,
      projectId: TASK_PROJECTS.x,
      title: "Synthetic handover",
      status: "ready",
      priority: 0,
      assigneeUserId: PROJECT_USERS.suspendedDirector,
      createdByUserId: PROJECT_USERS.directorX,
    },
    {
      id: T.done,
      projectId: TASK_PROJECTS.x,
      title: "Synthetic finished launch",
      status: "done",
      priority: 3,
      assigneeUserId: TASK_USERS.staffX2,
      createdByUserId: PROJECT_USERS.directorX,
    },
    {
      id: T.review,
      projectId: TASK_PROJECTS.x,
      title: "Synthetic review",
      status: "in_review",
      assigneeUserId: TASK_USERS.staffX2,
      reviewerUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
      dueDate: "2027-01-02",
    },
    {
      id: T.closed,
      projectId: TASK_PROJECTS.closed,
      status: "in_progress",
      assigneeUserId: TASK_USERS.staffX,
      createdByUserId: PROJECT_USERS.directorX,
    },
    { id: T.hidden, projectId: TASK_PROJECTS.y, createdByUserId: PROJECT_USERS.ctoY },
  ]);
  const fileRevisionId = await insertSyntheticFileRows("task-read-file", PROJECT_USERS.staffX);
  await insertFileEvidence({ taskId: T.main, fileRevisionId, addedByUserId: PROJECT_USERS.staffX });
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO task_checklist_item (id, task_id, label, required, position, completed_at, completed_by_user_id)
       VALUES ('check-a', ?, 'Criteria met', 1, 0, '2026-12-20T09:00:00Z', ?),
              ('check-b', ?, 'Nice to have', 0, 1, NULL, NULL)`,
    ).bind(T.main, PROJECT_USERS.staffX, T.main),
    env.DB.prepare(
      `INSERT INTO task_evidence (id, task_id, kind, url, label, added_by_user_id, created_at, withdrawn_at, withdrawn_by_user_id)
       VALUES ('evidence-url', ?, 'external_url', 'https://example.invalid/pr/1', 'PR', ?, '2026-12-21T09:00:00Z',
               '2026-12-21T10:00:00Z', ?)`,
    ).bind(T.main, PROJECT_USERS.staffX, PROJECT_USERS.staffX),
    env.DB.prepare(
      `INSERT INTO blocker (id, task_id, project_id, raised_by_user_id, owner_user_id, impact, next_action, follow_up_date, required, critical, status)
       VALUES ('blocker-main', ?, ?, ?, ?, 'Vendor access missing', 'Ask vendor', '2027-01-05', 1, 0, 'open'),
              ('blocker-done', ?, ?, ?, ?, 'Old issue', 'None', '2027-01-05', 0, 0, 'mitigating')`,
    ).bind(
      T.main,
      TASK_PROJECTS.x,
      PROJECT_USERS.staffX,
      PROJECT_USERS.directorX,
      T.done,
      TASK_PROJECTS.x,
      PROJECT_USERS.staffX,
      PROJECT_USERS.directorX,
    ),
  ]);
  return { fileRevisionId };
}

async function getDetail(member: ProjectApiMember, taskId: string) {
  const response = await taskApi(member, `/api/v1/tasks/${taskId}`);
  expect(response.status).toBe(200);
  return taskDetailResponseSchema.parse(await response.json()).task;
}

describe("GET /api/v1/tasks/:taskId", () => {
  it("returns fields, checklist, evidence with file metadata, blockers and the derived flags", async () => {
    const { fileRevisionId } = await seedReadFixture();
    const detail = await getDetail(fixture.directorX, T.main);
    expect(detail).toMatchObject({
      id: T.main,
      projectId: TASK_PROJECTS.x,
      title: "Synthetic Launch plan",
      status: "in_progress",
      priority: 1,
      assignee: { id: TASK_USERS.staffX, name: memberName(TASK_USERS.staffX) },
      reviewer: { id: TASK_USERS.staffX2, name: memberName(TASK_USERS.staffX2) },
      dueDate: "2027-01-08",
      blocked: true,
      needsReassignment: false,
      version: 1,
      description: "",
      createdBy: { id: PROJECT_USERS.directorX, name: memberName(PROJECT_USERS.directorX) },
    });
    expect(detail.checklist).toEqual([
      {
        id: "check-a",
        label: "Criteria met",
        required: true,
        position: 0,
        completedAt: "2026-12-20T09:00:00Z",
        completedBy: { id: PROJECT_USERS.staffX, name: memberName(PROJECT_USERS.staffX) },
        version: 1,
      },
      { id: "check-b", label: "Nice to have", required: false, position: 1, completedAt: null, completedBy: null, version: 1 },
    ]);
    expect(detail.evidence).toHaveLength(2);
    expect(detail.evidence).toContainEqual({
      id: "evidence-url",
      kind: "external_url",
      label: "PR",
      url: "https://example.invalid/pr/1",
      file: null,
      addedBy: { id: PROJECT_USERS.staffX, name: memberName(PROJECT_USERS.staffX) },
      createdAt: "2026-12-21T09:00:00Z",
      withdrawnAt: "2026-12-21T10:00:00Z",
      version: 1,
    });
    expect(detail.evidence.find((item) => item.kind === "file_revision")?.file).toEqual({
      fileId: "task-read-file",
      revisionId: fileRevisionId,
      revisionNumber: 1,
      filename: "synthetic.png",
      contentType: "image/png",
      byteSize: 64,
      deleted: false,
    });
    expect(detail.blockers).toEqual([
      {
        id: "blocker-main",
        status: "open",
        impact: "Vendor access missing",
        required: true,
        critical: false,
        owner: { id: PROJECT_USERS.directorX, name: memberName(PROJECT_USERS.directorX) },
        followUpDate: "2027-01-05",
        createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      },
    ]);
  });

  it("flags an inactive assignee for reassignment and never marks a terminal task blocked", async () => {
    await seedReadFixture();
    expect(await getDetail(fixture.directorX, T.inactive)).toMatchObject({ needsReassignment: true, blocked: false });
    expect(await getDetail(fixture.directorX, T.done)).toMatchObject({ needsReassignment: false, blocked: false });
  });

  it("returns role-permitted allowedActions", async () => {
    await seedReadFixture();
    expect((await getDetail(fixture.directorX, T.main)).allowedActions).toEqual({
      edit: ["title", "description", "priority", "startDate", "dueDate", "reviewerUserId"],
      assign: true,
      unassign: false,
      transitions: ["in_review", "canceled"],
      raiseBlocker: true,
      manageDependencies: true,
    });
    expect((await getDetail(fixture.staffX, T.main)).allowedActions).toEqual({
      edit: ["description"],
      assign: false,
      unassign: false,
      transitions: ["in_review"],
      raiseBlocker: true,
      manageDependencies: false,
    });
    expect((await getDetail(fixture.staffX, T.inactive)).allowedActions).toEqual({
      edit: [],
      assign: false,
      unassign: false,
      transitions: [],
      raiseBlocker: false,
      manageDependencies: false,
    });
    // The designated Staff reviewer signs off or requests changes, but cannot cancel.
    expect((await getDetail(fixture.staffX, T.review)).allowedActions).toEqual({
      edit: [],
      assign: false,
      unassign: false,
      transitions: ["in_progress", "done"],
      raiseBlocker: true,
      manageDependencies: false,
    });
    expect((await getDetail(fixture.directorX, T.review)).allowedActions.transitions).toEqual([
      "in_progress",
      "done",
      "canceled",
    ]);
    // A done task takes no new blocker (TASK-083 `raiseBlocker`), but a leader still manages its links.
    expect((await getDetail(fixture.directorX, T.done)).allowedActions).toMatchObject({
      raiseBlocker: false,
      manageDependencies: true,
    });
    expect((await getDetail(fixture.directorX, T.closed)).allowedActions).toEqual({
      edit: [],
      assign: false,
      unassign: false,
      transitions: [],
      raiseBlocker: false,
      manageDependencies: false,
    });
  });

  it("answers a hidden task with the same 404 as an absent id, also for its activity", async () => {
    await seedReadFixture();
    const hidden = await envelopeWithoutRequestId(await taskApi(fixture.staffX, `/api/v1/tasks/${T.hidden}`));
    const absent = await envelopeWithoutRequestId(await taskApi(fixture.staffX, "/api/v1/tasks/task-absent"));
    expect(hidden).toEqual(NOT_FOUND_ENVELOPE);
    expect(absent).toEqual(hidden);
    expect(await envelopeWithoutRequestId(await taskApi(fixture.staffX, `/api/v1/tasks/${T.hidden}/activity`))).toEqual(
      NOT_FOUND_ENVELOPE,
    );
    expect(await envelopeWithoutRequestId(await taskApi(fixture.staffX, "/api/v1/tasks/task-absent/activity"))).toEqual(
      NOT_FOUND_ENVELOPE,
    );
    // The CTO of team Y sees it.
    expect((await getDetail(fixture.ctoY, T.hidden)).id).toBe(T.hidden);
  });
});

async function listIds(member: ProjectApiMember, query: string, projectId: string = TASK_PROJECTS.x): Promise<string[]> {
  const response = await taskApi(member, `/api/v1/projects/${projectId}/tasks${query}`);
  expect(response.status).toBe(200);
  return taskListResponseSchema.parse(await response.json()).items.map((item) => item.id);
}

describe("GET /api/v1/projects/:projectId/tasks", () => {
  it("orders by priority, due date with undated last, then id", async () => {
    await seedReadFixture();
    expect(await listIds(fixture.staffX, "")).toEqual([T.inactive, T.main, T.review, T.done]);
  });

  it("filters by repeated status, assignee, priority and normalized title search", async () => {
    await seedReadFixture();
    expect(await listIds(fixture.staffX, "?status=done&status=in_progress")).toEqual([T.main, T.done]);
    expect(await listIds(fixture.staffX, `?assigneeUserId=${TASK_USERS.staffX2}`)).toEqual([T.review, T.done]);
    expect(await listIds(fixture.staffX, "?priority=0")).toEqual([T.inactive]);
    expect(await listIds(fixture.staffX, "?q=%20LAUNCH%20")).toEqual([T.main, T.done]);
    expect(await listIds(fixture.staffX, "?q=launch&status=done")).toEqual([T.done]);
  });

  it("returns list rows with the derived flags and no extra fields", async () => {
    await seedReadFixture();
    const response = await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?priority=1`);
    const body = taskListResponseSchema.parse(await response.json());
    expect(body.items).toEqual([
      {
        id: T.main,
        projectId: TASK_PROJECTS.x,
        title: "Synthetic Launch plan",
        status: "in_progress",
        priority: 1,
        assignee: { id: TASK_USERS.staffX, name: memberName(TASK_USERS.staffX) },
        reviewer: { id: TASK_USERS.staffX2, name: memberName(TASK_USERS.staffX2) },
        startDate: null,
        dueDate: "2027-01-08",
        blocked: true,
        needsReassignment: false,
        updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
        version: 1,
      },
    ]);
    expect(body.nextCursor).toBeNull();
  });

  it("answers a hidden project with the same 404 as an absent id", async () => {
    await seedReadFixture();
    const hidden = await envelopeWithoutRequestId(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.y}/tasks`),
    );
    const absent = await envelopeWithoutRequestId(await taskApi(fixture.staffX, "/api/v1/projects/project-absent/tasks"));
    expect(hidden).toEqual(NOT_FOUND_ENVELOPE);
    expect(absent).toEqual(hidden);
    expect(await listIds(fixture.ctoY, "", TASK_PROJECTS.y)).toEqual([T.hidden]);
  });

  it("answers 422 for an unknown status, priority or limit", async () => {
    await expectApiError(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?status=blocked`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { status: [expect.any(String) as string] } },
    );
    await expectApiError(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?priority=4`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { priority: ["Choose a priority from 0 to 3."] } },
    );
    await expectApiError(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.x}/tasks?limit=101`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { limit: [expect.any(String) as string] } },
    );
  });
});

describe("GET /api/v1/tasks/:taskId/activity", () => {
  it("lists entries newest first with the actor's name, paged by a signed cursor", async () => {
    await seedReadFixture();
    await env.DB.prepare(
      `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, reason, created_at)
       VALUES ('activity-1', ?1, ?2, ?3, 'created', NULL, NULL, NULL, '2026-12-20T08:00:00Z'),
              ('activity-2', ?1, ?2, ?4, 'status_changed', 'ready', 'in_progress', NULL, '2026-12-20T09:00:00Z'),
              ('activity-3', ?1, ?2, ?3, 'updated', NULL, NULL, NULL, '2026-12-20T09:00:00Z')`,
    )
      .bind(T.main, TASK_PROJECTS.x, PROJECT_USERS.directorX, PROJECT_USERS.staffX)
      .run();
    const first = taskActivityResponseSchema.parse(
      await (await taskApi(fixture.staffX, `/api/v1/tasks/${T.main}/activity?limit=2`)).json(),
    );
    expect(first.items.map((item) => item.id)).toEqual(["activity-3", "activity-2"]);
    expect(first.items[1]).toEqual({
      id: "activity-2",
      kind: "status_changed",
      actor: { id: PROJECT_USERS.staffX, name: memberName(PROJECT_USERS.staffX) },
      fromStatus: "ready",
      toStatus: "in_progress",
      reason: null,
      createdAt: "2026-12-20T09:00:00Z",
    });
    const second = taskActivityResponseSchema.parse(
      await (
        await taskApi(
          fixture.staffX,
          `/api/v1/tasks/${T.main}/activity?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        )
      ).json(),
    );
    expect(second.items.map((item) => item.id)).toEqual(["activity-1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("orders entries of the same second by insertion, not by id, also across a page boundary", async () => {
    await seedReadFixture();
    // Inserted z, m, a within one second: the newest is `activity-a`, whose id sorts first.
    for (const [id, toStatus] of [
      ["activity-z", "in_progress"],
      ["activity-m", "in_review"],
      ["activity-a", "done"],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO task_activity (id, task_id, project_id, actor_user_id, kind, from_status, to_status, reason, created_at)
         VALUES (?1, ?2, ?3, ?4, 'status_changed', NULL, ?5, NULL, '2026-12-20T10:00:00Z')`,
      )
        .bind(id, T.main, TASK_PROJECTS.x, PROJECT_USERS.staffX, toStatus)
        .run();
    }
    const first = taskActivityResponseSchema.parse(
      await (await taskApi(fixture.staffX, `/api/v1/tasks/${T.main}/activity?limit=2`)).json(),
    );
    expect(first.items.map((item) => item.id)).toEqual(["activity-a", "activity-m"]);
    const second = taskActivityResponseSchema.parse(
      await (
        await taskApi(
          fixture.staffX,
          `/api/v1/tasks/${T.main}/activity?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        )
      ).json(),
    );
    expect(second.items.map((item) => item.id)).toEqual(["activity-z"]);
    expect(second.nextCursor).toBeNull();
  });
});

async function peopleOf(member: ProjectApiMember, projectId: string): Promise<{ text: string; ids: string[] }> {
  const response = await taskApi(member, `/api/v1/projects/${projectId}/people?limit=100`);
  expect(response.status).toBe(200);
  const text = await response.text();
  const body = projectPeopleResponseSchema.parse(JSON.parse(text));
  return { text, ids: body.items.map((item) => item.id) };
}

describe("GET /api/v1/projects/:projectId/people", () => {
  it("lists active members who see the project by name, excluding other teams, with names only", async () => {
    const { text, ids } = await peopleOf(fixture.staffX, TASK_PROJECTS.x);
    expect(ids.toSorted()).toEqual(
      [fixture.owner.userId, PROJECT_USERS.directorX, PROJECT_USERS.staffX, TASK_USERS.staffX2].toSorted(),
    );
    expect(ids).not.toContain(PROJECT_USERS.ctoY);
    expect(ids).not.toContain(PROJECT_USERS.staffZ);
    expect(ids).not.toContain(PROJECT_USERS.suspendedDirector);
    expect(text).not.toContain("@");
    expect(text).not.toContain("email");
    const body = projectPeopleResponseSchema.parse(JSON.parse(text));
    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(["id", "name"]);
    }
    expect(body.items.find((item) => item.id === fixture.owner.userId)?.name).toBe(TEST_OWNER.name);
    expect((await peopleOf(fixture.ctoY, TASK_PROJECTS.y)).ids.toSorted()).toEqual(
      [fixture.owner.userId, PROJECT_USERS.ctoY].toSorted(),
    );
  });

  it("matches the TASK-050 project predicate for every member", async () => {
    const db = createDb(env.DB);
    const { ids } = await peopleOf(fixture.owner, TASK_PROJECTS.x);
    const members = await env.DB.prepare("SELECT user_id FROM member").all<{ user_id: string }>();
    expect(members.results.length).toBeGreaterThan(5);
    for (const { user_id: userId } of members.results) {
      const scope = await loadActorScope(db, userId);
      const sees =
        scope !== null &&
        (
          await db
            .select({ id: project.id })
            .from(project)
            .where(and(eq(project.id, TASK_PROJECTS.x), projectVisibility(scope)))
        ).length === 1;
      expect({ userId, listed: ids.includes(userId) }).toEqual({ userId, listed: sees });
    }
  });

  it("answers a hidden project with the same 404 as an absent id", async () => {
    const hidden = await envelopeWithoutRequestId(
      await taskApi(fixture.staffX, `/api/v1/projects/${TASK_PROJECTS.y}/people`),
    );
    const absent = await envelopeWithoutRequestId(await taskApi(fixture.staffX, "/api/v1/projects/project-absent/people"));
    expect(hidden).toEqual(NOT_FOUND_ENVELOPE);
    expect(absent).toEqual(hidden);
  });
});
