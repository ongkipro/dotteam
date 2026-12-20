import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { notificationChildren } from "../../src/lib/execution/notifications";
import { taskActivityChild } from "../../src/lib/execution/task-activity";
import {
  runGuardedCreate,
  runGuardedMutation,
  type GuardedCreateCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../../src/lib/guarded-mutation";
import {
  EXEC_NOW,
  EXEC_PROJECTS,
  EXEC_TASKS,
  EXEC_USERS,
  countExecutionRows,
  insertChecklistItem,
  insertProjectUpdate,
  insertTask,
  insertUrlEvidence,
  seedExecutionFixture,
  selectRows,
} from "../helpers/db-mutation-execution-fixture";

// TASK-057 activity and inbox children of the daily-execution roots: the
// builders in `src/lib/execution/` state what happened and who to tell; the
// guard binds every child's task, project, source key, source version, actor
// and dedup key from the stamped root row, never from the request.

const { owner, director, staff, reviewer, teammate, outsider } = EXEC_USERS;
const T = EXEC_TASKS.t;

interface NotificationRow {
  recipient_user_id: string;
  kind: string;
  action_required: number;
  project_id: string;
  task_id: string | null;
  blocker_id: string | null;
  comment_id: string | null;
  project_update_id: string | null;
  actor_user_id: string;
  source_version: number | null;
  dedup_key: string;
}

interface ActivityRow {
  task_id: string;
  project_id: string;
  actor_user_id: string;
  kind: string;
  from_status: string | null;
  to_status: string | null;
  reason: string | null;
}

function readNotifications(): Promise<NotificationRow[]> {
  return selectRows<NotificationRow>(
    `SELECT recipient_user_id, kind, action_required, project_id, task_id, blocker_id, comment_id,
       project_update_id, actor_user_id, source_version, dedup_key
     FROM notification ORDER BY recipient_user_id, kind`,
  );
}

function readActivity(): Promise<ActivityRow[]> {
  return selectRows<ActivityRow>(
    "SELECT task_id, project_id, actor_user_id, kind, from_status, to_status, reason FROM task_activity ORDER BY kind",
  );
}

/** The project of a task row, read from D1 for the equality assertions. */
async function projectOfTask(taskId: string): Promise<string> {
  const [row] = await selectRows<{ project_id: string }>("SELECT project_id FROM task WHERE id = ?", taskId);
  return row?.project_id ?? "";
}

/** The one notification source key a row sets, per requirement (b). */
function setSourceKeys(row: NotificationRow): string[] {
  return (["task_id", "blocker_id", "comment_id", "project_update_id"] as const).filter((key) => row[key] !== null);
}

function expectSuccess(result: GuardedMutationResult) {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result;
}

function taskCreate(overrides: Partial<GuardedCreateCommand<"task">> = {}): GuardedCreateCommand<"task"> {
  return {
    actorId: director,
    transport: "web",
    idempotencyKey: "task-create-1",
    operation: "task.created",
    resourceTable: "task",
    values: {
      project_id: EXEC_PROJECTS.p,
      title: "Synthetic task",
      title_normalized: "synthetic task",
      assignee_user_id: teammate,
    },
    children: [
      taskActivityChild({ kind: "created" }),
      ...notificationChildren("task", { actorId: director, kind: "task_assigned", recipientUserIds: [teammate] }),
    ],
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "project_accepts_task_writes" },
      { kind: "eligible_task_member", userId: teammate },
    ],
    ...overrides,
  };
}

function submitCommand(overrides: Partial<GuardedMutationCommand<"task">> = {}): GuardedMutationCommand<"task"> {
  return {
    actorId: staff,
    transport: "web",
    idempotencyKey: "submit-1",
    operation: "task.submitted_for_review",
    resourceTable: "task",
    resourceId: T,
    expectedVersion: 1,
    changes: { status: "in_review", status_changed_at: EXEC_NOW },
    children: [
      taskActivityChild({ kind: "status_changed", fromStatus: "in_progress", toStatus: "in_review", reason: "Ready" }),
      ...notificationChildren("task", { actorId: staff, kind: "review_requested", recipientUserIds: [reviewer, staff] }),
    ],
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "task_has_ready_evidence" }],
    ...overrides,
  };
}

beforeEach(async () => {
  await seedExecutionFixture();
});

