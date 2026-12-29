import type { InboxFilter, InboxItem, InboxTab, MessageInboxItem } from "@dotteam/shared/contracts/inbox";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useMatches, useRouter, useRouterState } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import { HandoverEscalationBadge } from "@/components/coordination/handover-escalation-badge";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { openRoomAnew, openThreadAnew, useConversationCapabilities } from "../../api/conversations";
import {
  useInbox,
  useInboxUnreadByTab,
  useInboxUnreadCount,
  useMarkAllInboxItemsRead,
  useMarkInboxItemRead,
} from "../../api/inbox";
import { formatWibInstant } from "../../lib/format";
import { BUSY_BUTTON_CLASS, neverRead, readFailed, useMessagesFeature } from "../workspace-overview/attention-state";
import {
  INBOX_CONVERSATION_LABELS,
  INBOX_EMPTY_STATES,
  INBOX_KIND_LABELS,
  INBOX_TAB_LABELS,
  inboxActorName,
  inboxEscalatedAt,
  inboxItemTarget,
  inboxItemTitle,
  inboxScopeLabel,
  isMessageItem,
  type RecordInboxItem,
} from "./inbox-definitions";

// Inbox (`ui.inbox`, TASK-070, AC-04, AC-14, DEC-032 (6)): the caller's
// notifications in two tabs, Action needed and Updates, newest first. A row
// names the kind, the current source title, project, actor and WIB time, with
// an Unread label (weight plus a labelled dot, never color alone) and, for an
// action item whose obligation no longer stands, a Resolved label. Opening a
// row marks it read and follows its deep link; read never resolves anything.
// Mark all read marks every visible unread item read. No bell, no toast.
// TASK-093: handover items name the live handover title and open it on the
// project's Handovers tab; an escalated offer carries the escalation badge;
// the scheduled escalation has no actor and reads "System".
// TASK-113: a message item names its conversation. TASK-190: it opens the
// message in Messages, and its own Mark read button does without opening.
// Going back finds the tab, the Messages filter and the row again.
// TASK-198: an item of a workflow run opens the run at its step, one of a
// request opens it on the request list. The second line names the project, the
// team or the whole company, and nothing when the project is hidden.

const TAB_ORDER: readonly InboxTab[] = ["action", "updates"];

/** `data-inbox-list-state` of a tab's list. */
export type InboxListState = "loading" | "error" | "empty" | "ready";

/**
 * Skeleton rows stay still: an endless pulse is moving content with no pause
 * control (WCAG 2.2.2, the UI gate's `loop-pause`).
 */
const STILL_LOADING_STATE = "[&_[data-slot=skeleton]]:animate-none";

/** A row further back than this many loads is not looked for on return. */
const RETURN_PAGES_MAX = 10;

/** Touch target below 768 px, the contract's 36 px from `md`. */
const ACTION_BUTTON_CLASS = "h-11 md:h-9";

const ITEM_LINK_CLASS =
  "flex min-h-11 gap-3 px-4 py-3 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

type OnOpen = (event: MouseEvent) => void;

function InboxItemLink({ item, onOpen, children }: { item: RecordInboxItem; onOpen: OnOpen; children: ReactNode }) {
  const className = ITEM_LINK_CLASS;
  const target = inboxItemTarget(item);
  switch (target.kind) {
    case "handover":
      return (
        <Link
          to="/app/projects/$projectId/handovers"
          params={{ projectId: target.projectId }}
          search={{ handover: target.handoverId }}
          onClick={onOpen}
          className={className}
        >
          {children}
        </Link>
      );
    case "task":
      return (
        <Link to="/app/tasks/$taskId" params={{ taskId: target.taskId }} onClick={onOpen} className={className}>
          {children}
        </Link>
      );
    case "update":
      return (
        <Link
          to="/app/projects/$projectId/updates"
          params={{ projectId: target.projectId }}
          onClick={onOpen}
          className={className}
        >
          {children}
        </Link>
      );
    case "project":
      return (
        <Link to="/app/projects/$projectId" params={{ projectId: target.projectId }} onClick={onOpen} className={className}>
          {children}
        </Link>
      );
    case "run":
      return (
        <Link
          to="/app/workflows/runs/$runId"
          params={{ runId: target.runId }}
          search={{ step: target.stepId }}
          onClick={onOpen}
          className={className}
        >
          {children}
        </Link>
      );
    case "request":
      return (
        <Link to="/app/requests" search={{ request: target.requestId }} onClick={onOpen} className={className}>
          {children}
        </Link>
      );
  }
}

