import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { createCommentRequestSchema, type Comment } from "@dotteam/shared/contracts/comments";
import type { z } from "zod";
import { createDb } from "../../db/client";
import type { GuardedCreateValues, GuardedFieldError } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { notificationChildren } from "../execution/notifications";
import {
  prepareGuardedCreate,
  type GuardedCreateCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { commentParentId, loadCommentableParent, type CommentParent } from "./comment-parent";
import { findVisibleComment } from "./comment-read";

// Comment create (TASK-062, `domain.comments`, FR-03, AC-04, AC-14). Order of
// checks: an active actor (403), the parent through the TASK-050 predicate
// (a hidden, absent or draft parent is the same 404), the Idempotency-Key and
// body shape (422), then one guarded `comment` create with its
// `comment_mention` rows, one `mentioned` notification per mentioned member
// except the author, audit, receipt and `comment.created` outbox event. The
// guard ANDs into the root INSERT and re-checks after a rejection:
// `actor_sees_project` and `comment_parent_open` (404: the parent became
// hidden or a draft), `eligible_task_member` for each mentioned id (422
// `mentionUserIds`) and `comment_reply_target` (422 `replyToCommentId`: a
// reply names a top-level comment on the same parent). Comments are
// append-only (`B02-L2-12`): there is no edit or delete.

export const COMMENT_CREATED_OPERATION = "comment.created";

/** Same rule as the guard's key check, so a bad key never reaches the guard. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const IDEMPOTENCY_KEY_MISSING_MESSAGE = "Send an Idempotency-Key header.";
export const IDEMPOTENCY_KEY_INVALID_MESSAGE =
  "Use 1-128 characters: letters, digits, '.', '_', ':' or '-'.";
export const BODY_INVALID_MESSAGE = "Send a JSON object.";
export const UNKNOWN_FIELD_MESSAGE = "This field is not accepted.";
export const MENTION_NOT_ELIGIBLE_MESSAGE = "Mention only active members who can see this project.";
export const REPLY_TARGET_INVALID_MESSAGE = "Reply to a top-level comment on this task or update.";
const STORED_DATA_MESSAGE = "This comment cannot be saved. Reload and try again.";

export interface CreateCommentCommand {
  actorId: string;
  transport: MutationTransport;
  parent: CommentParent;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export type CreateCommentOutcome =
  | {
      ok: true;
      /** `true` when a committed create with the same key and payload was returned. */
      replayed: boolean;
      comment: Comment;
      version: number;
      mutationId: string;
    }
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

/**
 * A command after its checks and the guard's pre-check: either decided, or
 * ready to run its single guarded batch. Exposed so tests can change rows in
 * the window between the pre-check and the batch, where the guard alone
 * decides.
 */
export type PreparedCommentCreate =
  | { status: "resolved"; outcome: CreateCommentOutcome }
  | { status: "ready"; commit: () => Promise<CreateCommentOutcome> };

function invalid(fieldErrors: FieldErrors): CreateCommentOutcome {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

function resolved(outcome: CreateCommentOutcome): PreparedCommentCreate {
  return { status: "resolved", outcome };
}

/**
 * An empty field-error map without a prototype, so a request field named
 * `constructor`, `__proto__` or `toString` is an ordinary key (a 422), never
 * an inherited member that breaks `addFieldError`.
 */
function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/** Zod issues keyed by top-level request field; an unknown key names itself. */
function requestFieldErrors(error: z.ZodError): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, key, UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    const [head] = issue.path;
    addFieldError(fieldErrors, head === undefined ? "body" : String(head), issue.message);
  }
  return fieldErrors;
}

/**
 * Field errors the guard reports after request validation passed: a
 * stored-data rule (a foreign key, a duplicate mention row). The request was
 * already validated, so the message stays generic.
 */
function guardFieldErrors(errors: readonly GuardedFieldError[]): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field } of errors) {
    const requestField =
      field === "values.reply_to_comment_id"
        ? "replyToCommentId"
        : field.startsWith("children")
          ? "mentionUserIds"
          : "body";
    addFieldError(fieldErrors, requestField, STORED_DATA_MESSAGE);
  }
  return fieldErrors;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

