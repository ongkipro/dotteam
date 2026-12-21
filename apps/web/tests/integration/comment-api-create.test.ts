import {
  COMMENT_BODY_CONTROL_MESSAGE,
  COMMENT_BODY_EMPTY_MESSAGE,
  COMMENT_BODY_MALFORMED_MESSAGE,
  COMMENT_BODY_MAX_LENGTH,
  COMMENT_BODY_TOO_LONG_MESSAGE,
  commentListResponseSchema,
  createCommentResponseSchema,
  type CreateCommentResponse,
} from "@dotteam/shared/contracts/comments";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  MENTION_NOT_ELIGIBLE_MESSAGE,
  REPLY_TARGET_INVALID_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "../../src/lib/comments/comment-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  COMMENT_PROJECTS,
  COMMENT_TASKS,
  COMMENT_TEAMS,
  COMMENT_UPDATES,
  COMMENT_USERS,
  NO_COMMENT_ROWS,
  commentApi,
  commentMemberName,
  countCommentRows,
  insertComments,
  insertTeamMembers,
  postComment,
  removeFromTeam,
  restoreCommentFixture,
  selectCommentRows,
  setupCommentApiFixture,
  taskCommentsPath,
  updateCommentsPath,
  type CommentApiFixture,
} from "../helpers/comment-fixture";

// TASK-062 `POST /api/v1/tasks/:taskId/comments`: one guarded, idempotent
// create of an append-only plain-text comment with its mentions, one
// `mentioned` notification per mentioned member except the author, audit,
// receipt and outbox (FR-03, AC-04, AC-14, `B02-L2-12`, `B02-L2-13`).

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const T_PATH = taskCommentsPath(COMMENT_TASKS.t);
const { directorX, staffX, staffX2, suspendedX, staffY } = COMMENT_USERS;

/** Active team X members beyond the fixture, so 20 eligible members exist. */
const EXTRA_TEAM_X_MEMBERS = Array.from({ length: 17 }, (_, index) => `comment-user-extra-${index}`);

let fixture: CommentApiFixture;

beforeAll(async () => {
  fixture = await setupCommentApiFixture();
  await insertTeamMembers(COMMENT_TEAMS.x, EXTRA_TEAM_X_MEMBERS);
});

beforeEach(async () => {
  await restoreCommentFixture();
});

async function expectCreated(response: Response): Promise<CreateCommentResponse> {
  expect(response.status).toBe(201);
  return createCommentResponseSchema.parse(await response.json());
}

interface NotificationRow {
  recipient_user_id: string;
  kind: string;
  action_required: number;
  project_id: string;
  task_id: string | null;
  comment_id: string;
  project_update_id: string | null;
  actor_user_id: string;
  source_version: number;
  dedup_key: string;
}

function notificationRows(): Promise<NotificationRow[]> {
  return selectCommentRows<NotificationRow>(
    `SELECT recipient_user_id, kind, action_required, project_id, task_id, comment_id, project_update_id,
            actor_user_id, source_version, dedup_key
     FROM notification ORDER BY recipient_user_id`,
  );
}

