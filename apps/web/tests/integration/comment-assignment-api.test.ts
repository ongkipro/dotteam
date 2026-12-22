import { commentAssignmentCommandResponseSchema, commentListResponseSchema } from "@dotteam/shared/contracts/comments";
import { inboxListResponseSchema } from "@dotteam/shared/contracts/inbox";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  buildCommentAssignmentTransitionCommand,
  prepareAssignComment,
  prepareCommentAssignmentTransition,
  transitionCommentAssignment,
  type CommentAssignmentAction,
} from "../../src/lib/comments/comment-assignment";
import { prepareGuardedMutation } from "../../src/lib/guarded-mutation";
import { expectApiError } from "../helpers/api-envelope";
import {
  COMMENT_PROJECTS,
  COMMENT_TASKS,
  COMMENT_UPDATES,
  COMMENT_USERS,
  commentApi,
  insertComments,
  restoreCommentFixture,
  setUpdateStatus,
  setupCommentApiFixture,
  taskCommentsPath,
  updateCommentsPath,
  type CommentApiFixture,
  type CommentApiMember,
} from "../helpers/comment-fixture";

// TASK-082 assigned comments (`B03-L2-10`, AC-04, AC-14): any member who sees
// the project assigns a top-level comment on a task or posted update to an
// active member who sees it; `acknowledge` by the assignee or a leader;
// `resolve`/`reopen` by the assignee, the assigner or a leader (reopen with a
// reason); others 403; replies, draft-update comments and closed projects
// 422; hidden 404. The comment and its task never change; one
// `comment_assigned` item whose Inbox `resolved` follows the assignment.

const C = "comment-assign-c1";
const REPLY = "comment-assign-reply";

let fixture: CommentApiFixture;

beforeAll(async () => {
  fixture = await setupCommentApiFixture();
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM comment_assignment").run();
  await restoreCommentFixture();
  await env.DB.prepare("UPDATE project SET lifecycle = 'active'").run();
  await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(COMMENT_USERS.directorX).run();
  await insertComments([
    { id: C, taskId: COMMENT_TASKS.t, authorUserId: COMMENT_USERS.staffX2, createdAt: "2026-12-21T08:00:00Z" },
    {
      id: REPLY,
      taskId: COMMENT_TASKS.t,
      replyToCommentId: C,
      authorUserId: COMMENT_USERS.staffX,
      createdAt: "2026-12-21T08:05:00Z",
    },
  ]);
});

function assign(member: CommentApiMember, assigneeUserId: string, commentId = C, key = "assign-key") {
  return commentApi(member, `/api/v1/comments/${commentId}/assign`, {
    method: "POST",
    body: { assigneeUserId },
    idempotencyKey: key,
  });
}

function act(member: CommentApiMember, action: string, body: unknown, key = `${action}-key`, commentId = C) {
  return commentApi(member, `/api/v1/comments/${commentId}/assignment/${action}`, {
    method: "POST",
    body,
    idempotencyKey: key,
  });
}

async function expectAssignment(response: Response, status: 200 | 201 = 200) {
  expect(response.status).toBe(status);
  return commentAssignmentCommandResponseSchema.parse(await response.json());
}

/** The comment row and its task row; neither may change. */
async function threadAndTask() {
  return env.DB.batch([
    env.DB.prepare("SELECT * FROM comment ORDER BY id"),
    env.DB.prepare("SELECT * FROM task WHERE id = ?").bind(COMMENT_TASKS.t),
  ]).then((results) => results.map((result) => result.results));
}

async function assignedItem(member: CommentApiMember) {
  const response = await commentApi(member, "/api/v1/inbox?tab=action");
  expect(response.status).toBe(200);
  return inboxListResponseSchema.parse(await response.json()).items.filter((item) => item.kind === "comment_assigned");
}