describe("notificationChildren (B02-L2-17)", () => {
  it("never targets the actor, skips missing recipients and repeats no one", () => {
    expect(
      notificationChildren("task", {
        actorId: director,
        kind: "task_assigned",
        recipientUserIds: [staff, director, null, undefined, staff, reviewer],
      }),
    ).toEqual([
      { kind: "insert", table: "notification", values: { recipient_user_id: staff, kind: "task_assigned" } },
      { kind: "insert", table: "notification", values: { recipient_user_id: reviewer, kind: "task_assigned" } },
    ]);
    expect(
      notificationChildren("comment", { actorId: staff, kind: "mentioned", recipientUserIds: [staff] }),
    ).toEqual([]);
  });

  it("throws before any SQL for a kind of another source", () => {
    expect(() =>
      notificationChildren("blocker", {
        actorId: director,
        kind: "task_assigned" as unknown as "blocker_assigned",
        recipientUserIds: [staff],
      }),
    ).toThrow(TypeError);
  });

  it("carries ids only: a recipient and a kind, no title or snippet", () => {
    const [child] = notificationChildren("task", { actorId: director, kind: "task_reopened", recipientUserIds: [staff] });

    expect(Object.keys(child?.values ?? {}).sort()).toEqual(["kind", "recipient_user_id"]);
  });
});

