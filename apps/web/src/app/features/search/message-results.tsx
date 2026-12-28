import type { MessageSearchItem } from "@dotteam/shared/contracts/conversations";
import { epochMsToInstant } from "@dotteam/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, type FocusEvent } from "react";
import { DataState } from "@/components/data-state/data-state";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { openRoomAnew, openThreadAnew } from "../../api/conversations";
import type { useMessageSearch } from "../../api/search";
import { formatWibInstant } from "../../lib/format";
import { opensElsewhere } from "../messages/return-link";
import { TOUCH_BUTTON } from "../task-detail/task-command-dialog";
import { excerptParts } from "./excerpt-parts";

// The Messages tab of Search (`ui.message-search`, TASK-192, AC-26): hits of
// the conversations the person belongs to now, newest first. A hit leads to
// the message itself, and Back to the hit: same query, row and scroll.

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The message hit that was opened from this search, and how far the page was scrolled. */
    searchHit?: { messageId: string; scrollY: number };
  }
}

type MessageSearchQuery = ReturnType<typeof useMessageSearch>;

/** How far the list loads to find the hit to return to. */
const RETURN_PAGES_MAX = 10;

/** What the tab shows for a query that was sent. A failure or a refusal is `error`, never `empty`. */
export function messageSearchState(query: MessageSearchQuery): "loading" | "error" | "empty" | "results" {
  if (query.data === undefined) return query.isError || query.fetchStatus === "paused" ? "error" : "loading";
  // Asked again only by the person.
  if (query.data.pages.some(({ denied }) => denied)) return query.isFetching ? "loading" : "error";
  return query.data.pages.every((page) => page.items.length === 0) ? "empty" : "results";
}

/** The number of all hits; unknown before an answer and after a refusal. */
export function messageSearchCount(query: MessageSearchQuery): number | undefined {
  const first = query.data?.pages[0];
  return first === undefined || first.denied ? undefined : first.count;
}

/** On return, scrolls back and puts the focus on the hit that was opened; without it on the tab. */
function useReturnToHit(panel: { current: HTMLElement | null }, items: readonly MessageSearchItem[], query: MessageSearchQuery) {
  const { isFetching, hasNextPage, isFetchNextPageError, fetchNextPage } = query;
  const pages = query.data?.pages.length ?? 0;
  const wanted = useRouterState({ select: ({ location }) => location.state.searchHit });
  const returned = useRef(false);
  useEffect(() => {
    if (wanted === undefined || returned.current || pages === 0) return;
    // Whoever moved on meanwhile keeps their place, and no page is loaded for it.
    if (document.activeElement !== document.body) {
      returned.current = true;
      return;
    }
    const isThere = items.some(({ messageId }) => messageId === wanted.messageId);
    if (!isThere && isFetching) return;
    if (!isThere && hasNextPage && !isFetchNextPageError && pages < RETURN_PAGES_MAX) {
      void fetchNextPage();
      return;
    }
    returned.current = true;
    const link = hitLink(panel.current, wanted.messageId);
    if (link === null) {
      focusTab();
      return;
    }
    window.scrollTo(0, wanted.scrollY);
    link.focus({ preventScroll: true });
    // Newer hits may have pushed it out of the view.
    link.scrollIntoView({ block: "nearest" });
  }, [wanted, items, pages, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage, panel]);
}

/**
 * Keeps the focus when what had it is gone: the row in its place, the first
 * row of the page that was loaded last, else the tab.
 */
function useKeptFocus(panel: { current: HTMLElement | null }, items: readonly MessageSearchItem[], loading: boolean) {
  const last = useRef<{ element: HTMLElement; messageId: string | undefined; index: number } | null>(null);
  useLayoutEffect(() => {
    if (last.current === null || loading) return;
    const { element, messageId, index } = last.current;
    if (element.isConnected) {
      if (messageId !== undefined) last.current.index = items.findIndex((item) => item.messageId === messageId);
      return;
    }
    last.current = null;
    if (document.activeElement !== document.body) return;
    const link = hitLink(panel.current, (items[index] ?? items.at(-1))?.messageId);
    if (link === null) focusTab();
    else link.focus();
  }, [items, loading, panel]);
  function remember(element: HTMLElement) {
    const messageId = element.closest<HTMLElement>("[data-result-id]")?.dataset.resultId;
    const row = items.findIndex((item) => item.messageId === messageId);
    last.current = { element, messageId, index: row < 0 ? items.length : row };
  }
  return {
    onFocus: ({ target }: FocusEvent<HTMLElement>) => remember(target),
    // React sends no blur for an element it removes. When only the window lost the focus, the element still has it.
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      if (document.activeElement !== target) last.current = null;
    },
    /** Another page is asked for with a button that may stay. */
    onLoadMore: remember,
  };
}