describe("assigned comment lifecycle", () => {
  it("walks each role rule with thread and task unchanged while Inbox resolved toggles", async () => {
    const before = await threadAndTask();
    // Director X assigns Staff X2's comment to Staff X2; Staff X is neither assignee, assigner nor leader.
    const assigned = await expectAssignment(await assign(fixture.directorX, COMMENT_USERS.staffX2), 201);
    expect(assigned.assignment).toMatchObject({
      commentId: C,
      status: "open",
      assignee: { id: COMMENT_USERS.staffX2 },
      assignedBy: { id: COMMENT_USERS.directorX },
      version: 1,
    });
    expect(assigned.allowedActions).toEqual({ assign: false, acknowledge: true, resolve: true, reopen: false });
    const { results: items } = await env.DB.prepare(
      "SELECT recipient_user_id, kind, comment_id, actor_user_id FROM notification",
    ).all();
    expect(items).toEqual([
      { recipient_user_id: COMMENT_USERS.staffX2, kind: "comment_assigned", comment_id: C, actor_user_id: COMMENT_USERS.directorX },
    ]);
    expect(await assignedItem(fixture.staffX2)).toEqual([expect.objectContaining({ commentId: C, resolved: false })]);

    for (const action of ["acknowledge", "resolve"]) {
      await expectApiError(await act(fixture.staffX, action, { expectedVersion: 1 }), 403, "FORBIDDEN");
    }
    await expectApiError(await act(fixture.staffX, "reopen", { expectedVersion: 1, reason: "x" }), 403, "FORBIDDEN");

    const acknowledged = await expectAssignment(await act(fixture.staffX2, "acknowledge", { expectedVersion: 1 }));
    expect(acknowledged.assignment).toMatchObject({ status: "acknowledged", version: 2 });
    expect(acknowledged.assignment.acknowledgedAt).not.toBeNull();
    await expectApiError(
      await act(fixture.directorX, "acknowledge", { expectedVersion: 2 }, "ack-2"),
      422,
      "TRANSITION_REJECTED",
      { reason: "ASSIGNMENT_STATUS" },
    );

    const resolved = await expectAssignment(await act(fixture.staffX2, "resolve", { expectedVersion: 2 }));
    expect(resolved.assignment).toMatchObject({ status: "resolved", resolvedBy: { id: COMMENT_USERS.staffX2 } });
    expect(resolved.allowedActions).toEqual({ assign: false, acknowledge: false, resolve: false, reopen: true });
    expect(await assignedItem(fixture.staffX2)).toEqual([expect.objectContaining({ resolved: true })]);

    await expectApiError(await act(fixture.directorX, "reopen", { expectedVersion: 3 }), 422, "VALIDATION_FAILED", {
      fieldErrors: { reason: ["Enter a reason."] },
    });
    const reopened = await expectAssignment(
      await act(fixture.directorX, "reopen", { expectedVersion: 3, reason: "Still open" }, "reopen-2"),
    );
    expect(reopened.assignment).toMatchObject({
      status: "open",
      resolvedAt: null,
      resolvedBy: null,
      reopenReason: "Still open",
      version: 4,
    });
    expect(await assignedItem(fixture.staffX2)).toEqual([expect.objectContaining({ resolved: false })]);
    await expectApiError(
      await act(fixture.directorX, "reopen", { expectedVersion: 4, reason: "Again" }, "reopen-3"),
      422,
      "TRANSITION_REJECTED",
      { reason: "ASSIGNMENT_STATUS" },
    );
    // The owner leads: resolves straight from `open`.
    const ownerResolved = await expectAssignment(await act(fixture.owner, "resolve", { expectedVersion: 4 }));
    expect(ownerResolved.assignment.status).toBe("resolved");
    expect(await assignedItem(fixture.staffX2)).toEqual([expect.objectContaining({ resolved: true })]);

    // Still exactly one item; the thread and the task never changed.
    const { results: count } = await env.DB.prepare("SELECT COUNT(*) AS total FROM notification").all<{ total: number }>();
    expect(count[0]?.total).toBe(1);
    expect(await threadAndTask()).toEqual(before);
    const { results: operations } = await env.DB.prepare(
      "SELECT action, resource_type FROM audit_event ORDER BY resource_version",
    ).all();
    expect(operations).toEqual([
      { action: "comment.assigned", resource_type: "comment_assignment" },
      { action: "comment_assignment.acknowledged", resource_type: "comment_assignment" },
      { action: "comment_assignment.resolved", resource_type: "comment_assignment" },
      { action: "comment_assignment.reopened", resource_type: "comment_assignment" },
      { action: "comment_assignment.resolved", resource_type: "comment_assignment" },
    ]);
  });

  it("the assigner resolves and reopens but never acknowledges; assigning oneself notifies nobody", async () => {
    const assigned = await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    // The assigner's own allowedActions already leave out acknowledge.
    expect(assigned.allowedActions).toEqual({ assign: false, acknowledge: false, resolve: true, reopen: false });
    await expectApiError(await act(fixture.staffX, "acknowledge", { expectedVersion: 1 }), 403, "FORBIDDEN");
    await expectAssignment(await act(fixture.staffX, "resolve", { expectedVersion: 1 }));
    await expectAssignment(await act(fixture.staffX, "reopen", { expectedVersion: 2, reason: "Recheck" }));

    await insertComments([
      { id: "comment-self", taskId: COMMENT_TASKS.t, authorUserId: COMMENT_USERS.staffX, createdAt: "2026-12-21T09:00:00Z" },
    ]);
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX, "comment-self", "assign-self"), 201);
    const { results } = await env.DB.prepare("SELECT recipient_user_id FROM notification ORDER BY recipient_user_id").all();
    expect(results).toEqual([{ recipient_user_id: COMMENT_USERS.staffX2 }]);
  });

  it("a reply, a draft-update comment, a closed project, a second assignment and an ineligible assignee are 422", async () => {
    await expectApiError(await assign(fixture.staffX, COMMENT_USERS.staffX2, REPLY), 422, "TRANSITION_REJECTED", {
      reason: "COMMENT_IS_REPLY",
    });
    // A comment on Director X's posted update that later returned to draft.
    await insertComments([
      {
        id: "comment-on-update",
        projectUpdateId: COMMENT_UPDATES.posted,
        authorUserId: COMMENT_USERS.staffX,
        createdAt: "2026-12-21T09:00:00Z",
      },
    ]);
    await setUpdateStatus(COMMENT_UPDATES.posted, "draft");
    // Its author learns it is a draft (422); nobody else learns the comment exists (404).
    await expectApiError(
      await assign(fixture.directorX, COMMENT_USERS.staffX2, "comment-on-update"),
      422,
      "TRANSITION_REJECTED",
      { reason: "UPDATE_NOT_POSTED" },
    );
    await expectApiError(await assign(fixture.staffX, COMMENT_USERS.staffX2, "comment-on-update"), 404, "NOT_FOUND");
    await setUpdateStatus(COMMENT_UPDATES.posted, "posted");
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2, "comment-on-update", "assign-update"), 201);

    await expectApiError(
      await assign(fixture.staffX, COMMENT_USERS.staffY, C, "assign-y"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["Assign an active member who can see this project."] } },
    );
    await expectApiError(
      await assign(fixture.staffX, COMMENT_USERS.suspendedX, C, "assign-suspended"),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { assigneeUserId: ["Assign an active member who can see this project."] } },
    );
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    // The same request replays; another one meets the existing assignment.
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    await expectApiError(await assign(fixture.directorX, COMMENT_USERS.staffX, C, "assign-2"), 422, "TRANSITION_REJECTED", {
      reason: "ALREADY_ASSIGNED",
    });
    await expectApiError(
      await assign(fixture.staffX, COMMENT_USERS.directorX, C),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );

    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(COMMENT_PROJECTS.p).run();
    await insertComments([
      { id: "comment-closed", taskId: COMMENT_TASKS.t2, authorUserId: COMMENT_USERS.staffX, createdAt: "2026-12-21T10:00:00Z" },
    ]);
    await expectApiError(
      await assign(fixture.staffX, COMMENT_USERS.staffX2, "comment-closed", "assign-closed"),
      422,
      "TRANSITION_REJECTED",
      { reason: "PROJECT_CLOSED" },
    );
    await expectApiError(await act(fixture.staffX2, "acknowledge", { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: "PROJECT_CLOSED",
    });
  });

  it("a hidden project or comment is 404; a stale or future version is 409 and a replay returns the same write", async () => {
    await expectApiError(await assign(fixture.staffY, COMMENT_USERS.staffY), 404, "NOT_FOUND");
    await expectApiError(await assign(fixture.staffY, COMMENT_USERS.staffY, "comment-absent"), 404, "NOT_FOUND");
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    await expectApiError(await act(fixture.staffY, "acknowledge", { expectedVersion: 1 }), 404, "NOT_FOUND");
    // A comment without an assignment has nothing to acknowledge.
    await insertComments([
      { id: "comment-free", taskId: COMMENT_TASKS.t, authorUserId: COMMENT_USERS.staffX, createdAt: "2026-12-21T09:00:00Z" },
    ]);
    await expectApiError(await act(fixture.staffX2, "acknowledge", { expectedVersion: 1 }, "k", "comment-free"), 404, "NOT_FOUND");

    const first = await expectAssignment(await act(fixture.staffX2, "acknowledge", { expectedVersion: 1 }));
    const replay = await expectAssignment(await act(fixture.staffX2, "acknowledge", { expectedVersion: 1 }));
    expect(replay.mutationId).toBe(first.mutationId);
    await expectApiError(await act(fixture.staffX2, "resolve", { expectedVersion: 1 }), 409, "VERSION_CONFLICT");
    await expectApiError(await act(fixture.staffX2, "resolve", { expectedVersion: 5 }, "resolve-5"), 409, "VERSION_CONFLICT");
  });

  it("losing sight of the project between the checks and the write is 404 and writes nothing", async () => {
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    const prepared = await prepareCommentAssignmentTransition(env.DB, {
      actorId: COMMENT_USERS.staffX2,
      transport: "web",
      commentId: C,
      idempotencyKey: "race-ack",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      action: "acknowledge",
    });
    expect(prepared.status).toBe("ready");
    await env.DB.prepare("DELETE FROM team_membership WHERE user_id = ?").bind(COMMENT_USERS.staffX2).run();
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "NOT_FOUND" });
    const { results } = await env.DB.prepare("SELECT status, version FROM comment_assignment").all();
    expect(results).toEqual([{ status: "open", version: 1 }]);
  });

  it("closing the project or removing the assignee between pre-check and SQL batch rejects in SQL and writes nothing", async () => {
    const assignRace = await prepareAssignComment(env.DB, {
      actorId: COMMENT_USERS.staffX,
      transport: "web",
      commentId: C,
      idempotencyKey: "race-assign-assignee",
      bodyText: JSON.stringify({ assigneeUserId: COMMENT_USERS.staffX2 }),
    });
    expect(assignRace.status).toBe("ready");
    await env.DB.prepare("DELETE FROM team_membership WHERE user_id = ?").bind(COMMENT_USERS.staffX2).run();
    expect(assignRace.status === "ready" ? await assignRace.commit() : null).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { assigneeUserId: ["Assign an active member who can see this project."] },
    });
    expect((await env.DB.prepare("SELECT COUNT(*) AS total FROM comment_assignment").first<{ total: number }>())?.total).toBe(0);

    await restoreCommentFixture();
    await insertComments([
      { id: C, taskId: COMMENT_TASKS.t, authorUserId: COMMENT_USERS.staffX2, createdAt: "2026-12-21T08:00:00Z" },
    ]);
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2, C, "assign-before-close"), 201);
    const resolveRace = await prepareCommentAssignmentTransition(env.DB, {
      actorId: COMMENT_USERS.staffX2,
      transport: "web",
      commentId: C,
      idempotencyKey: "race-resolve-close",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      action: "resolve",
    });
    expect(resolveRace.status).toBe("ready");
    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(COMMENT_PROJECTS.p).run();
    expect(resolveRace.status === "ready" ? await resolveRace.commit() : null).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: "PROJECT_CLOSED",
    });
    expect(await env.DB.prepare("SELECT status, version FROM comment_assignment").all()).toMatchObject({
      results: [{ status: "open", version: 1 }],
    });
  });
});