/** What the item belongs to: the kind of conversation, the project, or the scope of a run or request. */
function InboxItemPlace({ item }: { item: InboxItem }) {
  if (isMessageItem(item)) {
    return <span data-slot="inbox-conversation-kind">{INBOX_CONVERSATION_LABELS[item.conversation.kind]}</span>;
  }
  if ("scope" in item) {
    return item.scope === null ? null : <span data-slot="inbox-scope">{inboxScopeLabel(item.scope)}</span>;
  }
  return <span data-slot="inbox-project">{item.project.name}</span>;
}

function InboxItemSummary({ item }: { item: InboxItem }) {
  const unread = item.readAt === null;
  const escalatedAt = inboxEscalatedAt(item);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span data-slot="inbox-kind" className="text-text-secondary">
          {INBOX_KIND_LABELS[item.kind]}
        </span>
        {unread ? (
          <span data-slot="inbox-unread" className="inline-flex items-center gap-1.5 font-semibold text-foreground">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand" />
            Unread
          </span>
        ) : null}
        {escalatedAt !== null ? <HandoverEscalationBadge escalatedAt={escalatedAt} /> : null}
        {item.resolved === true ? (
          <span data-slot="inbox-resolved" className="inline-flex items-center gap-1.5 text-text-secondary">
            <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
            Resolved
          </span>
        ) : null}
      </div>
      <p
        data-slot="inbox-title"
        className={cn(
          "break-words text-foreground [overflow-wrap:anywhere]",
          unread ? "font-semibold" : "font-normal",
        )}
      >
        {inboxItemTitle(item)}
      </p>
      <p className="text-sm text-text-secondary">
        <InboxItemPlace item={item} />
        {"scope" in item && item.scope === null ? null : " · "}
        <span data-slot="inbox-actor">{inboxActorName(item)}</span>
        {" · "}
        <time dateTime={item.createdAt} className="tabular-nums">
          {formatWibInstant(item.createdAt)}
        </time>
      </p>
    </div>
  );
}