function hitLink(panel: HTMLElement | null, messageId: string | undefined): HTMLElement | null {
  if (messageId === undefined) return null;
  return panel?.querySelector<HTMLElement>(`[data-result-id="${CSS.escape(messageId)}"] a`) ?? null;
}

function focusTab(): void {
  document.querySelector<HTMLElement>("[data-search-tab=message]")?.focus();
}

function HitRow({ item, q }: { item: MessageSearchItem; q: string | undefined }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { messageId, rootId, conversation } = item;
  return (
    <li data-search-result="message" data-result-id={messageId} className="flex flex-col gap-1 px-4 py-3">
      <Link
        to="/app/messages/$conversationId"
        params={{ conversationId: conversation.id }}
        search={{ thread: rootId ?? undefined, at: messageId }}
        onClick={(event) => {
          if (opensElsewhere(event)) return;
          const { href, state } = router.history.location;
          // Written before the link adds its own entry, so Back finds the hit.
          router.history.replace(href, { ...state, searchHit: { messageId, scrollY: window.scrollY } });
          router.history.flush();
          // The room may be held as denied from before; the person is a member now.
          openRoomAnew(queryClient, conversation.id, "member");
          if (rootId !== null) openThreadAnew(queryClient, conversation.id, rootId);
        }}
        className="flex min-h-11 flex-col gap-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring [&:hover_[data-slot=hit-room]]:underline"
      >
        <span data-slot="hit-room" className="font-medium text-foreground underline-offset-4 [overflow-wrap:anywhere]">
          {conversation.name}
        </span>
        <span className="text-sm text-foreground [overflow-wrap:anywhere]">
          {personName(item.sender.name)}:{" "}
          {excerptParts(item.excerpt, q).map((part, index) =>
            part.hit ? (
              <mark key={index} className="rounded-xs bg-soft-amber font-semibold text-foreground">
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )}
        </span>
      </Link>
      <p className="text-sm text-text-secondary">
        {rootId === null ? "Message" : "Reply"} of{" "}
        <time dateTime={item.createdAt} className="tabular-nums">
          {formatWibInstant(item.createdAt)}
        </time>
      </p>
    </li>
  );
}

export function MessageResults({
  q,
  query,
  state,
}: {
  q: string | undefined;
  query: MessageSearchQuery;
  state: "loading" | "error" | "empty" | "results";
}) {
  const { data } = query;
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const count = messageSearchCount(query) ?? 0;
  const panel = useRef<HTMLDivElement>(null);
  useReturnToHit(panel, items, query);
  const { onFocus, onBlur, onLoadMore } = useKeptFocus(panel, items, state === "loading");

  return (
    <div ref={panel} data-slot="message-results" onFocus={onFocus} onBlur={onBlur} className="flex flex-col gap-3">
      <p className="text-sm text-text-secondary">
        Newest first, from the conversations you belong to. The filters above do not apply to messages.
      </p>
      <p role="status" className="sr-only">
        {state === "results" ? `${count} ${count === 1 ? "message matches" : "messages match"}.` : state === "empty" ? "No messages match." : ""}
      </p>
      {data !== undefined && state !== "error" && (query.isRefetchError || query.fetchStatus === "paused") ? (
        <p role="status" data-slot="message-results-stale" className="text-sm text-warning-text">
          Could not refresh. These results are from {formatWibInstant(epochMsToInstant(query.dataUpdatedAt))}.
        </p>
      ) : null}
      {state === "loading" ? (
        <DataState state="loading" label="Searching messages…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
      ) : state === "error" ? (
        <DataState
          state="error"
          title="Messages could not be searched."
          description="The other result types are not affected. Try again."
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
          className="py-0"
        />
      ) : state === "empty" ? (
        <DataState
          state="empty"
          title="No messages match"
          description="No message in the conversations you belong to contains this text."
          className="py-0"
        />
      ) : (
        <>
          <ul
            data-slot="search-results"
            aria-label="Messages"
            className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background"
          >
            {items.map((item) => (
              <HitRow key={item.messageId} item={item} q={q} />
            ))}
          </ul>
          {query.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              className={`${TOUCH_BUTTON} self-start`}
              aria-disabled={query.isFetchingNextPage}
              onClick={({ currentTarget }) => {
                if (query.isFetchingNextPage) return;
                onLoadMore(currentTarget);
                void query.fetchNextPage();
              }}
            >
              {query.isFetchingNextPage ? "Loading more…" : "Load more messages"}
            </Button>
          ) : null}
          {query.isFetchNextPageError ? (
            <p role="alert" className="text-sm text-danger-text">
              More messages could not be loaded. Try again.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