describe("comment list with assignments", () => {
  it("adds the assignment and the reader's allowedActions to each thread, never to replies", async () => {
    await expectAssignment(await assign(fixture.directorX, COMMENT_USERS.staffX2), 201);
    const threadsOf = async (member: CommentApiMember) => {
      const response = await commentApi(member, taskCommentsPath(COMMENT_TASKS.t));
      expect(response.status).toBe(200);
      return commentListResponseSchema.parse(await response.json()).items;
    };
    const [asAssignee] = await threadsOf(fixture.staffX2);
    expect(asAssignee?.assignment).toMatchObject({ status: "open", assignee: { id: COMMENT_USERS.staffX2 } });
    expect(asAssignee?.allowedActions).toEqual({ assign: false, acknowledge: true, resolve: true, reopen: false });
    expect(asAssignee?.replies[0]).not.toHaveProperty("assignment");
    const [asOther] = await threadsOf(fixture.staffX);
    expect(asOther?.allowedActions).toEqual({ assign: false, acknowledge: false, resolve: false, reopen: false });

    await insertComments([
      { id: "comment-u", projectUpdateId: COMMENT_UPDATES.posted, authorUserId: COMMENT_USERS.staffX, createdAt: "2026-12-21T09:00:00Z" },
    ]);
    const updateResponse = await commentApi(fixture.staffX, updateCommentsPath(COMMENT_UPDATES.posted));
    const [updateThread] = commentListResponseSchema.parse(await updateResponse.json()).items;
    expect(updateThread).toMatchObject({
      id: "comment-u",
      assignment: null,
      allowedActions: { assign: true, acknowledge: false, resolve: false, reopen: false },
    });
    // A closed project offers no assignment action.
    await env.DB.prepare("UPDATE project SET lifecycle = 'canceled' WHERE id = ?").bind(COMMENT_PROJECTS.p).run();
    const [closed] = await threadsOf(fixture.directorX);
    expect(closed?.allowedActions).toEqual({ assign: false, acknowledge: false, resolve: false, reopen: false });
  });
});