describe("task children bound from the root row", () => {
  it("creates a task with its activity and assignment notification in the task's project", async () => {
    const created = expectSuccess(await runGuardedCreate(env.DB, taskCreate()));
    const taskId = created.result.resourceId;

    expect(await projectOfTask(taskId)).toBe(EXEC_PROJECTS.p);
    expect(await readActivity()).toEqual([
      {
        task_id: taskId,
        project_id: EXEC_PROJECTS.p,
        actor_user_id: director,
        kind: "created",
        from_status: null,
        to_status: null,
        reason: null,
      },
    ]);
    const notifications = await readNotifications();
    expect(notifications).toEqual([
      {
        recipient_user_id: teammate,
        kind: "task_assigned",
        action_required: 1,
        project_id: EXEC_PROJECTS.p,
        task_id: taskId,
        blocker_id: null,
        comment_id: null,
        project_update_id: null,
        actor_user_id: director,
        source_version: 1,
        dedup_key: `task_assigned:${taskId}:1`,
      },
    ]);
    expect(notifications.map(setSourceKeys)).toEqual([["task_id"]]);
    const [stored] = await selectRows<{ created_by_user_id: string; status: string }>(
      "SELECT created_by_user_id, status FROM task WHERE id = ?",
      taskId,
    );
    expect(stored).toEqual({ created_by_user_id: director, status: "backlog" });
  });

  it("writes a transition's activity and review request at the new source version, never to the actor", async () => {
    await insertUrlEvidence(T, "e-1");

    expectSuccess(await runGuardedMutation(env.DB, submitCommand()));

    expect(await readActivity()).toEqual([
      {
        task_id: T,
        project_id: await projectOfTask(T),
        actor_user_id: staff,
        kind: "status_changed",
        from_status: "in_progress",
        to_status: "in_review",
        reason: "Ready",
      },
    ]);
    expect(await readNotifications()).toEqual([
      expect.objectContaining({
        recipient_user_id: reviewer,
        kind: "review_requested",
        action_required: 1,
        project_id: await projectOfTask(T),
        task_id: T,
        blocker_id: null,
        comment_id: null,
        actor_user_id: staff,
        source_version: 2,
        dedup_key: `review_requested:${T}:2`,
      }),
    ]);
  });

  it.each([
    ["changes_requested", 1],
    ["task_accepted", 0],
    ["task_reopened", 0],
  ] as const)("sets action_required=%i and only task_id for %s", async (kind, actionRequired) => {
    await env.DB.prepare("UPDATE task SET status = 'in_review' WHERE id = ?").bind(T).run();
    const toStatus = kind === "task_accepted" ? "done" : "in_progress";

    expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: `task-kind-${kind}`,
        operation: `task.${kind}`,
        resourceTable: "task",
        resourceId: T,
        expectedVersion: 1,
        changes: { status: toStatus, status_changed_at: EXEC_NOW },
        children: [
          taskActivityChild({ kind: "status_changed", fromStatus: "in_review", toStatus }),
          ...notificationChildren("task", { actorId: director, kind, recipientUserIds: [staff] }),
        ],
      }),
    );

    const notifications = await readNotifications();
    expect(notifications).toEqual([
      expect.objectContaining({
        kind,
        action_required: actionRequired,
        project_id: await projectOfTask(T),
        task_id: T,
        dedup_key: `${kind}:${T}:2`,
      }),
    ]);
    expect(notifications.map(setSourceKeys)).toEqual([["task_id"]]);
  });

  it("replays a committed command without a second notification or activity row", async () => {
    await insertUrlEvidence(T, "e-1");
    const first = expectSuccess(await runGuardedMutation(env.DB, submitCommand()));
    const afterFirst = await countExecutionRows();

    const replay = expectSuccess(await runGuardedMutation(env.DB, submitCommand()));

    expect(replay).toEqual({ ok: true, replayed: true, result: first.result });
    expect(await countExecutionRows()).toEqual(afterFirst);
    expect(afterFirst).toMatchObject({ notification: 1, task_activity: 1, audit_event: 1, mutation_receipt: 1 });
  });

  it("refuses a child project, task or actor column from the request", async () => {
    const children = [
      { kind: "insert", table: "task_activity", values: { ...taskActivityChild({ kind: "created" }).values, project_id: EXEC_PROJECTS.q } },
      {
        kind: "insert",
        table: "notification",
        values: {
          recipient_user_id: staff,
          kind: "task_assigned",
          project_id: EXEC_PROJECTS.q,
          task_id: EXEC_TASKS.q,
          actor_user_id: outsider,
        },
      },
    ] as unknown as GuardedCreateCommand<"task">["children"];
    const before = await countExecutionRows();

    const result = await runGuardedCreate(env.DB, taskCreate({ children }));

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [
        { field: "children[0].values.project_id", message: "is not a column of this child table" },
        { field: "children[1].values.project_id", message: "is not a column of this child table" },
        { field: "children[1].values.task_id", message: "is not a column of this child table" },
        { field: "children[1].values.actor_user_id", message: "is not a column of this child table" },
      ],
    });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("refuses a self-notification passed past the builder, and a kind of another source", async () => {
    const before = await countExecutionRows();
    const self = await runGuardedCreate(
      env.DB,
      taskCreate({
        children: [{ kind: "insert", table: "notification", values: { recipient_user_id: director, kind: "task_assigned" } }],
      }),
    );
    const otherSource = await runGuardedCreate(
      env.DB,
      taskCreate({
        children: [
          { kind: "insert", table: "notification", values: { recipient_user_id: staff, kind: "blocker_assigned" } },
        ],
      }),
    );

    expect(self).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[0].values.recipient_user_id", message: "must not be the acting user" }],
    });
    expect(otherSource).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[0].values.kind" }],
    });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("never deletes activity or notification history through the guard", async () => {
    const result = await runGuardedMutation(env.DB, {
      ...submitCommand(),
      children: [
        { kind: "delete", table: "task_activity", where: { kind: "created" } },
      ] as unknown as GuardedMutationCommand<"task">["children"],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "children[0].kind", message: "must be insert for this child table" }],
    });
  });
});

