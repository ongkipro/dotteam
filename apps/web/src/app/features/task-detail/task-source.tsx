import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { openRoomAnew, openThreadAnew, useConversationCapabilities } from "../../api/conversations";
import { useTaskSource } from "../../api/tasks";
import { opensElsewhere } from "../messages/return-link";
import { TOUCH_BUTTON } from "./task-command-dialog";

// The way from a task to the message it was made from (`ui.task-source`,
// TASK-116): a link, never the text. A task without a source and one whose
// source the reader cannot open look the same: nothing shows. With
// `taskLinking` off nothing is asked (`HM-R5`).

export function TaskSource({ taskId }: { taskId: string }) {
  const queryClient = useQueryClient();
  const features = useConversationCapabilities();
  const isOn = !features.isError && features.data?.taskLinking === true;
  const { data: source, errorUpdateCount, isFetching, fetchStatus, refetch } = useTaskSource(taskId, isOn);
  const linkRef = useRef<HTMLAnchorElement>(null);
  /** "Try again" has the focus and goes once the source is known. */
  const retrying = useRef(false);
  useEffect(() => {
    if (source === undefined || !retrying.current) return;
    retrying.current = false;
    if (document.activeElement !== document.body) return;
    (linkRef.current ?? document.querySelector<HTMLElement>("[data-task-status-value]"))?.focus();
  }, [source]);
  if (!isOn) return null;
  if (source === null) return null;
  if (source === undefined) {
    // Without a network the read waits, which is not "no source". A new try clears
    // the error, so the count of failed reads keeps the button in its place.
    if (errorUpdateCount === 0 && fetchStatus !== "paused") return null;
    return (
      <div role="alert" data-task-source="failed" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <p className="text-text-secondary">Whether this task comes from a message could not be checked.</p>
        <Button
          type="button"
          variant="outline"
          className={TOUCH_BUTTON}
          aria-disabled={isFetching}
          onClick={() => {
            if (isFetching) return;
            retrying.current = true;
            void refetch();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  const { messageId, rootId, conversation } = source;
  return (
    <p data-task-source="linked" className="flex flex-wrap items-center gap-x-2 text-sm text-text-secondary">
      <span className="[overflow-wrap:anywhere]">Created from a message in {conversation.name}.</span>
      <Link
        ref={linkRef}
        to="/app/messages/$conversationId"
        params={{ conversationId: conversation.id }}
        search={{ thread: rootId ?? undefined, at: messageId }}
        onClick={(event) => {
          if (opensElsewhere(event)) return;
          // The room may be held as denied from before; the person is a member now.
          openRoomAnew(queryClient, conversation.id, "member");
          if (rootId !== null) openThreadAnew(queryClient, conversation.id, rootId);
        }}
        className="inline-flex min-h-11 items-center rounded-sm font-medium text-brand underline underline-offset-4 outline-none hover:text-brand-hover focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
      >
        Open source
      </Link>
    </p>
  );
}
