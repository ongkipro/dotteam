import type { SavedMessage } from "@dotteam/shared/contracts/conversations";
import { epochMsToInstant } from "@dotteam/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { openRoomAnew, openThreadAnew, useSavedMessages, useSaveMessage } from "../../api/conversations";
import { formatWibInstant } from "../../lib/format";
import { STILL_LOADING_STATE } from "./messages-page";
import { noteReturn, opensElsewhere } from "./return-link";

// The saved messages of the person (`/app/messages/saved`, TASK-116, UI-11):
// latest save first, only from rooms they belong to now. Opening one leads to
// the message itself, Remove takes only the private pointer away.

/** The heading of the list; it takes focus when the list opens. */
export const SAVED_HEADING_ID = "messages-saved-heading";

/** How far the list loads to find the row to return to. */
const RETURN_PAGES_MAX = 10;

function rowLink(list: HTMLElement | null, messageId: string | undefined): HTMLElement | null {
  if (messageId === undefined) return null;
  return list?.querySelector<HTMLElement>(`[data-saved-message="${CSS.escape(messageId)}"] a`) ?? null;
}

/**
 * Focus in the list: on return on the row that was opened, and from a row that
 * is gone, removed or without access now, on the one in its place, else on the heading.
 */
function useSavedFocus(items: readonly SavedMessage[], query: ReturnType<typeof useSavedMessages>) {
  const { isFetching, hasNextPage, isFetchNextPageError, fetchNextPage } = query;
  const pages = query.data?.pages.length ?? 0;
  const listRef = useRef<HTMLUListElement>(null);
  const focusRow = (messageId: string | undefined) =>
    (rowLink(listRef.current, messageId) ?? document.getElementById(SAVED_HEADING_ID))?.focus();
  const wanted = useRouterState({ select: ({ location }) => location.state.savedRow });
  const returned = useRef(false);
  useEffect(() => {
    if (wanted === undefined || returned.current || pages === 0) return;
    const isThere = items.some(({ messageId }) => messageId === wanted);
    if (!isThere && isFetching) return;
    if (!isThere && hasNextPage && !isFetchNextPageError && pages < RETURN_PAGES_MAX) {
      void fetchNextPage();
      return;
    }
    returned.current = true;
    // Whoever moved on meanwhile keeps their place.
    const focused = document.activeElement;
    if (focused === document.body || focused?.id === SAVED_HEADING_ID) focusRow(wanted);
  }, [wanted, items, pages, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage]);

  /** The row that had the focus last, and where it stood. */
  const last = useRef<{ messageId: string; index: number } | null>(null);
  useLayoutEffect(() => {
    if (last.current === null) return;
    const { messageId, index } = last.current;
    const now = items.findIndex((item) => item.messageId === messageId);
    if (now >= 0) {
      last.current.index = now;
      return;
    }
    last.current = null;
    if (document.activeElement === document.body) focusRow((items[index] ?? items.at(-1))?.messageId);
  }, [items]);
  function onFocus(target: Element) {
    const messageId = target.closest<HTMLElement>("[data-saved-message]")?.dataset.savedMessage;
    last.current =
      messageId === undefined ? null : { messageId, index: items.findIndex((item) => item.messageId === messageId) };
  }
  return { listRef, onFocus };
}