describe("checklist, evidence and blocker children resolve through their task", () => {
  it("writes checklist activity in the item's task and project, and binds the completing actor", async () => {
    await insertChecklistItem(T, "item-1", { required: true });

    expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "complete-1",
        operation: "task.checklist_item_completed",
        resourceTable: "task_checklist_item",
        resourceId: "item-1",
        expectedVersion: 1,
        changes: { completed_at: EXEC_NOW, completed_by_user_id: staff },
        children: [taskActivityChild({ kind: "checklist_changed" })],
        rootConditions: [{ kind: "actor_sees_project" }, { kind: "task_in_statuses", statuses: ["in_progress"] }],
      }),
    );

    expect(await readActivity()).toEqual([
      expect.objectContaining({ task_id: T, project_id: await projectOfTask(T), actor_user_id: staff }),
    ]);
  });

  it("refuses a completing or withdrawing user other than the actor", async () => {
    await insertChecklistItem(T, "item-1", { required: true });
    await insertUrlEvidence(T, "e-1");

    const completed = await runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "complete-other",
      operation: "task.checklist_item_completed",
      resourceTable: "task_checklist_item",
      resourceId: "item-1",
      expectedVersion: 1,
      changes: { completed_at: EXEC_NOW, completed_by_user_id: reviewer },
    });
    const withdrawn = await runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "withdraw-other",
      operation: "task.evidence_withdrawn",
      resourceTable: "task_evidence",
      resourceId: "e-1",
      expectedVersion: 1,
      changes: { withdrawn_at: EXEC_NOW, withdrawn_by_user_id: reviewer },
    });

    expect(completed).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "changes.completed_by_user_id", message: "must be the acting user" }],
    });
    expect(withdrawn).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "changes.withdrawn_by_user_id", message: "must be the acting user" }],
    });
  });

  it("adds evidence with its activity in the task's project and the actor as the adder", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "evidence-1",
        operation: "task.evidence_added",
        resourceTable: "task_evidence",
        values: { task_id: T, kind: "external_url", url: "https://example.test/pull/7" },
        children: [taskActivityChild({ kind: "evidence_added" })],
        rootConditions: [{ kind: "actor_sees_project" }, { kind: "project_accepts_task_writes" }],
      }),
    );

    const [evidence] = await selectRows<{ added_by_user_id: string; task_id: string }>(
      "SELECT added_by_user_id, task_id FROM task_evidence WHERE id = ?",
      created.result.resourceId,
    );
    expect(evidence).toEqual({ added_by_user_id: staff, task_id: T });
    expect(await readActivity()).toEqual([
      expect.objectContaining({ kind: "evidence_added", task_id: T, project_id: await projectOfTask(T) }),
    ]);
  });

  it("raises a blocker whose project, activity and owner notification all come from its task", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: "blocker-1",
        operation: "blocker.raised",
        resourceTable: "blocker",
        values: {
          task_id: T,
          owner_user_id: staff,
          impact: "Synthetic impact",
          next_action: "Synthetic next action",
          follow_up_date: "2026-12-31",
          required: 1,
        },
        children: [
          taskActivityChild({ kind: "blocker_raised" }),
          ...notificationChildren("blocker", { actorId: director, kind: "blocker_assigned", recipientUserIds: [staff] }),
        ],
        rootConditions: [{ kind: "actor_sees_project" }, { kind: "eligible_task_member", userId: staff }],
      }),
    );
    const blockerId = created.result.resourceId;
    const taskProject = await projectOfTask(T);

    const [blocker] = await selectRows<{ project_id: string; raised_by_user_id: string }>(
      "SELECT project_id, raised_by_user_id FROM blocker WHERE id = ?",
      blockerId,
    );
    expect(blocker).toEqual({ project_id: taskProject, raised_by_user_id: director });
    expect(await readActivity()).toEqual([
      expect.objectContaining({ kind: "blocker_raised", task_id: T, project_id: taskProject }),
    ]);
    const notifications = await readNotifications();
    expect(notifications).toEqual([
      expect.objectContaining({
        recipient_user_id: staff,
        kind: "blocker_assigned",
        action_required: 1,
        project_id: taskProject,
        task_id: null,
        blocker_id: blockerId,
        source_version: 1,
        dedup_key: `blocker_assigned:${blockerId}:1`,
      }),
    ]);
    expect(notifications.map(setSourceKeys)).toEqual([["blocker_id"]]);
  });

  it("refuses a blocker project from the request", async () => {
    const result = await runGuardedCreate(env.DB, {
      actorId: director,
      transport: "web",
      idempotencyKey: "blocker-spoof",
      operation: "blocker.raised",
      resourceTable: "blocker",
      values: {
        task_id: T,
        project_id: EXEC_PROJECTS.q,
        owner_user_id: staff,
        impact: "Synthetic impact",
        next_action: "Synthetic next action",
        follow_up_date: "2026-12-31",
      } as GuardedCreateCommand<"blocker">["values"],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "values.project_id", message: "is not a writable column of blocker" }],
    });
  });
});

