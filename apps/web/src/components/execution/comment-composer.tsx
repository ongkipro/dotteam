import type { Comment } from "@dotteam/shared/contracts/comments";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useId, useReducer, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { ApiError } from "../../app/api/client";
import { commentQueryKeys, useCreateComment, type CommentParentRef } from "../../app/api/comments";
import { commentBodyError, normalizeCommentBody } from "./logic/comment-body";
import {
  canAddMention,
  COMMENT_UNAVAILABLE_MESSAGE,
  commentSendFailure,
  newCommentDraft,
  reduceCommentDraft,
  type CommentSendFailure,
} from "./logic/comment-draft";
import { personName } from "./logic/task-labels";
import { PersonPicker } from "./person-picker";

// Comment and reply composer (`ui.comment-thread`, TASK-062 API). Plain text
// only. Mentions are picked from the project people endpoint: picking inserts
// `@Name` at the caret and adds a removable chip; only the chips are sent as
// `mentionUserIds`. One idempotency key per draft (`logic/comment-draft.ts`):
// reused on every retry, replaced after a saved comment. States are visible
// text: Posting…, Not posted (text kept), Comment posted.

export interface CommentComposerProps {
  parent: CommentParentRef;
  /** The project whose people can be mentioned. */
  projectId: string;
  /** A top-level comment to reply to (one reply level). */
  replyToCommentId?: string;
  /** Visible label of the text field. */
  label?: string;
  submitLabel?: string;
  onPosted?: (comment: Comment) => void;
  /** Shows a Cancel button (for an inline reply composer). */
  onCancel?: () => void;
  autoFocus?: boolean;
  className?: string;
}

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function CommentComposer({
  parent,
  projectId,
  replyToCommentId,
  label = "Comment",
  submitLabel = "Post comment",
  onPosted,
  onCancel,
  autoFocus = false,
  className,
}: CommentComposerProps) {
  const queryClient = useQueryClient();
  const create = useCreateComment(parent);
  const [draft, dispatch] = useReducer(reduceCommentDraft, undefined, () => newCommentDraft(newIdempotencyKey()));
  const [failure, setFailure] = useState<CommentSendFailure | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const textareaId = useId();
  const bodyErrorId = useId();
  const mentionErrorId = useId();
  const pending = draft.status === "pending";

  function insertMention(person: TaskPerson) {
    if (!canAddMention(draft)) return;
    dispatch({ type: "mention", person });
    if (person.name.trim() === "") return;
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? draft.body.length;
    const end = textarea?.selectionEnd ?? draft.body.length;
    const before = draft.body.slice(0, start);
    const spacer = before === "" || /\s$/u.test(before) ? "" : " ";
    dispatch({ type: "edit", body: `${before}${spacer}@${person.name} ${draft.body.slice(end)}` });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const body = normalizeCommentBody(draft.body);
    const bodyError = commentBodyError(body);
    if (bodyError !== null) {
      setFailure({ kind: "body", message: bodyError });
      textareaRef.current?.focus();
      return;
    }
    setFailure(null);
    dispatch({ type: "submit" });
    // `mutateAsync`: a reply composer may close (unmount) in `onPosted`, and
    // TanStack Query skips `mutate` callbacks of an unmounted observer.
    let comment: Comment;
    try {
      const response = await create.mutateAsync({
        input: {
          body,
          ...(replyToCommentId === undefined ? {} : { replyToCommentId }),
          mentionUserIds: draft.mentions.map((person) => person.id),
        },
        idempotencyKey: draft.idempotencyKey,
      });
      comment = response.comment;
    } catch (error) {
      const next =
        error instanceof ApiError ? commentSendFailure(error) : { kind: "form" as const, message: COMMENT_UNAVAILABLE_MESSAGE };
      if (next.kind === "conflict") {
        dispatch({ type: "conflict", nextKey: newIdempotencyKey() });
        void queryClient.invalidateQueries({ queryKey: commentQueryKeys.list(parent) });
      } else {
        dispatch({ type: "fail" });
      }
      setFailure(next);
      return;
    }
    dispatch({ type: "succeed", nextKey: newIdempotencyKey() });
    onPosted?.(comment);
  }

  const bodyError = failure?.kind === "body" ? failure.message : null;
  const mentionError = failure?.kind === "mentions" ? failure.message : null;
  const formError =
    draft.status === "failed" && (failure?.kind === "form" || failure?.kind === "conflict") ? failure.message : null;

  return (
    <form
      noValidate
      data-slot="comment-composer"
      data-draft-status={draft.status}
      onSubmit={(event) => void submit(event)}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={textareaId} className="text-sm font-medium text-foreground">
          {label}
        </label>
        <Textarea
          ref={textareaRef}
          id={textareaId}
          value={draft.body}
          readOnly={pending}
          aria-busy={pending || undefined}
          aria-invalid={bodyError !== null || undefined}
          aria-describedby={bodyError !== null ? bodyErrorId : undefined}
          autoFocus={autoFocus}
          rows={3}
          onChange={(event) => {
            dispatch({ type: "edit", body: event.target.value });
            if (failure?.kind === "body") setFailure(null);
          }}
          className="min-h-24 bg-background"
        />
        {bodyError !== null ? (
          <p id={bodyErrorId} className="text-sm text-danger-text">
            {bodyError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <PersonPicker
          projectId={projectId}
          label="Mention someone"
          excludeIds={draft.mentions.map((person) => person.id)}
          disabled={pending || !canAddMention(draft)}
          placeholder={canAddMention(draft) ? "Search project people" : "Mention limit reached"}
          onSelect={insertMention}
        />
        {draft.mentions.length > 0 ? (
          <ul
            aria-label="Mentioned people"
            aria-describedby={mentionError !== null ? mentionErrorId : undefined}
            className="flex flex-wrap gap-2"
          >
            {draft.mentions.map((person) => (
              <li
                key={person.id}
                className="inline-flex items-center gap-1 rounded-sm bg-soft-indigo ps-2 text-sm font-medium text-brand-pressed"
              >
                @{personName(person.name)}
                <button
                  type="button"
                  disabled={pending}
                  aria-label={`Remove mention of ${personName(person.name)}`}
                  onClick={() => {
                    dispatch({ type: "unmention", userId: person.id });
                    if (failure?.kind === "mentions") setFailure(null);
                  }}
                  className="inline-flex size-11 items-center justify-center rounded-sm outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed md:size-7"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {mentionError !== null ? (
          <p id={mentionErrorId} className="text-sm text-danger-text">
            {mentionError}
          </p>
        ) : null}
      </div>

      {formError !== null ? (
        <p role="alert" className="text-sm text-danger-text">
          {formError}
        </p>
      ) : null}
      <p role="status" className={cn("text-sm text-text-secondary", draft.status !== "pending" && draft.status !== "saved" && "sr-only")}>
        {draft.status === "pending" ? "Posting…" : draft.status === "saved" ? "Comment posted." : ""}
      </p>

      <div className="flex flex-wrap justify-end gap-2">
        {onCancel !== undefined ? (
          <Button type="button" variant="outline" className="h-11 md:h-9" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" className="h-11 md:h-9" disabled={pending}>
          {pending ? "Posting…" : draft.status === "failed" ? "Send again" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