describe("comment_assignment_actor_eligible decided by the guard alone", () => {
  /** Runs the guarded transition without the service's checks, at the stored version. */
  async function guarded(actorId: string, action: CommentAssignmentAction) {
    const stored = await env.DB.prepare("SELECT id, version FROM comment_assignment WHERE comment_id = ?")
      .bind(C)
      .first<{ id: string; version: number }>();
    if (stored === null) {
      throw new Error("no assignment to transition");
    }
    const prepared = await prepareGuardedMutation(
      env.DB,
      buildCommentAssignmentTransitionCommand({
        actorId,
        transport: "web",
        idempotencyKey: `guard-${action}-${actorId}-${stored.version}`,
        commentId: C,
        assignmentId: stored.id,
        action,
        expectedVersion: stored.version,
        reason: action === "reopen" ? "Recheck" : null,
        now: "2026-12-22T10:00:00Z",
      }),
    );
    return prepared.status === "resolved" ? prepared.result : prepared.commit();
  }

  const refused = { ok: false, code: "PRECONDITION_FAILED", condition: "comment_assignment_actor_eligible" };

  it("refuses a non-assignee non-leader on every transition and the assigner on acknowledge", async () => {
    // Director X assigns to Staff X2: Staff X is neither assignee, assigner nor leader.
    await expectAssignment(await assign(fixture.directorX, COMMENT_USERS.staffX2), 201);
    expect(await guarded(COMMENT_USERS.staffX, "acknowledge")).toEqual(refused);
    expect(await guarded(COMMENT_USERS.staffX, "resolve")).toEqual(refused);
    await env.DB.prepare(
      "UPDATE comment_assignment SET status = 'resolved', resolved_at = '2026-12-22T09:00:00Z', resolved_by_user_id = ?",
    )
      .bind(COMMENT_USERS.staffX2)
      .run();
    expect(await guarded(COMMENT_USERS.staffX, "reopen")).toEqual(refused);

    await env.DB.prepare("DELETE FROM notification").run();
    await env.DB.prepare("DELETE FROM comment_assignment").run();
    // Staff X assigns to Staff X2: the assigner resolves and reopens but never acknowledges.
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2, C, "assign-by-staff"), 201);
    expect(await guarded(COMMENT_USERS.staffX, "acknowledge")).toEqual(refused);
    expect(await guarded(COMMENT_USERS.staffX, "resolve")).toMatchObject({ ok: true });
    expect(await guarded(COMMENT_USERS.staffX, "reopen")).toMatchObject({ ok: true });
    expect(await guarded(COMMENT_USERS.staffX2, "acknowledge")).toMatchObject({ ok: true });
  });

  it("on a closed project an unauthorized actor is refused for authority (403), not assignability (422)", async () => {
    // Staff X assigns to Staff X2: Director X acts only as a leader.
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    const prepared = await prepareCommentAssignmentTransition(env.DB, {
      actorId: COMMENT_USERS.directorX,
      transport: "web",
      commentId: C,
      idempotencyKey: "race-closed-resolve",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      action: "resolve",
    });
    expect(prepared.status).toBe("ready");
    // Director X is demoted and the project closes before the write.
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(COMMENT_USERS.directorX).run();
    await env.DB.prepare("UPDATE project SET lifecycle = 'completed' WHERE id = ?").bind(COMMENT_PROJECTS.p).run();
    expect(await guarded(COMMENT_USERS.directorX, "resolve")).toEqual(refused);
    expect(await guarded(COMMENT_USERS.staffX, "acknowledge")).toEqual(refused);
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "FORBIDDEN" });
    await expectApiError(await act(fixture.directorX, "resolve", { expectedVersion: 1 }), 403, "FORBIDDEN");
    // The assignee still learns the project is closed.
    await expectApiError(await act(fixture.staffX2, "resolve", { expectedVersion: 1 }), 422, "TRANSITION_REJECTED", {
      reason: "PROJECT_CLOSED",
    });
    const { results } = await env.DB.prepare("SELECT status, version FROM comment_assignment").all();
    expect(results).toEqual([{ status: "open", version: 1 }]);
  });

  it("a transition's stored-data refusal is VALIDATION_FAILED, never ALREADY_ASSIGNED", async () => {
    await expectAssignment(await assign(fixture.directorX, COMMENT_USERS.staffX2), 201);
    // A clock past year 9999 renders an instant the guard's timestamp column refuses.
    const outcome = await transitionCommentAssignment(env.DB, {
      actorId: COMMENT_USERS.staffX2,
      transport: "web",
      commentId: C,
      idempotencyKey: "ack-far-future",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      action: "acknowledge",
      now: Date.UTC(10000, 0, 1),
    });
    expect(outcome).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { body: ["This assignment cannot be saved. Reload and try again."] },
    });
  });

  it("refuses a demoted leader in the guard, and maps a demotion between the checks and the write to 403", async () => {
    await expectAssignment(await assign(fixture.staffX, COMMENT_USERS.staffX2), 201);
    const prepared = await prepareCommentAssignmentTransition(env.DB, {
      actorId: COMMENT_USERS.directorX,
      transport: "web",
      commentId: C,
      idempotencyKey: "race-leader-resolve",
      bodyText: JSON.stringify({ expectedVersion: 1 }),
      action: "resolve",
    });
    expect(prepared.status).toBe("ready");
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(COMMENT_USERS.directorX).run();
    expect(await guarded(COMMENT_USERS.directorX, "acknowledge")).toEqual(refused);
    expect(prepared.status === "ready" ? await prepared.commit() : null).toEqual({ ok: false, code: "FORBIDDEN" });
    const { results } = await env.DB.prepare("SELECT status, version FROM comment_assignment").all();
    expect(results).toEqual([{ status: "open", version: 1 }]);
  });
});