describe("comment children (mentions)", () => {
  function commentCreate(
    parent: { task_id: string | null; project_update_id: string | null },
    mentionUserIds: readonly string[],
  ): GuardedCreateCommand<"comment"> {
    return {
      actorId: staff,
      transport: "web",
      idempotencyKey: `comment-${parent.task_id ?? parent.project_update_id ?? ""}`,
      operation: "comment.posted",
      resourceTable: "comment",
      values: { ...parent, body: "Synthetic comment body" },
      children: [
        ...mentionUserIds.map((userId) => ({
          kind: "insert" as const,
          table: "comment_mention" as const,
          values: { user_id: userId },
        })),
        ...notificationChildren("comment", { actorId: staff, kind: "mentioned", recipientUserIds: mentionUserIds }),
      ],
      rootConditions: [
        { kind: "actor_sees_project" },
        ...mentionUserIds.map((userId) => ({ kind: "eligible_task_member" as const, userId })),
      ],
    };
  }

  it("posts a task comment whose project and mention notifications come from its task, never notifying the author", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, commentCreate({ task_id: T, project_update_id: null }, [reviewer, staff])),
    );
    const commentId = created.result.resourceId;
    const taskProject = await projectOfTask(T);

    const [comment] = await selectRows<{ project_id: string; author_user_id: string }>(
      "SELECT project_id, author_user_id FROM comment WHERE id = ?",
      commentId,
    );
    expect(comment).toEqual({ project_id: taskProject, author_user_id: staff });
    expect(await selectRows("SELECT user_id FROM comment_mention ORDER BY user_id")).toEqual([
      { user_id: reviewer },
      { user_id: staff },
    ]);
    const notifications = await readNotifications();
    expect(notifications).toEqual([
      expect.objectContaining({
        recipient_user_id: reviewer,
        kind: "mentioned",
        action_required: 0,
        project_id: taskProject,
        task_id: null,
        comment_id: commentId,
        actor_user_id: staff,
        source_version: 1,
        dedup_key: `mentioned:${T}:${commentId}`,
      }),
    ]);
    expect(notifications.map(setSourceKeys)).toEqual([["comment_id"]]);
  });

  it("posts an update comment in the update's project and refuses a request project_id", async () => {
    await insertProjectUpdate("update-1", EXEC_PROJECTS.p, director);

    const spoofed = await runGuardedCreate(env.DB, {
      ...commentCreate({ task_id: null, project_update_id: "update-1" }, [director]),
      values: {
        task_id: null,
        project_update_id: "update-1",
        project_id: EXEC_PROJECTS.q,
        body: "Spoofed project",
      } as GuardedCreateCommand<"comment">["values"],
    });
    expect(spoofed).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "values.project_id", message: "is not a writable column of comment" }],
    });

    const created = expectSuccess(
      await runGuardedCreate(env.DB, commentCreate({ task_id: null, project_update_id: "update-1" }, [director])),
    );

    const [comment] = await selectRows<{ project_id: string }>(
      "SELECT project_id FROM comment WHERE id = ?",
      created.result.resourceId,
    );
    expect(comment).toEqual({ project_id: EXEC_PROJECTS.p });
    const notifications = await readNotifications();
    expect(notifications).toEqual([
      expect.objectContaining({
        project_id: EXEC_PROJECTS.p,
        comment_id: created.result.resourceId,
        dedup_key: `mentioned:update-1:${created.result.resourceId}`,
      }),
    ]);
    expect(notifications.map(setSourceKeys)).toEqual([["comment_id"]]);
  });

  it("refuses a mention outside the project with no row written", async () => {
    const before = await countExecutionRows();

    const result = await runGuardedCreate(env.DB, commentCreate({ task_id: T, project_update_id: null }, [outsider]));

    expect(result).toEqual({
      ok: false,
      code: "PRECONDITION_FAILED",
      condition: "eligible_task_member",
      userId: outsider,
    });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("refuses a comment on another team's task as if the task were absent", async () => {
    const hidden = await runGuardedCreate(
      env.DB,
      commentCreate({ task_id: EXEC_TASKS.q, project_update_id: null }, []),
    );
    const absent = await runGuardedCreate(
      env.DB,
      commentCreate({ task_id: "exec-task-absent", project_update_id: null }, []),
    );

    expect(hidden).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "actor_sees_project" });
    expect(absent).toEqual(hidden);
  });

  it("fits 20 mentions with their conditions and children into one guarded batch", async () => {
    const extra = Array.from({ length: 17 }, (_, index) => `exec-user-mention-${index}`);
    await env.DB.batch(
      extra.flatMap((userId) => [
        env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)").bind(userId, userId, `${userId}@dotteam.test`),
        env.DB.prepare("INSERT INTO member (id, user_id, role, status) VALUES (?, ?, 'staff', 'active')").bind(
          `member-${userId}`,
          userId,
        ),
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES ('exec-team-x', ?)").bind(userId),
      ]),
    );
    const mentions = [reviewer, teammate, owner, ...extra];

    expectSuccess(await runGuardedCreate(env.DB, commentCreate({ task_id: T, project_update_id: null }, mentions)));

    expect(await countExecutionRows()).toMatchObject({ comment: 1, comment_mention: 20, notification: 20 });
  });

  it("never updates a comment through the guard (append-only)", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, commentCreate({ task_id: T, project_update_id: null }, [])),
    );

    const result = await runGuardedMutation(env.DB, {
      actorId: staff,
      transport: "web",
      idempotencyKey: "comment-edit",
      operation: "comment.edited",
      resourceTable: "comment",
      resourceId: created.result.resourceId,
      expectedVersion: 1,
      changes: {},
      children: [{ kind: "insert", table: "comment_mention", values: { user_id: reviewer } }],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "resourceTable", message: "comment rows cannot be updated through the guard" }],
    });
  });
});

