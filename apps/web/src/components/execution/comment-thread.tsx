import type { Comment, CommentThread as CommentThreadRecord } from "@dotteam/shared/contracts/comments";
import { Reply } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useComments, type CommentParentRef } from "../../app/api/comments";
import { formatWibInstant } from "../../app/lib/format";
import { CommentBodyText } from "./comment-body";
import { CommentComposer } from "./comment-composer";
import { personName } from "./logic/task-labels";

// Comment threads of a task or a posted update (`ui.comment-thread`,
// TASK-062 API, `B02-L2-12`): oldest thread first, replies nested one level
// under their top-level comment, oldest first. Bodies are plain text with
// mention chips (`CommentBodyText`); times are WIB. Later pages hold newer
// threads and are appended below. A reply composer opens under one thread at a
// time; a reply has no Reply action of its own. `renderThreadFooter` adds
// content under each top-level comment and its replies, never under a reply
// (`B03-L1-07`: the coordination kit's `AssignedCommentBar`).

export interface CommentThreadProps {
  parent: CommentParentRef;
  /** The project whose people can be mentioned. */
  projectId: string;
  /** Shows the composers; `false` renders the threads read-only. */
  canComment?: boolean;
  /** Rendered under each top-level comment, after its replies; absent renders nothing. */
  renderThreadFooter?: (thread: CommentThreadRecord) => ReactNode;
  className?: string;
}

export function CommentThread({
  parent,
  projectId,
  canComment = true,
  renderThreadFooter,
  className,
}: CommentThreadProps) {
  const comments = useComments(parent);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [focusReplyThreadId, setFocusReplyThreadId] = useState<string | null>(null);
  const replyTriggers = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (focusReplyThreadId === null || replyTo !== null) return;
    if (!canComment) {
      setFocusReplyThreadId(null);
      return;
    }
    const trigger = replyTriggers.current.get(focusReplyThreadId);
    if (trigger === undefined) return;
    trigger.focus();
    setFocusReplyThreadId(null);
  }, [focusReplyThreadId, replyTo, canComment, comments.data]);

  function closeReply(threadId: string) {
    setReplyTo(null);
    // Focus returns after commit so the Reply trigger is mounted again.
    setFocusReplyThreadId(threadId);
  }

  let content;
  if (comments.isPending) {
    content = (
      <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-3">
        <span role="status" className="sr-only">
          Loading comments…
        </span>
        {[0, 1].map((index) => (
          <Skeleton key={index} aria-hidden="true" className="h-16 w-full animate-none" />
        ))}
      </div>
    );
  } else if (comments.isError && comments.data === undefined) {
    content = (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="font-medium text-foreground">Comments could not be loaded.</p>
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => void comments.refetch()}>
          Retry
        </Button>
      </div>
    );
  } else {
    const threads = comments.data?.pages.flatMap((page) => page.items) ?? [];
    content = (
      <>
        {threads.length === 0 ? (
          <p className="text-text-secondary">No comments yet.</p>
        ) : (
          <ol aria-label="Comment threads" className="flex flex-col divide-y divide-border">
            {threads.map((thread) => (
              <li key={thread.id} data-comment-id={thread.id} className="flex flex-col gap-3 py-4 first:pt-0">
                <CommentEntry comment={thread} />
                {thread.replies.length > 0 ? <ReplyList replies={thread.replies} /> : null}
                {renderThreadFooter === undefined ? null : renderThreadFooter(thread)}
                {canComment ? (
                  replyTo === thread.id ? (
                    <CommentComposer
                      parent={parent}
                      projectId={projectId}
                      replyToCommentId={thread.id}
                      label={`Reply to ${personName(thread.author.name)}`}
                      submitLabel="Post reply"
                      autoFocus
                      onPosted={() => closeReply(thread.id)}
                      onCancel={() => closeReply(thread.id)}
                      className="ms-6 border-s border-border ps-4"
                    />
                  ) : (
                    <Button
                      ref={(element) => {
                        if (element === null) replyTriggers.current.delete(thread.id);
                        else replyTriggers.current.set(thread.id, element);
                      }}
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-11 self-start md:h-8"
                      onClick={() => setReplyTo(thread.id)}
                    >
                      <Reply aria-hidden="true" />
                      Reply
                    </Button>
                  )
                ) : null}
              </li>
            ))}
          </ol>
        )}
        {comments.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start md:h-9"
            disabled={comments.isFetchingNextPage}
            onClick={() => void comments.fetchNextPage()}
          >
            {comments.isFetchingNextPage ? "Loading…" : "Show newer comments"}
          </Button>
        ) : null}
        {comments.isFetchNextPageError ? (
          <p role="alert" className="text-sm text-danger-text">
            Newer comments could not be loaded. Try again.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <section data-slot="comment-thread" aria-label="Comments" className={cn("flex min-w-0 flex-col gap-4", className)}>
      {content}
      {canComment ? <CommentComposer parent={parent} projectId={projectId} /> : null}
    </section>
  );
}

function ReplyList({ replies }: { replies: readonly Comment[] }) {
  return (
    <ol aria-label="Replies" className="ms-6 flex flex-col gap-3 border-s border-border ps-4">
      {replies.map((reply) => (
        <li key={reply.id} data-comment-id={reply.id}>
          <CommentEntry comment={reply} />
        </li>
      ))}
    </ol>
  );
}

function CommentEntry({ comment }: { comment: Comment | CommentThreadRecord }) {
  return (
    <article className="flex min-w-0 flex-col gap-1 text-base md:text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-foreground">{personName(comment.author.name)}</span>
        <time dateTime={comment.createdAt} className="text-sm text-text-muted tabular-nums">
          {formatWibInstant(comment.createdAt)}
        </time>
      </div>
      <CommentBodyText body={comment.body} mentions={comment.mentions} />
    </article>
  );
}