describe("POST task comment success", () => {
  it("writes the comment, its mentions, a notification per mentioned member, one audit, receipt and outbox", async () => {
    const created = await expectCreated(
      await postComment(fixture.staffX, T_PATH, {
        body: "Synthetic note for the team",
        mentionUserIds: [staffX2, directorX],
      }),
    );
    const commentId = created.comment.id;

    expect(created.version).toBe(1);
    expect(created.mutationId).toMatch(UUID_PATTERN);
    expect(created.comment).toEqual({
      id: expect.stringMatching(UUID_PATTERN),
      replyToCommentId: null,
      author: { id: staffX, name: commentMemberName(staffX) },
      body: "Synthetic note for the team",
      mentions: [
        { id: directorX, name: commentMemberName(directorX) },
        { id: staffX2, name: commentMemberName(staffX2) },
      ],
      createdAt: expect.stringMatching(INSTANT_PATTERN),
    });
    expect(await countCommentRows()).toEqual({
      comment: 1,
      comment_mention: 2,
      notification: 2,
      audit_event: 1,
      mutation_receipt: 1,
      outbox_event: 1,
    });

    const [stored] = await selectCommentRows<Record<string, unknown>>(
      `SELECT c.project_id, c.task_id, c.project_update_id, c.reply_to_comment_id, c.author_user_id, c.version,
              c.last_mutation_id, a.action, a.actor_id, a.resource_type, a.resource_id, o.event_type, r.operation
       FROM comment c, audit_event a, outbox_event o, mutation_receipt r WHERE c.id = ?`,
      commentId,
    );
    expect(stored).toEqual({
      project_id: COMMENT_PROJECTS.p,
      task_id: COMMENT_TASKS.t,
      project_update_id: null,
      reply_to_comment_id: null,
      author_user_id: staffX,
      version: 1,
      last_mutation_id: created.mutationId,
      action: "comment.created",
      actor_id: staffX,
      resource_type: "comment",
      resource_id: commentId,
      event_type: "comment.created",
      operation: "comment.created",
    });
    expect(
      await selectCommentRows("SELECT comment_id, user_id FROM comment_mention ORDER BY user_id"),
    ).toEqual([
      { comment_id: commentId, user_id: directorX },
      { comment_id: commentId, user_id: staffX2 },
    ]);
    // Every child's project is the parent task's project; ids only, no snippet.
    expect(await notificationRows()).toEqual(
      [directorX, staffX2].map((recipient) => ({
        recipient_user_id: recipient,
        kind: "mentioned",
        action_required: 0,
        project_id: COMMENT_PROJECTS.p,
        task_id: null,
        comment_id: commentId,
        project_update_id: null,
        actor_user_id: staffX,
        source_version: 1,
        dedup_key: `mentioned:${COMMENT_TASKS.t}:${commentId}`,
      })),
    );
  });

  it("stores and returns the body verbatim, markup and surrounding whitespace included", async () => {
    const body = "  <script>alert(1)</script> **bold** [link](https://example.test) &amp; @someone\n\tsecond line  ";
    const created = await expectCreated(await postComment(fixture.staffX, T_PATH, { body }));
    expect(created.comment.body).toBe(body);
    const [stored] = await selectCommentRows<{ body: string }>(
      "SELECT body FROM comment WHERE id = ?",
      created.comment.id,
    );
    expect(stored?.body).toBe(body);

    const listed = await commentApi(fixture.staffX, T_PATH);
    expect(listed.headers.get("content-type")).toContain("application/json");
    const text = await listed.text();
    expect(text).toContain(JSON.stringify(body).slice(1, -1));
  });

  it("stores and returns emoji, non-Latin scripts and CRLF verbatim", async () => {
    const body = "Halo 👋🏽 こんにちは مرحبا\r\nbaris dua";
    const created = await expectCreated(await postComment(fixture.staffX, T_PATH, { body }));
    expect(created.comment.body).toBe(body);
    const [stored] = await selectCommentRows<{ body: string; units: number }>(
      "SELECT body, length(CAST(body AS BLOB)) AS units FROM comment WHERE id = ?",
      created.comment.id,
    );
    expect(stored?.body).toBe(body);
    expect(stored?.units).toBe(new TextEncoder().encode(body).length);
    const listed = commentListResponseSchema.parse(await (await commentApi(fixture.staffX, T_PATH)).json());
    expect(listed.items.map((thread) => thread.body)).toEqual([body]);
  });

  it("accepts a body of exactly 5000 characters and any member who sees the project", async () => {
    const body = "x".repeat(COMMENT_BODY_MAX_LENGTH);
    const created = await expectCreated(await postComment(fixture.owner, T_PATH, { body }, "owner-key"));
    expect(created.comment.body).toHaveLength(COMMENT_BODY_MAX_LENGTH);
    await expectCreated(await postComment(fixture.directorX, T_PATH, { body: "Director note" }, "director-key"));
    await expectCreated(await postComment(fixture.staffX2, T_PATH, { body: "Teammate note" }, "teammate-key"));
    expect((await countCommentRows()).comment).toBe(3);
  });

  it("records a self-mention without notifying the author", async () => {
    const created = await expectCreated(
      await postComment(fixture.staffX, T_PATH, { body: "Note to self", mentionUserIds: [staffX] }),
    );
    expect(created.comment.mentions).toEqual([{ id: staffX, name: commentMemberName(staffX) }]);
    expect(await countCommentRows()).toEqual({ ...NO_COMMENT_ROWS, comment: 1, comment_mention: 1, audit_event: 1, mutation_receipt: 1, outbox_event: 1 });
    expect(await notificationRows()).toEqual([]);

    await restoreCommentFixture();
    await expectCreated(
      await postComment(fixture.staffX, T_PATH, { body: "Self and teammate", mentionUserIds: [staffX, staffX2] }),
    );
    expect((await notificationRows()).map((row) => row.recipient_user_id)).toEqual([staffX2]);
    expect((await countCommentRows()).comment_mention).toBe(2);
  });

  it("writes 20 eligible mentions with a reply within the D1 statement limits", async () => {
    await insertComments([
      { id: "comment-top", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T08:00:00Z" },
    ]);
    const twenty = [...EXTRA_TEAM_X_MEMBERS, staffX2, directorX, fixture.owner.userId];
    expect(twenty).toHaveLength(20);
    const created = await expectCreated(
      await postComment(fixture.staffX, T_PATH, {
        body: "Reply with mentions",
        replyToCommentId: "comment-top",
        mentionUserIds: twenty,
      }),
    );
    expect(created.comment.replyToCommentId).toBe("comment-top");
    expect(created.comment.mentions).toHaveLength(20);
    // The seeded top-level comment plus the reply.
    expect(await countCommentRows()).toEqual({
      comment: 2,
      comment_mention: 20,
      notification: 20,
      audit_event: 1,
      mutation_receipt: 1,
      outbox_event: 1,
    });
  });

  it("refuses an Idempotency-Key reuse with another body and writes nothing more", async () => {
    await expectCreated(await postComment(fixture.staffX, T_PATH, { body: "First" }));
    await expectApiError(await postComment(fixture.staffX, T_PATH, { body: "Second" }), 409, "IDEMPOTENCY_CONFLICT", {
      reason: "PAYLOAD_MISMATCH",
    });
    // The same key and body on another task is another payload too.
    await expectApiError(
      await postComment(fixture.staffX, taskCommentsPath(COMMENT_TASKS.t2), { body: "First" }),
      409,
      "IDEMPOTENCY_CONFLICT",
      { reason: "PAYLOAD_MISMATCH" },
    );
    expect((await countCommentRows()).comment).toBe(1);
  });
});

describe("POST task comment replay", () => {
  it("replays the same key and payload with the same 201 body and no new row", async () => {
    const request = { body: "Replay me", mentionUserIds: [staffX2, directorX] };
    const first = await expectCreated(await postComment(fixture.staffX, T_PATH, request));
    const counts = await countCommentRows();

    const replay = await expectCreated(
      // Mentions are a set: another order is the same payload.
      await postComment(fixture.staffX, T_PATH, { ...request, mentionUserIds: [directorX, staffX2] }),
    );
    expect(replay).toEqual(first);
    expect(await countCommentRows()).toEqual(counts);
  });

  it("answers a replay with 404 once the parent is hidden from the author", async () => {
    await expectCreated(await postComment(fixture.staffX, T_PATH, { body: "Before removal" }));
    await removeFromTeam(COMMENT_TEAMS.x, staffX);
    await expectApiError(await postComment(fixture.staffX, T_PATH, { body: "Before removal" }), 404, "NOT_FOUND");
    expect((await countCommentRows()).comment).toBe(1);
  });
});

describe("POST task comment mentions", () => {
  it.each([
    ["another team's Staff", staffY],
    ["a suspended teammate", suspendedX],
    ["an unknown user", "comment-user-unknown"],
  ])("refuses a mention of %s with 422 and writes no row", async (_label, userId) => {
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, { body: "Mention", mentionUserIds: [staffX2, userId] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { mentionUserIds: [MENTION_NOT_ELIGIBLE_MESSAGE] } },
    );
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("refuses more than 20 mentions and a repeated mention", async () => {
    const many = Array.from({ length: 21 }, (_, index) => `comment-user-many-${index}`);
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, { body: "Many", mentionUserIds: many }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { mentionUserIds: ["Mention at most 20 members."] } },
    );
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, { body: "Twice", mentionUserIds: [staffX2, staffX2] }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { mentionUserIds: ["Mention each member only once."] } },
    );
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("refuses 20 distinct mentions when one of them is not eligible", async () => {
    const twenty = [...EXTRA_TEAM_X_MEMBERS.slice(1), staffY, staffX2, directorX, fixture.owner.userId];
    expect(twenty).toHaveLength(20);
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, { body: "Twenty", mentionUserIds: twenty }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { mentionUserIds: [MENTION_NOT_ELIGIBLE_MESSAGE] } },
    );
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });
});

