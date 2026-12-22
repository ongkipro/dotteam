import { exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  API_COMMENT_ASSIGNMENT_PATHS,
  API_COMMENT_ASSIGN_PATH,
  API_TASK_COMMENTS_PATH,
  API_UPDATE_COMMENTS_PATH,
  commentsApi,
} from "../../worker/comments";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import {
  COMMENT_TASKS,
  COMMENT_UPDATES,
  commentApi,
  restoreCommentFixture,
  setupCommentApiFixture,
  taskCommentsPath,
  updateCommentsPath,
  type CommentApiFixture,
} from "../helpers/comment-fixture";

// TASK-062 routing: the comment routes live only in `worker/comments.ts`
// (mounted at `/api/v1` behind the session gate by TASK-057) as full,
// specific paths, so they neither shadow nor depend on the `worker/tasks.ts`
// and `worker/updates.ts` routes that other lanes add.

let fixture: CommentApiFixture;

beforeAll(async () => {
  fixture = await setupCommentApiFixture();
});

beforeEach(async () => {
  await restoreCommentFixture();
});

describe("comment routes", () => {
  it("registers exactly the eight specific comment and assignment routes, no wildcard", () => {
    const routes = commentsApi.routes.map((route) => `${route.method} ${route.path}`).sort();
    expect(routes).toEqual(
      [
        `GET ${API_TASK_COMMENTS_PATH}`,
        `GET ${API_UPDATE_COMMENTS_PATH}`,
        `POST ${API_TASK_COMMENTS_PATH}`,
        `POST ${API_UPDATE_COMMENTS_PATH}`,
        `POST ${API_COMMENT_ASSIGN_PATH}`,
        ...Object.values(API_COMMENT_ASSIGNMENT_PATHS).map((path) => `POST ${path}`),
      ].sort(),
    );
    expect(API_TASK_COMMENTS_PATH).toBe("/tasks/:taskId/comments");
    expect(API_UPDATE_COMMENTS_PATH).toBe("/updates/:updateId/comments");
    expect(API_COMMENT_ASSIGN_PATH).toBe("/comments/:commentId/assign");
    expect(commentsApi.routes.some((route) => route.path.includes("*"))).toBe(false);
  });

  it.each([
    ["task", taskCommentsPath(COMMENT_TASKS.t)],
    ["update", updateCommentsPath(COMMENT_UPDATES.posted)],
  ])("reaches the %s comment handlers through the Worker", async (_label, path) => {
    const listed = await commentApi(fixture.staffX, path);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ ok: true, items: [], nextCursor: null });
    // A handler answer (422 for the missing key), not the unrouted 404.
    await expectApiError(
      await commentApi(fixture.staffX, path, { method: "POST", body: { body: "ok" } }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { idempotencyKey: ["Send an Idempotency-Key header."] } },
    );
  });

  it("keeps the routes behind the session gate", async () => {
    for (const path of [taskCommentsPath(COMMENT_TASKS.t), updateCommentsPath(COMMENT_UPDATES.posted)]) {
      await expectApiError(await exports.default.fetch(`${AUTH_ORIGIN}${path}`), 401, "AUTH_REQUIRED");
    }
  });

  it("answers an over-long path id with the unknown-id 404", async () => {
    await expectApiError(await commentApi(fixture.staffX, taskCommentsPath("t".repeat(129))), 404, "NOT_FOUND");
    await expectApiError(
      await commentApi(fixture.staffX, updateCommentsPath("u".repeat(129)), {
        method: "POST",
        body: { body: "ok" },
        idempotencyKey: "long-id",
      }),
      404,
      "NOT_FOUND",
    );
  });
});