/** A message item: a link to the message, and beside it a Mark read button while it is unread. */
function MessageItemBody({ item, filter, onOpen }: { item: MessageInboxItem; filter: InboxFilter | undefined; onOpen: OnOpen }) {
  const markRead = useMarkInboxItemRead();
  return (
    <div className="flex flex-col sm:flex-row sm:items-center">
      <Link
        to="/app/messages/$conversationId"
        params={{ conversationId: item.conversation.id }}
        search={{
          thread: item.message.rootId ?? undefined,
          at: item.message.id,
          from: filter === "messages" ? "inbox-messages" : "inbox",
        }}
        onClick={onOpen}
        className={cn(ITEM_LINK_CLASS, "min-w-0 sm:flex-1")}
      >
        <InboxItemSummary item={item} />
      </Link>
      {item.readAt === null ? (
        <div className="flex shrink-0 flex-col items-start gap-1 px-4 pb-3 sm:items-end sm:pt-3">
          <Button
            type="button"
            variant="outline"
            className={ACTION_BUTTON_CLASS}
            aria-disabled={markRead.isPending}
            onClick={(event) => {
              if (markRead.isPending) return;
              // The button goes away once the item is read, so its row takes the focus now.
              event.currentTarget.closest("li")?.focus();
              markRead.mutate({ notificationId: item.id });
            }}
          >
            {markRead.isPending ? "Marking…" : "Mark read"}
            <span className="sr-only">{` ${INBOX_KIND_LABELS[item.kind]}, ${inboxItemTitle(item)}`}</span>
          </Button>
          {markRead.isError ? (
            <p role="alert" className="text-sm text-danger-text">
              This item could not be marked read. Try again.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function InboxItemRow({
  item,
  filter,
  onOpen,
}: {
  item: InboxItem;
  filter: InboxFilter | undefined;
  onOpen: (item: InboxItem, event: MouseEvent) => void;
}) {
  return (
    <li
      data-slot="inbox-item"
      data-inbox-item-id={item.id}
      data-kind={item.kind}
      data-read={item.readAt === null ? "false" : "true"}
      data-resolved={item.resolved === true ? "true" : undefined}
      tabIndex={isMessageItem(item) ? -1 : undefined}
      className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {isMessageItem(item) ? (
        <MessageItemBody item={item} filter={filter} onOpen={(event) => onOpen(item, event)} />
      ) : (
        <InboxItemLink item={item} onOpen={(event) => onOpen(item, event)}>
          <InboxItemSummary item={item} />
        </InboxItemLink>
      )}
    </li>
  );
}

/** The link of the row `itemId`. */
function rowLink(list: HTMLElement | null, itemId: string | undefined): HTMLElement | null {
  if (itemId === undefined) return null;
  return list?.querySelector<HTMLElement>(`[data-inbox-item-id="${CSS.escape(itemId)}"] a`) ?? null;
}

/**
 * Focus in the list: on return it goes to the row that was opened, and from a
 * row that is gone, because its access went, to the one in its place, else to
 * the list itself.
 */
function useRowFocus(items: readonly InboxItem[], query: ReturnType<typeof useInbox>) {
  const { isFetching, hasNextPage, isFetchNextPageError, fetchNextPage } = query;
  const pages = query.data?.pages.length ?? 0;
  const listRef = useRef<HTMLElement>(null);
  const wanted = useRouterState({ select: ({ location }) => location.state.inboxRow });
  const returned = useRef(false);
  useEffect(() => {
    if (wanted === undefined || returned.current || pages === 0) return;
    const item = items.find((candidate) => candidate.id === wanted || ("message" in candidate && candidate.message?.id === wanted));
    if (item === undefined) {
      if (isFetching) return;
      if (hasNextPage && !isFetchNextPageError && pages < RETURN_PAGES_MAX) {
        void fetchNextPage();
        return;
      }
    }
    returned.current = true;
    // Whoever moved on meanwhile keeps their place.
    if (document.activeElement === document.body) (rowLink(listRef.current, item?.id) ?? listRef.current)?.focus();
  }, [wanted, items, pages, isFetching, hasNextPage, isFetchNextPageError, fetchNextPage]);

  /** The row that had the focus last, and where it stood. */
  const focused = useRef<{ id: string; index: number } | null>(null);
  useLayoutEffect(() => {
    if (focused.current === null) return;
    const { id, index } = focused.current;
    const now = items.findIndex((item) => item.id === id);
    if (now >= 0) {
      focused.current.index = now;
      return;
    }
    focused.current = null;
    if (document.activeElement !== document.body) return;
    (rowLink(listRef.current, (items[index] ?? items.at(-1))?.id) ?? listRef.current)?.focus();
  }, [items]);
  function onFocus(target: EventTarget) {
    const id = target instanceof Element ? target.closest<HTMLElement>("[data-inbox-item-id]")?.dataset.inboxItemId : undefined;
    focused.current = id === undefined ? null : { id, index: items.findIndex((item) => item.id === id) };
  }
  return { listRef, onFocus };
}

function InboxList({
  tab,
  filter,
  filterKnown,
  onClearFilter,
}: {
  tab: InboxTab;
  filter: InboxFilter | undefined;
  /** Until this holds nothing is asked for, and the list loads. */
  filterKnown: boolean;
  onClearFilter: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const query = useInbox(tab, filter, filterKnown);
  const markRead = useMarkInboxItemRead({ waits: true });
  const { data } = query;
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  const { listRef, onFocus } = useRowFocus(items, query);

  let state: InboxListState;
  if (query.data === undefined) {
    state = neverRead(query) ? "error" : "loading";
  } else {
    state = items.length === 0 ? "empty" : "ready";
  }

  function open(item: InboxItem, event: MouseEvent) {
    // These open another tab or window; this page stays.
    if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
      const { href, state: entry } = router.history.location;
      // Written before the link adds its own entry, so Back finds the row.
      router.history.replace(href, { ...entry, inboxRow: item.id });
      router.history.flush();
      if (isMessageItem(item)) {
        // Held as denied from before, perhaps; the item shows that the person is a member. The room first, it drops its threads.
        openRoomAnew(queryClient, item.conversation.id, "member");
        if (item.message.rootId !== null) openThreadAnew(queryClient, item.conversation.id, item.message.rootId);
      }
    }
    if (item.readAt === null) {
      markRead.mutate({ notificationId: item.id });
    }
  }

  const failedRefresh = query.data !== undefined && readFailed(query) && !query.isFetchNextPageError;

  const refreshAlert = failedRefresh ? (
    <p role="alert" className="text-sm text-danger-text">
      The inbox could not be refreshed. {items.length === 0 ? "There may be new items." : "These items may be out of date."}
    </p>
  ) : null;

  let body: ReactNode;
  switch (state) {
    case "loading":
      body = (
        <DataState
          state="loading"
          label={`Loading ${INBOX_TAB_LABELS[tab]}…`}
          rows={4}
          className={STILL_LOADING_STATE}
        />
      );
      break;
    case "error":
      body = (
        <DataState
          state="error"
          title="The inbox could not be loaded."
          onRetry={() => {
            // The button goes away, or is disabled, while it tries.
            listRef.current?.focus();
            void query.refetch();
          }}
          retrying={query.isFetching}
        />
      );
      break;
    case "empty":
      body = (
        <>
          {filter === undefined ? (
            <DataState state="empty" {...INBOX_EMPTY_STATES[tab]} />
          ) : (
            <DataState
              state="empty"
              title="No message updates."
              description="Mentions in messages and replies in threads you follow appear here."
              action={
                <Button type="button" variant="outline" className={ACTION_BUTTON_CLASS} onClick={onClearFilter}>
                  Clear filters
                </Button>
              }
            />
          )}
          {refreshAlert}
        </>
      );
      break;
    case "ready":
      body = (
        <>
          <ul
            aria-label={INBOX_TAB_LABELS[tab]}
            className="divide-y divide-border overflow-hidden rounded-lg border border-border"
          >
            {items.map((item) => (
              <InboxItemRow key={item.id} item={item} filter={filter} onOpen={open} />
            ))}
          </ul>
          {refreshAlert}
          {query.hasNextPage ? (
            <div className="flex flex-col items-start gap-2">
              {query.isFetchNextPageError ? (
                <p role="alert" className="text-sm text-danger-text">
                  More items could not be loaded. Try again.
                </p>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className={ACTION_BUTTON_CLASS}
                onClick={() => void query.fetchNextPage()}
                disabled={query.isFetchingNextPage}
              >
                {query.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      );
      break;
  }

  return (
    <section
      ref={listRef}
      aria-label={INBOX_TAB_LABELS[tab]}
      tabIndex={-1}
      onFocus={(event) => onFocus(event.target)}
      data-inbox-list-state={state}
      className="flex flex-col gap-3 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {body}
    </section>
  );
}

function useRouteId(): string | undefined {
  return useMatches({ select: (matches) => matches.at(-1)?.routeId });
}

/** Unread items of a tab, inside its label. */
function TabUnread({ count }: { count: number | undefined }) {
  if (!count) return null;
  return (
    <span data-slot="inbox-tab-unread" className="text-xs font-semibold text-brand tabular-nums">
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{count} unread</span>
    </span>
  );
}

/** `/app/inbox`: the tab and the filter come from the URL, so Back from an opened item returns to them. */
export function InboxPage({
  tab,
  filter: wantedFilter,
  onTabChange,
  onFilterChange,
}: {
  tab: InboxTab;
  filter: InboxFilter | undefined;
  onTabChange: (tab: InboxTab) => void;
  onFilterChange: (filter: InboxFilter | undefined) => void;
}) {
  const unread = useInboxUnreadCount();
  const unreadCount = unread.data;
  const unreadByTab = useInboxUnreadByTab().data;
  // Without Messages there is no filter, also when the URL names one. A URL
  // that names one waits until that is known, so the list loads once.
  const capabilities = useConversationCapabilities();
  const roomsOn = useMessagesFeature("rooms");
  const filter = roomsOn ? wantedFilter : undefined;
  const filterKnown = wantedFilter === undefined || capabilities.data !== undefined || neverRead(capabilities);
  const filterRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  // "Try again" goes away once it is known; the focus goes to what took its place.
  const triedAgain = useRef(false);
  useEffect(() => {
    if (capabilities.data === undefined || !triedAgain.current) return;
    triedAgain.current = false;
    if (document.activeElement !== document.body) return;
    (filterRef.current ?? tabsRef.current?.querySelector<HTMLElement>("[role=tab][data-state=active]"))?.focus();
  }, [capabilities.data]);
  // The same query as the tab's list (deduplicated by key): the status speaks
  // only once that list has loaded, never above a skeleton or a load error.
  const listLoaded = useInbox(tab, filter, filterKnown).data !== undefined;
  const markAll = useMarkAllInboxItemsRead();
  const statusId = useId();
  const { isError: markAllFailed, reset: resetMarkAll } = markAll;

  // A failed Mark all read stops being news once nothing is unread (another
  // tab, the poll or opened rows read everything): the error clears with it.
  useEffect(() => {
    if (unreadCount === 0 && markAllFailed) resetMarkAll();
  }, [unreadCount, markAllFailed, resetMarkAll]);

  let unreadText: string | null = null;
  if (unreadCount !== undefined && listLoaded) {
    unreadText = unreadCount === 0 ? "All read" : `${unreadCount} unread`;
    if (readFailed(unread)) unreadText += " when last checked";
  } else if (neverRead(unread) && listLoaded) {
    unreadText = "Unread items could not be counted.";
  }

  return (
    <main
      data-route-id={useRouteId()}
      data-inbox-tab={tab}
      className="flex min-w-0 flex-col gap-6 bg-background p-4 md:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Inbox</h1>
          <p id={statusId} data-slot="inbox-unread-status" className="min-h-5 text-sm text-text-secondary">
            {unreadText}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className={ACTION_BUTTON_CLASS}
          aria-describedby={statusId}
          disabled={unreadCount === undefined || unreadCount === 0 || markAll.isPending}
          onClick={() => markAll.mutate()}
        >
          {markAll.isPending ? "Marking…" : "Mark all read"}
        </Button>
      </div>
      {markAllFailed && unreadCount !== 0 ? (
        <p role="alert" className="text-sm text-danger-text">
          The items could not be marked read. Try again.
        </p>
      ) : null}
      <Tabs value={tab} onValueChange={(value) => onTabChange(value === "updates" ? "updates" : "action")}>
        <TabsList ref={tabsRef} className="h-11 md:h-9">
          {TAB_ORDER.map((value) => (
            <TabsTrigger key={value} value={value} className="min-w-11 px-4 md:px-3">
              {INBOX_TAB_LABELS[value]} <TabUnread count={unreadByTab?.[value]} />
            </TabsTrigger>
          ))}
        </TabsList>
        {TAB_ORDER.map((value) => (
          <TabsContent key={value} value={value} className="flex flex-col gap-3 pt-2">
            {value === "updates" && roomsOn ? (
              <Button
                ref={filterRef}
                type="button"
                variant="outline"
                aria-pressed={filter === "messages"}
                className={cn(
                  "self-start font-normal",
                  ACTION_BUTTON_CLASS,
                  filter === "messages" && "border-brand text-brand hover:text-brand-hover",
                )}
                onClick={() => onFilterChange(filter === "messages" ? undefined : "messages")}
              >
                Messages
              </Button>
            ) : value === "updates" && wantedFilter !== undefined && neverRead(capabilities) ? (
              <div role="status" data-slot="inbox-filter-unknown" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <p className="text-sm text-text-secondary">The Messages filter could not be loaded, so all updates show.</p>
                <Button
                  type="button"
                  variant="outline"
                  className={cn(ACTION_BUTTON_CLASS, BUSY_BUTTON_CLASS)}
                  aria-disabled={capabilities.isFetching}
                  onClick={() => {
                    if (capabilities.isFetching) return;
                    triedAgain.current = true;
                    void capabilities.refetch();
                  }}
                >
                  {capabilities.isFetching ? "Trying again…" : "Try again"}
                </Button>
              </div>
            ) : null}
            <InboxList
              key={filter ?? "all"}
              tab={value}
              filter={value === "updates" ? filter : undefined}
              filterKnown={filterKnown}
              onClearFilter={() => {
                // The button goes away with the filter.
                filterRef.current?.focus();
                onFilterChange(undefined);
              }}
            />
          </TabsContent>
        ))}
      </Tabs>
    </main>
  );
}