describe("POST task comment replies", () => {
  beforeEach(async () => {
    await insertComments([
      { id: "comment-top", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T08:00:00Z" },
      {
        id: "comment-reply",
        taskId: COMMENT_TASKS.t,
        replyToCommentId: "comment-top",
        authorUserId: staffX2,
        createdAt: "2026-12-20T08:05:00Z",
      },
      { id: "comment-other-task", taskId: COMMENT_TASKS.t2, authorUserId: directorX, createdAt: "2026-12-20T08:00:00Z" },
      {
        id: "comment-on-update",
        projectUpdateId: COMMENT_UPDATES.posted,
        authorUserId: directorX,
        createdAt: "2026-12-20T08:00:00Z",
      },
      { id: "comment-hidden-task", taskId: COMMENT_TASKS.q, authorUserId: staffY, createdAt: "2026-12-20T08:00:00Z" },
    ]);
  });

  it("replies to a top-level comment on the same task", async () => {
    const created = await expectCreated(
      await postComment(fixture.staffX, T_PATH, { body: "Reply", replyToCommentId: "comment-top" }),
    );
    expect(created.comment.replyToCommentId).toBe("comment-top");
    const [stored] = await selectCommentRows<{ reply_to_comment_id: string; task_id: string }>(
      "SELECT reply_to_comment_id, task_id FROM comment WHERE id = ?",
      created.comment.id,
    );
    expect(stored).toEqual({ reply_to_comment_id: "comment-top", task_id: COMMENT_TASKS.t });
  });

  it.each([
    ["a reply (reply-to-reply)", "comment-reply"],
    ["a comment on another task (cross-parent)", "comment-other-task"],
    ["a comment on an update (cross-parent)", "comment-on-update"],
    ["a comment on a hidden task", "comment-hidden-task"],
    ["an unknown comment", "comment-unknown"],
  ])("refuses a reply to %s with 422 and writes no row", async (_label, replyToCommentId) => {
    const before = await countCommentRows();
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, { body: "Reply", replyToCommentId }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { replyToCommentId: [REPLY_TARGET_INVALID_MESSAGE] } },
    );
    expect(await countCommentRows()).toEqual(before);
  });
});

