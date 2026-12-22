import {
  commentAssignmentCommandResponseSchema,
  commentListResponseSchema,
  createCommentResponseSchema,
  type AssignCommentInput,
  type CommentAssignmentCommandResponse,
  type CommentAssignmentTransitionInput,
  type CreateCommentInput,
  type CreateCommentResponse,
  type ReopenCommentAssignmentInput,
} from "@dotteam/shared/contracts/comments";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest, type ApiError } from "./client";

// Typed TanStack Query hooks over the comment API (TASK-062, `api.comments`).
// Every call goes through `apiRequest`, so responses are validated against the
// shared contract and failures arrive as `ApiError`. A comment body is plain
// text: render it as a text node, never as HTML or Markdown. Assigned-comment
// buttons (TASK-082) follow each thread's `allowedActions`.

/** What the comments are on: a task, or a posted project update. */
export type CommentParentRef = { kind: "task"; taskId: string } | { kind: "update"; updateId: string };

/** `/api/v1/tasks/:taskId/comments` or `/api/v1/updates/:updateId/comments`. */
export function commentsPath(parent: CommentParentRef): string {
  return parent.kind === "task"
    ? `/api/v1/tasks/${encodeURIComponent(parent.taskId)}/comments`
    : `/api/v1/updates/${encodeURIComponent(parent.updateId)}/comments`;
}

const COMMENTS_KEY = ["comments"] as const;

export const commentQueryKeys = {
  all: COMMENTS_KEY,
  list: (parent: CommentParentRef) =>
    parent.kind === "task"
      ? ([...COMMENTS_KEY, "task", parent.taskId] as const)
      : ([...COMMENTS_KEY, "update", parent.updateId] as const),
};

/**
 * Paged comment threads, oldest first with replies nested; `fetchNextPage`
 * follows `nextCursor`. A hidden, absent or draft parent fails with
 * `ApiError` code `NOT_FOUND`.
 */
export function useComments(parent: CommentParentRef) {
  return useInfiniteQuery({
    queryKey: commentQueryKeys.list(parent),
    queryFn: ({ pageParam, signal }) =>
      apiRequest(
        pageParam === null
          ? commentsPath(parent)
          : `${commentsPath(parent)}?${new URLSearchParams({ cursor: pageParam }).toString()}`,
        { schema: commentListResponseSchema, signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });
}

export interface CreateCommentVariables {
  input: CreateCommentInput;
  /** One key per open composer, reused on every retry of that composer. */
  idempotencyKey: string;
}

/** Posts one comment (or reply) on `parent`; refreshes that parent's threads on success. */
export function useCreateComment(parent: CommentParentRef) {
  const queryClient = useQueryClient();
  return useMutation<CreateCommentResponse, ApiError, CreateCommentVariables>({
    mutationFn: ({ input, idempotencyKey }) =>
      apiRequest(commentsPath(parent), {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: createCommentResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
    },
  });
}

export interface AssignCommentVariables {
  commentId: string;
  input: AssignCommentInput;
  /** One key per assign dialog, reused on every retry of it. */
  idempotencyKey: string;
}

export type CommentAssignmentTransitionVariables = {
  commentId: string;
  idempotencyKey: string;
} & (
  | { action: "acknowledge" | "resolve"; input: CommentAssignmentTransitionInput }
  | { action: "reopen"; input: ReopenCommentAssignmentInput }
);

function commentPath(commentId: string): string {
  return `/api/v1/comments/${encodeURIComponent(commentId)}`;
}

/** Assigns a top-level comment on `parent`; refreshes that parent's threads on success. */
export function useAssignComment(parent: CommentParentRef) {
  const queryClient = useQueryClient();
  return useMutation<CommentAssignmentCommandResponse, ApiError, AssignCommentVariables>({
    mutationFn: ({ commentId, input, idempotencyKey }) =>
      apiRequest(`${commentPath(commentId)}/assign`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: commentAssignmentCommandResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
    },
  });
}

/** Acknowledges, resolves or reopens (with a reason) a comment's assignment. */
export function useCommentAssignmentTransition(parent: CommentParentRef) {
  const queryClient = useQueryClient();
  return useMutation<CommentAssignmentCommandResponse, ApiError, CommentAssignmentTransitionVariables>({
    mutationFn: ({ commentId, action, input, idempotencyKey }) =>
      apiRequest(`${commentPath(commentId)}/assignment/${action}`, {
        method: "POST",
        json: input,
        headers: { "Idempotency-Key": idempotencyKey },
        schema: commentAssignmentCommandResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
    },
  });
}