function SavedRow({ item, onRemoved }: { item: SavedMessage; onRemoved: () => void }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { mutateAsync, isPending, isError } = useSaveMessage();
  const { messageId, rootId, conversation } = item;
  const sender = personName(item.sender.name);
  return (
    <li
      data-slot="saved-message"
      data-saved-message={messageId}
      className="flex flex-col gap-x-4 gap-y-1 border-b border-border py-2 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          to="/app/messages/$conversationId"
          params={{ conversationId: conversation.id }}
          search={{ thread: rootId ?? undefined, at: messageId, from: "saved" }}
          onClick={(event) => {
            if (opensElsewhere(event)) return;
            // Written before the link adds its own entry, so Back finds the row.
            noteReturn(router, { savedRow: messageId });
            // The room may be held as denied from before; the person is a member now.
            openRoomAnew(queryClient, conversation.id, "member");
            if (rootId !== null) openThreadAnew(queryClient, conversation.id, rootId);
          }}
          className="group -mx-3 flex min-h-11 items-center gap-3 rounded-md px-3 py-2 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              data-slot="saved-room"
              className="font-semibold text-foreground underline-offset-4 group-hover:underline group-focus-visible:underline [overflow-wrap:anywhere]"
            >
              {conversation.name}
            </span>
            <span className="line-clamp-3 text-sm text-foreground [overflow-wrap:anywhere]">
              {sender}: {item.excerpt}
            </span>
            <span className="text-sm text-text-secondary">
              {rootId === null ? "Sent" : "Reply, sent"} {formatWibInstant(item.createdAt)}
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
        </Link>
        {isError && !isPending ? (
          <p role="alert" className="text-sm text-danger-text">
            This was not confirmed. Try again; removing twice changes nothing more.
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="outline"
        className="h-11 shrink-0 self-start sm:self-center md:h-9"
        aria-disabled={isPending}
        onClick={() => {
          if (isPending) return;
          // The row is gone by then, a failure shows in it.
          mutateAsync({ conversationId: conversation.id, messageId, saved: false }).then(onRemoved, () => undefined);
        }}
      >
        {isPending ? "Removing…" : "Remove"}
        <span className="sr-only">
          {" "}
          the message of {sender} in {conversation.name} from Saved
        </span>
      </Button>
    </li>
  );
}

export function SavedPane() {
  const query = useSavedMessages();
  const { data } = query;
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const { listRef, onFocus } = useSavedFocus(items, query);
  const [removed, setRemoved] = useState(0);
  const count = data?.pages[0]?.count ?? 0;

  let state: "loading" | "error" | "denied" | "empty" | "ready";
  let body: ReactNode;
  if (data === undefined) {
    const failed = query.isError || query.fetchStatus === "paused";
    state = failed ? "error" : "loading";
    body = failed ? (
      <DataState state="error" title="Your saved messages could not be loaded." onRetry={() => void query.refetch()} retrying={query.isFetching} />
    ) : (
      <DataState state="loading" label="Loading saved messages…" rows={4} className={STILL_LOADING_STATE} />
    );
  } else if (data.pages.some(({ denied }) => denied)) {
    state = "denied";
    body = <DataState state="not-available" title="Saved messages are not available now." />;
  } else if (items.length === 0 && !query.hasNextPage) {
    state = "empty";
    body = <DataState state="empty" title="Nothing saved." description="Save a message to find it here." />;
  } else {
    state = "ready";
    body = (
      <ul ref={listRef} aria-label="Saved messages" className="flex flex-col" onFocus={(event) => onFocus(event.target)}>
        {items.map((item) => (
          <SavedRow key={item.messageId} item={item} onRemoved={() => setRemoved((times) => times + 1)} />
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby={SAVED_HEADING_ID} data-saved-state={state} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-2 md:px-6">
        <div className="flex min-h-12 min-w-0 items-center gap-2">
          <Link
            to="/app/messages"
            aria-label="Back to all conversations"
            className="-ms-3 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring @3xl:hidden"
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 id={SAVED_HEADING_ID} tabIndex={-1} className="text-lg leading-6 font-semibold text-foreground outline-none">
              Saved
            </h1>
            <p className="text-sm text-text-secondary">
              {state === "ready" ? `${count} ${count === 1 ? "message" : "messages"}, latest first. ` : ""}Only you see this list.
            </p>
          </div>
        </div>
      </div>
      {/* `relative`: as the message stream, the hidden texts stay inside the scroller. */}
      <div className="relative flex min-h-0 max-w-3xl flex-1 flex-col gap-3 overflow-y-auto px-4 py-2 md:px-6">
        {data !== undefined && (query.isRefetchError || query.fetchStatus === "paused") ? (
          <p role="status" data-slot="saved-stale" className="text-sm text-warning-text">
            Could not refresh. This list is from {formatWibInstant(epochMsToInstant(query.dataUpdatedAt))}.
          </p>
        ) : null}
        {body}
        {query.hasNextPage ? (
          <div className="flex flex-col items-start gap-2 pb-3">
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              aria-disabled={query.isFetchingNextPage}
              onClick={() => {
                if (!query.isFetchingNextPage) void query.fetchNextPage();
              }}
            >
              {query.isFetchingNextPage ? "Loading…" : "Show more"}
            </Button>
            {query.isFetchNextPageError ? (
              <p role="alert" className="text-sm text-danger-text">
                More saved messages could not be loaded. Try again.
              </p>
            ) : null}
          </div>
        ) : null}
        <p role="status" className="sr-only">
          {removed === 0 ? "" : `Removed from Saved. ${count} left.`}
        </p>
      </div>
    </section>
  );
}