describe("POST task comment request validation", () => {
  it.each([
    ["an empty body", { body: "" }, { body: [COMMENT_BODY_EMPTY_MESSAGE] }],
    ["a whitespace-only body", { body: " \n\t " }, { body: [COMMENT_BODY_EMPTY_MESSAGE] }],
    ["a missing body", {}, { body: [COMMENT_BODY_EMPTY_MESSAGE] }],
    ["a 5001-character body", { body: "x".repeat(5001) }, { body: [COMMENT_BODY_TOO_LONG_MESSAGE] }],
    ["a NUL character", { body: "a\u0000b" }, { body: [COMMENT_BODY_CONTROL_MESSAGE] }],
    ["an escape character", { body: "a\u001bb" }, { body: [COMMENT_BODY_CONTROL_MESSAGE] }],
    ["a lone high surrogate", { body: "a\ud800b" }, { body: [COMMENT_BODY_MALFORMED_MESSAGE] }],
    ["a lone low surrogate", { body: "a\udc00" }, { body: [COMMENT_BODY_MALFORMED_MESSAGE] }],
    ["an author field", { body: "ok", authorUserId: staffX2 }, { authorUserId: [UNKNOWN_FIELD_MESSAGE] }],
    ["a project field", { body: "ok", projectId: COMMENT_PROJECTS.q }, { projectId: [UNKNOWN_FIELD_MESSAGE] }],
  ])("refuses %s with 422", async (_label, body, fieldErrors) => {
    await expectApiError(await postComment(fixture.staffX, T_PATH, body), 422, "VALIDATION_FAILED", {
      fieldErrors,
    });
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("refuses a raw JSON lone-surrogate escape with 422 and stores nothing", async () => {
    await expectApiError(
      await postComment(fixture.staffX, T_PATH, '{"body":"broken \\ud800 text"}'),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { body: [COMMENT_BODY_MALFORMED_MESSAGE] } },
    );
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("refuses a missing Idempotency-Key and a non-JSON body", async () => {
    await expectApiError(
      await commentApi(fixture.staffX, T_PATH, { method: "POST", body: { body: "ok" } }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] } },
    );
    await expectApiError(await postComment(fixture.staffX, T_PATH, "not json"), 422, "VALIDATION_FAILED", {
      fieldErrors: { body: ["Send a JSON object."] },
    });
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });
});

describe("POST comment unknown fields named like Object members", () => {
  const PATHS = [
    ["task", T_PATH],
    ["update", updateCommentsPath(COMMENT_UPDATES.posted)],
  ] as const;
  const CASES = [
    ["constructor", JSON.stringify({ body: "ok", constructor: 1 })],
    ["toString", JSON.stringify({ body: "ok", toString: 1 })],
    ["hasOwnProperty", JSON.stringify({ body: "ok", hasOwnProperty: 1 })],
    ["__proto__", '{"body":"ok","__proto__":1}'],
  ] as const;

  for (const [parentLabel, path] of PATHS) {
    it.each(CASES)(`answers a %s field on the ${parentLabel} path with 422, not 503`, async (field, bodyText) => {
      const response = await postComment(fixture.staffX, path, bodyText);
      expect(response.status).toBe(422);
      // `expectApiError` compares with object literals, where `__proto__` is no
      // key, so the envelope is checked here by own keys.
      const body = (await response.json()) as { error: string; requestId: string; fieldErrors: Record<string, string[]> };
      expect(Object.keys(body).sort()).toEqual(["error", "fieldErrors", "message", "ok", "requestId"]);
      expect(body.error).toBe("VALIDATION_FAILED");
      expect(response.headers.get("x-request-id")).toBe(body.requestId);
      expect(Object.keys(body.fieldErrors)).toEqual([field]);
      expect(Object.getOwnPropertyDescriptor(body.fieldErrors, field)?.value).toEqual([UNKNOWN_FIELD_MESSAGE]);
      expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
    });
  }
});

describe("POST task comment visibility", () => {
  it("answers another team's Staff with the unknown-id 404 and writes no row", async () => {
    const hidden = await expectApiError(
      await postComment(fixture.staffY, T_PATH, { body: "Peek" }),
      404,
      "NOT_FOUND",
    );
    const unknown = await expectApiError(
      await postComment(fixture.staffY, taskCommentsPath("comment-task-unknown"), { body: "Peek" }),
      404,
      "NOT_FOUND",
    );
    expect({ ...hidden, requestId: "" }).toEqual({ ...unknown, requestId: "" });
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("answers a hidden task with 404 before the body and key checks", async () => {
    await expectApiError(
      await commentApi(fixture.staffY, T_PATH, { method: "POST", body: { body: "" } }),
      404,
      "NOT_FOUND",
    );
  });

  it("lets another team's Staff comment on their own team's task", async () => {
    const created = await expectCreated(
      await postComment(fixture.staffY, taskCommentsPath(COMMENT_TASKS.q), { body: "Team Y note" }),
    );
    const [stored] = await selectCommentRows<{ project_id: string }>(
      "SELECT project_id FROM comment WHERE id = ?",
      created.comment.id,
    );
    expect(stored?.project_id).toBe(COMMENT_PROJECTS.q);
  });

  it("offers no edit or delete route for a comment", async () => {
    const created = await expectCreated(await postComment(fixture.staffX, T_PATH, { body: "Append only" }));
    for (const path of [`/api/v1/comments/${created.comment.id}`, `${T_PATH}/${created.comment.id}`]) {
      await expectApiError(await commentApi(fixture.staffX, path), 404, "NOT_FOUND");
      await expectApiError(
        await commentApi(fixture.staffX, path, { method: "POST", body: { body: "Edited" }, idempotencyKey: "edit" }),
        404,
        "NOT_FOUND",
      );
    }
  });
});

describe("POST update comment", () => {
  it("writes an update comment whose children carry the update's project", async () => {
    const created = await expectCreated(
      await postComment(fixture.staffX, updateCommentsPath(COMMENT_UPDATES.posted), {
        body: "Update note",
        mentionUserIds: [directorX],
      }),
    );
    const [stored] = await selectCommentRows<{ project_id: string; project_update_id: string }>(
      "SELECT project_id, project_update_id FROM comment WHERE id = ?",
      created.comment.id,
    );
    expect(stored).toEqual({ project_id: COMMENT_PROJECTS.p, project_update_id: COMMENT_UPDATES.posted });
    expect(await notificationRows()).toEqual([
      {
        recipient_user_id: directorX,
        kind: "mentioned",
        action_required: 0,
        project_id: COMMENT_PROJECTS.p,
        task_id: null,
        comment_id: created.comment.id,
        project_update_id: null,
        actor_user_id: staffX,
        source_version: 1,
        dedup_key: `mentioned:${COMMENT_UPDATES.posted}:${created.comment.id}`,
      },
    ]);
  });
});