describe("project update and daily check-in children", () => {
  it("posts an update with a revision copied from the row and a completed task of its own project", async () => {
    await insertTask("exec-task-done", EXEC_PROJECTS.p, { status: "done" });
    const created = expectSuccess(
      await runGuardedCreate(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "update-1",
        operation: "project_update.drafted",
        resourceTable: "project_update",
        values: {
          project_id: EXEC_PROJECTS.p,
          period_start: "2026-12-14",
          period_end: "2026-12-20",
          summary: "Synthetic week",
        },
        children: [{ kind: "insert", table: "project_update_task", values: { task_id: "exec-task-done" } }],
        rootConditions: [{ kind: "actor_sees_project" }],
      }),
    );
    const updateId = created.result.resourceId;

    expectSuccess(
      await runGuardedMutation(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "update-1-post",
        operation: "project_update.posted",
        resourceTable: "project_update",
        resourceId: updateId,
        expectedVersion: 1,
        changes: { status: "posted", posted_at: EXEC_NOW, summary: "Synthetic week, final" },
        children: [{ kind: "insert", table: "project_update_revision", values: {} }],
        rootConditions: [{ kind: "actor_sees_project" }],
      }),
    );

    expect(
      await selectRows("SELECT revision_number, period_start, period_end, summary FROM project_update_revision"),
    ).toEqual([{ revision_number: 1, period_start: "2026-12-14", period_end: "2026-12-20", summary: "Synthetic week, final" }]);
    expect(await selectRows("SELECT task_id FROM project_update_task")).toEqual([{ task_id: "exec-task-done" }]);
    const [update] = await selectRows<{ author_user_id: string }>(
      "SELECT author_user_id FROM project_update WHERE id = ?",
      updateId,
    );
    expect(update).toEqual({ author_user_id: staff });
  });

  it("refuses a completed task of another project with nothing written", async () => {
    const before = await countExecutionRows();

    const result = await runGuardedCreate(env.DB, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "update-cross",
      operation: "project_update.drafted",
      resourceTable: "project_update",
      values: {
        project_id: EXEC_PROJECTS.p,
        period_start: "2026-12-14",
        period_end: "2026-12-20",
        summary: "Synthetic week",
      },
      children: [{ kind: "insert", table: "project_update_task", values: { task_id: EXEC_TASKS.q } }],
    });

    expect(result).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: [{ field: "row", message: "violates a stored-data rule" }],
    });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("saves a check-in for the actor with its task references", async () => {
    const created = expectSuccess(
      await runGuardedCreate(env.DB, {
        actorId: staff,
        transport: "web",
        idempotencyKey: "checkin-1",
        operation: "checkin.saved",
        resourceTable: "daily_checkin",
        values: { wib_date: "2026-12-21", note: "Synthetic note" },
        children: [{ kind: "insert", table: "daily_checkin_task", values: { task_id: T, to_status: "in_review" } }],
      }),
    );

    expect(
      await selectRows("SELECT user_id, wib_date FROM daily_checkin WHERE id = ?", created.result.resourceId),
    ).toEqual([{ user_id: staff, wib_date: "2026-12-21" }]);
    expect(await selectRows("SELECT task_id, to_status FROM daily_checkin_task")).toEqual([
      { task_id: T, to_status: "in_review" },
    ]);
  });
});
