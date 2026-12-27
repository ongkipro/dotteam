import type {
  CommentAssignmentCommandResponse,
  CommentListResponse,
  CreateCommentResponse,
} from "@dotteam/shared/contracts/comments";
import { Hono, type Context } from "hono";
import { createDb } from "../src/db/client";
import { readPageRequest } from "../src/lib/api/page-request";
import {
  assignComment,
  transitionCommentAssignment,
  type CommentAssignmentAction,
  type CommentAssignmentOutcome,
} from "../src/lib/comments/comment-assignment";
import { createComment } from "../src/lib/comments/comment-create";
import {
  commentParentId,
  isCommentPathId,
  loadCommentableParent,
  type CommentParent,
} from "../src/lib/comments/comment-parent";
import {
  COMMENT_LIST_SORT,
  TASK_COMMENT_LIST_RESOURCE,
  UPDATE_COMMENT_LIST_RESOURCE,
  commentThreadPosition,
  listCommentThreads,
} from "../src/lib/comments/comment-read";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Comment routes (`api.comments`): TASK-062 task and update comments with
// mentions.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/tasks/:taskId/comments`). Register
// routes at module top level; `app.route` copies them when `worker/index.ts`
// loads. An unmatched path falls through to the TASK-035 `/api/*` 404
// envelope. Paths are full and specific (no wildcard), so they never shadow
// or get shadowed by the `worker/tasks.ts` and `worker/updates.ts` routes.
// Each request re-reads the actor scope and the parent through the TASK-050
// predicate, on every page; a hidden, absent or draft parent is the same 404.
// TASK-082 adds the assigned-comment commands (`B03-L2-10`) under
// `/comments/:commentId/...`, and each listed thread carries its assignment
// and the caller's assignment `allowedActions`.
export const commentsApi = new Hono<WorkerEnv>();

/** Relative to `/api/v1`. */
export const API_TASK_COMMENTS_PATH = "/tasks/:taskId/comments" as const;
export const API_UPDATE_COMMENTS_PATH = "/updates/:updateId/comments" as const;
export const API_COMMENT_ASSIGN_PATH = "/comments/:commentId/assign" as const;
export const API_COMMENT_ASSIGNMENT_PATHS = {
  acknowledge: "/comments/:commentId/assignment/acknowledge",
  resolve: "/comments/:commentId/assignment/resolve",
  reopen: "/comments/:commentId/assignment/reopen",
} as const satisfies Record<CommentAssignmentAction, string>;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function taskParent(c: Context<WorkerEnv>): CommentParent | null {
  const taskId = c.req.param("taskId");
  return isCommentPathId(taskId) ? { kind: "task", taskId } : null;
}

function updateParent(c: Context<WorkerEnv>): CommentParent | null {
  const updateId = c.req.param("updateId");
  return isCommentPathId(updateId) ? { kind: "update", updateId } : null;
}

/** `GET …/comments?cursor&limit`: threads oldest first, replies nested. */
async function listComments(c: Context<WorkerEnv>, parent: CommentParent | null): Promise<Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  if (scope === null) {
    return apiError(c, "FORBIDDEN");
  }
  // The predicate runs on every page, so a cursor never outlives access.
  if (parent === null || (await loadCommentableParent(db, scope, parent)) === null) {
    return apiError(c, "NOT_FOUND");
  }
  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    {
      actorId: scope.userId,
      resource: parent.kind === "task" ? TASK_COMMENT_LIST_RESOURCE : UPDATE_COMMENT_LIST_RESOURCE,
      filters: { parentId: commentParentId(parent) },
      sort: COMMENT_LIST_SORT,
    },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  const { after, fetchLimit } = page.page;
  // A signed comment cursor always carries the `createdAt` text of its thread.
  if (after !== null && typeof after.sortValue !== "string") {
    throw new Error("comment list cursor without a text sort value");
  }
  const threads = await listCommentThreads(db, scope, parent, {
    after: after === null ? null : { sortValue: after.sortValue as string, id: after.id },
    fetchLimit,
  });
  const body: CommentListResponse = await page.page.toPage(threads, commentThreadPosition);
  return c.json(body, 200);
}

/** `POST …/comments` with an `Idempotency-Key` header. */
async function postComment(c: Context<WorkerEnv>, parent: CommentParent | null): Promise<Response> {
  if (parent === null) {
    return apiError(c, "NOT_FOUND");
  }
  const outcome = await createComment(c.env.DB, {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    parent,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  });
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: CreateCommentResponse = {
    ok: true,
    comment: outcome.comment,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original create.
  return c.json(body, 201);
}

function commentAssignmentResponse(
  c: Context<WorkerEnv>,
  outcome: CommentAssignmentOutcome,
  status: 200 | 201,
): Response {
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "TRANSITION_REJECTED":
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: CommentAssignmentCommandResponse = {
    ok: true,
    assignment: outcome.assignment,
    allowedActions: outcome.allowedActions,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

async function assignmentCommandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    commentId: c.req.param("commentId") ?? "",
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  };
}

/** `POST /api/v1/comments/:commentId/assign` with `{ assigneeUserId }` and an `Idempotency-Key` header. */
async function postAssignComment(c: Context<WorkerEnv>): Promise<Response> {
  return commentAssignmentResponse(c, await assignComment(c.env.DB, await assignmentCommandBase(c)), 201);
}

/** `POST /api/v1/comments/:commentId/assignment/<action>` with `expectedVersion` (and a reopen `reason`). */
function postAssignmentTransition(action: CommentAssignmentAction) {
  return async (c: Context<WorkerEnv>): Promise<Response> =>
    commentAssignmentResponse(
      c,
      await transitionCommentAssignment(c.env.DB, { ...(await assignmentCommandBase(c)), action }),
      200,
    );
}

commentsApi.get(API_TASK_COMMENTS_PATH, (c) => listComments(c, taskParent(c)));
commentsApi.post(API_TASK_COMMENTS_PATH, (c) => postComment(c, taskParent(c)));
commentsApi.get(API_UPDATE_COMMENTS_PATH, (c) => listComments(c, updateParent(c)));
commentsApi.post(API_UPDATE_COMMENTS_PATH, (c) => postComment(c, updateParent(c)));
commentsApi.post(API_COMMENT_ASSIGN_PATH, postAssignComment);
for (const [action, path] of Object.entries(API_COMMENT_ASSIGNMENT_PATHS) as [CommentAssignmentAction, string][]) {
  commentsApi.post(path, postAssignmentTransition(action));
}
