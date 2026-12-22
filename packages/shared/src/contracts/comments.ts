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

export const COMMENT_ASSIGNMENT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type CommentAssignmentStatus = (typeof COMMENT_ASSIGNMENT_STATUSES)[number];
/** The `comment_assignment.reopen_reason` CHECK length. */
export const COMMENT_REOPEN_REASON_MAX_LENGTH = 1000;

export const COMMENT_ASSIGNEE_NOT_ELIGIBLE_MESSAGE = "Assign an active member who can see this project.";

/** `TRANSITION_REJECTED` refinements of an assigned-comment write (`reason` in the envelope). */
export const COMMENT_ASSIGNMENT_REJECTION_REASONS = {
  /** Only a top-level comment can be assigned; a reply cannot. */
  reply: "COMMENT_IS_REPLY",
  /** The comment is on a project update that is not `posted`. */
  draftUpdate: "UPDATE_NOT_POSTED",
  /** The project is `completed` or `canceled` (`B02-L2-05`). */
  projectClosed: "PROJECT_CLOSED",
  /** The comment already has an assignment (one per comment). */
  alreadyAssigned: "ALREADY_ASSIGNED",
  /** The action cannot start from the assignment's current status. */
  invalidStatus: "ASSIGNMENT_STATUS",
} as const;

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

/**
 * `POST /api/v1/comments/:commentId/assign` body (`Idempotency-Key`
 * header): a top-level comment on a task or posted update is assigned to an
 * active member who sees the project (`B03-L2-10`).
 */
export const assignCommentRequestSchema = z.strictObject({ assigneeUserId: identifierSchema });
export type AssignCommentInput = z.input<typeof assignCommentRequestSchema>;
export type AssignCommentRequest = z.output<typeof assignCommentRequestSchema>;

/** `POST …/assignment/acknowledge` and `…/assignment/resolve` body. */
export const commentAssignmentTransitionRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type CommentAssignmentTransitionInput = z.input<typeof commentAssignmentTransitionRequestSchema>;
export type CommentAssignmentTransitionRequest = z.output<typeof commentAssignmentTransitionRequestSchema>;

/** `POST …/assignment/reopen` body: `resolved` → `open` needs a reason. */
export const reopenCommentAssignmentRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: z
    .string("Enter a reason.")
    .trim()
    .min(1, "Enter a reason.")
    .max(COMMENT_REOPEN_REASON_MAX_LENGTH, `Use at most ${COMMENT_REOPEN_REASON_MAX_LENGTH} characters.`),
});
export type ReopenCommentAssignmentInput = z.input<typeof reopenCommentAssignmentRequestSchema>;
export type ReopenCommentAssignmentRequest = z.output<typeof reopenCommentAssignmentRequestSchema>;

/**
 * What the caller may do about a top-level comment's assignment now,
 * computed by the server (`B03-L2-10`; a leader is a `Director`, `CTO` or
 * the `owner`), all `false` on a `completed` or `canceled` project: `assign`
 * while the comment has no assignment (any member who sees the project);
 * `acknowledge` an `open` assignment (the assignee or a leader); `resolve` an
 * `open` or `acknowledged` one and `reopen` a `resolved` one (the assignee,
 * the assigner or a leader). The server decides again on every write.
 */
export const commentAssignmentAllowedActionsSchema = z.strictObject({
  assign: z.boolean(),
  acknowledge: z.boolean(),
  resolve: z.boolean(),
  reopen: z.boolean(),
});
export type CommentAssignmentAllowedActions = z.infer<typeof commentAssignmentAllowedActionsSchema>;

/** The assignment of one top-level comment; resolving never changes the comment or its task. */
export const commentAssignmentSchema = z.strictObject({
  id: z.string().min(1),
  commentId: z.string().min(1),
  status: z.enum(COMMENT_ASSIGNMENT_STATUSES),
  assignee: commentUserSchema,
  assignedBy: commentUserSchema,
  acknowledgedAt: utcInstantSchema.nullable(),
  resolvedAt: utcInstantSchema.nullable(),
  resolvedBy: commentUserSchema.nullable(),
  /** Reason of the latest reopen. */
  reopenReason: z.string().min(1).nullable(),
  createdAt: utcInstantSchema,
  updatedAt: utcInstantSchema,
  version: z.number().int().min(1),
});
export type CommentAssignment = z.infer<typeof commentAssignmentSchema>;

/**
 * A top-level comment with its replies, oldest first, its assignment (or
 * `null`) and the caller's assignment `allowedActions`. Replies are never
 * assigned and carry neither.
 */
export const commentThreadSchema = z.strictObject({
  ...commentShape,
  replyToCommentId: z.null(),
  replies: z.array(commentSchema),
  assignment: commentAssignmentSchema.nullable(),
  allowedActions: commentAssignmentAllowedActionsSchema,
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

/** Assign and every assignment transition (and their idempotent replays). */
export const commentAssignmentCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  assignment: commentAssignmentSchema,
  allowedActions: commentAssignmentAllowedActionsSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type CommentAssignmentCommandResponse = z.infer<typeof commentAssignmentCommandResponseSchema>;
