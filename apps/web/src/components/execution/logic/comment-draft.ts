import { COMMENT_MENTIONS_MAX } from "@dotteam/shared/contracts/comments";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import type { ApiError } from "../../../app/api/client";

// Draft state of `CommentComposer` (`ui.comment-thread`). One idempotency key
// belongs to one draft: every retry of a failed send reuses it, so a send that
// reached the server before the connection dropped is replayed, never posted
// twice. Only a saved comment (or an `IDEMPOTENCY_CONFLICT`, where the key is
// spent) starts a new key. A failed send keeps the text and the mentions.

export type CommentDraftStatus = "editing" | "pending" | "failed" | "saved";

export interface CommentDraft {
  body: string;
  /** Mentioned project people, distinct, at most `COMMENT_MENTIONS_MAX`. */
  mentions: TaskPerson[];
  idempotencyKey: string;
  status: CommentDraftStatus;
}

export type CommentDraftEvent =
  | { type: "edit"; body: string }
  | { type: "mention"; person: TaskPerson }
  | { type: "unmention"; userId: string }
  | { type: "submit" }
  | { type: "fail" }
  /** The key was already used for another payload or expired: the text stays, a new key is needed. */
  | { type: "conflict"; nextKey: string }
  | { type: "succeed"; nextKey: string };

export function newCommentDraft(idempotencyKey: string): CommentDraft {
  return { body: "", mentions: [], idempotencyKey, status: "editing" };
}

/** Whether another person can still be mentioned. */
export function canAddMention(draft: CommentDraft): boolean {
  return draft.mentions.length < COMMENT_MENTIONS_MAX;
}

export function reduceCommentDraft(draft: CommentDraft, event: CommentDraftEvent): CommentDraft {
  switch (event.type) {
    case "edit":
      if (draft.status === "pending") return draft;
      return { ...draft, body: event.body, status: "editing" };
    case "mention":
      if (
        draft.status === "pending" ||
        !canAddMention(draft) ||
        draft.mentions.some((person) => person.id === event.person.id)
      ) {
        return draft;
      }
      return { ...draft, mentions: [...draft.mentions, event.person], status: "editing" };
    case "unmention":
      if (draft.status === "pending") return draft;
      return {
        ...draft,
        mentions: draft.mentions.filter((person) => person.id !== event.userId),
        status: "editing",
      };
    case "submit":
      return draft.status === "pending" ? draft : { ...draft, status: "pending" };
    case "fail":
      return draft.status === "pending" ? { ...draft, status: "failed" } : draft;
    case "conflict":
      return draft.status === "pending"
        ? { ...draft, idempotencyKey: event.nextKey, status: "failed" }
        : draft;
    case "succeed":
      return draft.status === "pending" ? { ...newCommentDraft(event.nextKey), status: "saved" } : draft;
  }
}

/** What the composer shows after a failed send; the draft text is kept in every case. */
export type CommentSendFailure =
  | { kind: "body"; message: string }
  | { kind: "mentions"; message: string }
  | { kind: "form"; message: string }
  /** `IDEMPOTENCY_CONFLICT`: an earlier send with this key may be posted; the key is replaced. */
  | { kind: "conflict"; message: string };

export const COMMENT_CONFLICT_MESSAGE =
  "An earlier send of this comment may already be posted. Check the comments, then send again if it is missing. Your text is kept.";
export const COMMENT_NOT_FOUND_MESSAGE =
  "This task or update is no longer available, so the comment was not posted. Your text is kept.";
export const COMMENT_SIGNED_OUT_MESSAGE = "Your session has ended. Sign in again to post; your text is kept until you leave.";
export const COMMENT_UNAVAILABLE_MESSAGE =
  "The comment was not posted. Your text is kept; check your connection and send it again.";

/** The failure of a rejected send, from the `ApiError` fields. */
export function commentSendFailure(error: Pick<ApiError, "code" | "fieldErrors" | "message">): CommentSendFailure {
  switch (error.code) {
    case "VALIDATION_FAILED": {
      const body = error.fieldErrors.body?.[0];
      if (body !== undefined) return { kind: "body", message: body };
      const mentions = error.fieldErrors.mentionUserIds?.[0];
      if (mentions !== undefined) return { kind: "mentions", message: mentions };
      const reply = error.fieldErrors.replyToCommentId?.[0];
      return { kind: "form", message: reply ?? error.message };
    }
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict", message: COMMENT_CONFLICT_MESSAGE };
    case "NOT_FOUND":
      return { kind: "form", message: COMMENT_NOT_FOUND_MESSAGE };
    case "AUTH_REQUIRED":
      return { kind: "form", message: COMMENT_SIGNED_OUT_MESSAGE };
    case "FORBIDDEN":
      return { kind: "form", message: error.message };
    default:
      return { kind: "form", message: COMMENT_UNAVAILABLE_MESSAGE };
  }
}