async function settleGuardResult(
  d1: D1Database,
  scope: ActorScope,
  result: GuardedMutationResult,
): Promise<CreateCommentOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid(guardFieldErrors(result.fieldErrors));
      case "FORBIDDEN":
        return { ok: false, code: "FORBIDDEN" };
      case "PRECONDITION_FAILED":
        switch (result.condition) {
          case "actor_sees_project":
          case "comment_parent_open":
            return { ok: false, code: "NOT_FOUND" };
          case "eligible_task_member":
            return invalid({ mentionUserIds: [MENTION_NOT_ELIGIBLE_MESSAGE] });
          case "comment_reply_target":
            return invalid({ replyToCommentId: [REPLY_TARGET_INVALID_MESSAGE] });
          default:
            throw new Error(`guarded comment create failed unexpected condition ${result.condition}`);
        }
      case "IDEMPOTENCY_CONFLICT":
        return {
          ok: false,
          code: "IDEMPOTENCY_CONFLICT",
          reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
        };
      default:
        // A create has no prior row or version; anything else is a broken invariant.
        throw new Error(`guarded comment create returned ${result.code}`);
    }
  }
  // Re-read under the caller's current visibility (also on replay).
  const created = await findVisibleComment(createDb(d1), scope, result.result.resourceId);
  if (created === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    comment: created,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** Runs every check up to the guard's pre-check; see `PreparedCommentCreate`. */
export async function prepareCommentCreate(
  d1: D1Database,
  command: CreateCommentCommand,
): Promise<PreparedCommentCreate> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return resolved({ ok: false, code: "FORBIDDEN" });
  }
  // Re-checked on every request, also before a replay (docs/spec/07
  // "Recheck current access before replaying").
  if ((await loadCommentableParent(db, scope, command.parent)) === null) {
    return resolved({ ok: false, code: "NOT_FOUND" });
  }

  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return resolved(invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }));
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return resolved(invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }));
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return resolved(invalid({ body: [BODY_INVALID_MESSAGE] }));
  }
  const parsed = createCommentRequestSchema.safeParse(body.value);
  if (!parsed.success) {
    return resolved(invalid(requestFieldErrors(parsed.error)));
  }
  const request = parsed.data;
  // Mentions are a set: sorted, so the same members in another order replay.
  const mentionUserIds = request.mentionUserIds.toSorted();
  const parentId = commentParentId(command.parent);

  const values: GuardedCreateValues<"comment"> = {
    ...(command.parent.kind === "task" ? { task_id: parentId } : { project_update_id: parentId }),
    ...(request.replyToCommentId ? { reply_to_comment_id: request.replyToCommentId } : {}),
    body: request.body,
  };
  const rootConditions: GuardedRootCondition[] = [
    { kind: "actor_sees_project" },
    { kind: "comment_parent_open" },
    { kind: "comment_reply_target" },
    // Exactly the ids written below: each mentioned member must see the
    // comment's project when the comment is written.
    ...mentionUserIds.map((userId): GuardedRootCondition => ({ kind: "eligible_task_member", userId })),
  ];
  const guarded: GuardedCreateCommand<"comment"> = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: COMMENT_CREATED_OPERATION,
    resourceTable: "comment",
    values,
    children: [
      ...mentionUserIds.map((userId) => ({
        kind: "insert" as const,
        table: "comment_mention" as const,
        values: { user_id: userId },
      })),
      // A self-mention keeps its mention row but never notifies the author.
      ...notificationChildren("comment", {
        actorId: scope.userId,
        kind: "mentioned",
        recipientUserIds: mentionUserIds,
      }),
    ],
    rootConditions,
  };

  const prepared = await prepareGuardedCreate(d1, guarded);
  if (prepared.status === "resolved") {
    return resolved(await settleGuardResult(d1, scope, prepared.result));
  }
  return {
    status: "ready",
    commit: async () => settleGuardResult(d1, scope, await prepared.commit()),
  };
}

/** Validates, checks and commits one comment. */
export async function createComment(
  d1: D1Database,
  command: CreateCommentCommand,
): Promise<CreateCommentOutcome> {
  const prepared = await prepareCommentCreate(d1, command);
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}
