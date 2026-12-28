import type { SavedMessage } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { openRoomAnew, openThreadAnew, useSavedMessages } from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { opensElsewhere } from "../messages/return-link";
import { attentionState, FAILED_STATE_CLASS, useOwnRead } from "../workspace-overview/attention-state";
import { StaleNotice } from "../workspace-overview/overview-section";

// "Saved messages" of My Work (`ui.attention`, TASK-118, UI-05): the latest
// private pointers of the person, below their work, because a save is neither
// a task nor a deadline. Removing one belongs to the list in Messages.

/** Saves that show before the link to all of them. */
const SAVED_LIMIT = 3;

function SavedLink({ item }: { item: SavedMessage }) {
  const queryClient = useQueryClient();
  const { messageId, rootId, conversation } = item;
  return (
    <Link
      to="/app/messages/$conversationId"
      params={{ conversationId: conversation.id }}
      search={{ thread: rootId ?? undefined, at: messageId }}
      onClick={(event) => {
        if (opensElsewhere(event)) return;
        // The room may be held as denied from before; the person is a member now.
        openRoomAnew(queryClient, conversation.id, "member");
        if (rootId !== null) openThreadAnew(queryClient, conversation.id, rootId);
      }}
      className="flex min-h-11 flex-col gap-0.5 px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="font-medium text-foreground [overflow-wrap:anywhere]">{conversation.name}</span>
      <span className="line-clamp-2 text-foreground [overflow-wrap:anywhere]">
        {personName(item.sender.name)}: {item.excerpt}
      </span>
      <span className="text-sm text-text-secondary">
        {rootId === null ? "Message" : "Reply"} of {formatWibInstant(item.createdAt)}
      </span>
    </Link>
  );
}

/** Rendered only while `saves` is on (`HM-R5`). */
export function SavedMessagesSection() {
  const headingId = useId();
  const query = useSavedMessages();
  const read = useOwnRead(query);
  const first = read.data?.pages[0];
  // The server refused the list, on this visit or before; it holds nothing and is not asked for again.
  if (query.data?.pages[0]?.denied) return null;
  const items = first?.items.slice(0, SAVED_LIMIT) ?? [];
  const count = first?.count ?? 0;
  const state = attentionState(read, items.length);
  const retry = () => void query.refetch();
  return (
    <section aria-labelledby={headingId} data-saved-section={state} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 id={headingId} className="text-base leading-6 font-semibold text-foreground">
          Saved messages
        </h2>
        <p className="text-sm text-text-secondary">Only you see these. A saved message is not a task.</p>
      </div>
      {state === "loading" ? (
        <DataState
          state="loading"
          label="Loading saved messages…"
          rows={2}
          className="py-0 [&_[data-slot=skeleton]]:animate-none"
        />
      ) : state === "error" ? (
        <DataState
          state="error"
          title="Your saved messages could not be loaded."
          onRetry={retry}
          retrying={query.isFetching}
          className={FAILED_STATE_CLASS}
        />
      ) : (
        <>
          {items.length === 0 ? (
            <DataState state="empty" title="Nothing saved" description="Save a message to find it here." className="py-0" />
          ) : (
            <ul
              aria-labelledby={headingId}
              className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background"
            >
              {items.map((item) => (
                <li key={item.messageId} data-saved-message={item.messageId}>
                  <SavedLink item={item} />
                </li>
              ))}
            </ul>
          )}
          {state === "stale" ? (
            <StaleNotice onRetry={retry} retrying={query.isFetching}>
              Could not refresh. This list may be out of date.
            </StaleNotice>
          ) : null}
          {count > 0 ? (
            <Link
              to="/app/messages/saved"
              data-slot="open-saved"
              className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
            >
              {count > items.length ? `View all ${count} saved messages` : "Open Saved"}
            </Link>
          ) : null}
        </>
      )}
    </section>
  );
}
