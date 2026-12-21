// Shared comment contract (`api.comments`, TASK-062): the create request and
// the thread page and create response shapes for task and project-update
// comments with mentions. Comments are append-only plain text with one reply
// level (`B02-L2-12`); a body is stored and returned verbatim and is never
// rendered as HTML or Markdown. Used by the Worker routes and the web client
// (docs/spec/07 §Shared service and data contract, FR-03).
import { z } from "zod";
import { pageSchema } from "./common";

/** Upper bound of a body in UTF-16 code units (the `comment_body_check` allows as many characters). */
export const COMMENT_BODY_MAX_LENGTH = 5000;
/** Upper bound of distinct mentioned members per comment (`B02-L2-13`). */
export const COMMENT_MENTIONS_MAX = 20;
/** Upper bound of task, update, comment and user ids (the guard's identifier limit). */
export const COMMENT_ID_MAX_LENGTH = 128;

export const COMMENT_BODY_EMPTY_MESSAGE = "Write a comment.";
export const COMMENT_BODY_TOO_LONG_MESSAGE = `Use at most ${COMMENT_BODY_MAX_LENGTH} characters.`;
export const COMMENT_BODY_CONTROL_MESSAGE = "Remove control characters other than tabs and line breaks.";
export const COMMENT_BODY_MALFORMED_MESSAGE = "Remove characters that are not valid text.";

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(COMMENT_ID_MAX_LENGTH, `Use at most ${COMMENT_ID_MAX_LENGTH} characters.`);

/** ASCII control characters other than tab, line feed and carriage return. */
// eslint-disable-next-line no-control-regex
const NON_TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/**
 * A lone UTF-16 surrogate (`\p{Cs}` in `u` mode matches only an unpaired
 * one), which could not be stored and returned verbatim. The same test as
 * `String.prototype.isWellFormed`, which the ES2023 `lib` does not declare.
 */
const LONE_SURROGATE_PATTERN = /\p{Cs}/u;

/**
 * Plain-text body: 1-5000 UTF-16 code units, well formed (no lone
 * surrogate), with at least one non-space character and no control character
 * other than tab and line breaks. Never trimmed or otherwise changed: what
 * passes is stored verbatim.
 */
export const commentBodySchema = z
  .string(COMMENT_BODY_EMPTY_MESSAGE)
  .min(1, COMMENT_BODY_EMPTY_MESSAGE)
  .max(COMMENT_BODY_MAX_LENGTH, COMMENT_BODY_TOO_LONG_MESSAGE)
  .refine((body) => /\S/.test(body), COMMENT_BODY_EMPTY_MESSAGE)
  .refine((body) => !NON_TEXT_CONTROL_PATTERN.test(body), COMMENT_BODY_CONTROL_MESSAGE)
  .refine((body) => !LONE_SURROGATE_PATTERN.test(body), COMMENT_BODY_MALFORMED_MESSAGE);

function hasDistinctItems(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

/**
 * `POST /api/v1/tasks/:taskId/comments` and
 * `POST /api/v1/updates/:updateId/comments` body. Strict: any other field
 * (author, project, parent) is a field error. `replyToCommentId` names a
 * top-level comment on the same task or update; `mentionUserIds` are
 * distinct members who can see the project when the comment is written.
 */
export const createCommentRequestSchema = z.strictObject({
  body: commentBodySchema,
  replyToCommentId: identifierSchema.nullable().optional(),
  mentionUserIds: z
    .array(identifierSchema)
    .max(COMMENT_MENTIONS_MAX, `Mention at most ${COMMENT_MENTIONS_MAX} members.`)
    .refine(hasDistinctItems, "Mention each member only once.")
    .default([]),
});

/** What a form sends (defaults optional). */
export type CreateCommentInput = z.input<typeof createCommentRequestSchema>;
/** The validated command after defaults. */
export type CreateCommentRequest = z.output<typeof createCommentRequestSchema>;

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** A member named by a comment: user id and display name, never the email. */
const commentUserSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

const commentShape = {
  id: z.string().min(1),
  /** The top-level comment this one replies to; `null` for a top-level comment. */
  replyToCommentId: z.string().min(1).nullable(),
  author: commentUserSchema,
  /** Verbatim plain text; display it as text, never as HTML or Markdown. */
  body: z.string().min(1),
  /** Mentioned members ordered by name, then id. */
  mentions: z.array(commentUserSchema),
  createdAt: utcInstantSchema,
};

/** Field allowlist of one comment. */
export const commentSchema = z.strictObject(commentShape);
export type Comment = z.infer<typeof commentSchema>;

/** A top-level comment with its replies, oldest first. */
export const commentThreadSchema = z.strictObject({
  ...commentShape,
  replyToCommentId: z.null(),
  replies: z.array(commentSchema),
});
export type CommentThread = z.infer<typeof commentThreadSchema>;

/** One page of threads, oldest top-level comment first; the cursor pages over threads. */
export const commentListResponseSchema = pageSchema(commentThreadSchema);
export type CommentListResponse = z.infer<typeof commentListResponseSchema>;

/** Create (and its idempotent replay): the comment, its version and the mutation id. */
export const createCommentResponseSchema = z.strictObject({
  ok: z.literal(true),
  comment: commentSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type CreateCommentResponse = z.infer<typeof createCommentResponseSchema>;
