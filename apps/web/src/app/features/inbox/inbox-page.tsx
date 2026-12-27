import type { InboxItem, InboxTab, MessageInboxItem } from "@dotteam/shared/contracts/inbox";
import { Link, useMatches } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { useEffect, useId, type ReactNode } from "react";
import { HandoverEscalationBadge } from "@/components/coordination/handover-escalation-badge";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  useInbox,
  useInboxUnreadCount,
  useMarkAllInboxItemsRead,
  useMarkInboxItemRead,
} from "../../api/inbox";
import { formatWibInstant } from "../../lib/format";
import {
  INBOX_CONVERSATION_LABELS,
  INBOX_EMPTY_STATES,
  INBOX_KIND_LABELS,
  INBOX_TAB_LABELS,
  inboxActorName,
  inboxEscalatedAt,
  inboxItemTarget,
  inboxItemTitle,
  type ProjectInboxItem,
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
// TASK-113: a message item names its conversation. Messages has no screen yet,
// so the row is no link; its own Mark read button does what opening does.

const TAB_ORDER: readonly InboxTab[] = ["action", "updates"];

/** `data-inbox-list-state` of a tab's list. */
export type InboxListState = "loading" | "error" | "empty" | "ready";

/**
 * Skeleton rows stay still: an endless pulse is moving content with no pause
 * control (WCAG 2.2.2, the UI gate's `loop-pause`).
 */
const STILL_LOADING_STATE = "[&_[data-slot=skeleton]]:animate-none";

/** Touch target below 768 px, the contract's 36 px from `md`. */
const ACTION_BUTTON_CLASS = "h-11 md:h-9";

function InboxItemLink({ item, onOpen, children }: { item: ProjectInboxItem; onOpen: () => void; children: ReactNode }) {
  const className =
    "flex min-h-11 gap-3 px-4 py-3 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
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
  }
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
        {item.project === null ? (
          <span data-slot="inbox-conversation-kind">{INBOX_CONVERSATION_LABELS[item.conversation.kind]}</span>
        ) : (
          <span data-slot="inbox-project">{item.project.name}</span>
        )}
        {" · "}
        <span data-slot="inbox-actor">{inboxActorName(item)}</span>
        {" · "}
        <time dateTime={item.createdAt} className="tabular-nums">
          {formatWibInstant(item.createdAt)}
        </time>
      </p>
    </div>
  );
}

/** A message item: no link, and a Mark read button while it is unread. */
function MessageItemBody({ item }: { item: MessageInboxItem }) {
  const markRead = useMarkInboxItemRead();
  return (
    <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
      <InboxItemSummary item={item} />
      {item.readAt === null ? (
        <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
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

function InboxItemRow({ item, onOpen }: { item: InboxItem; onOpen: (item: InboxItem) => void }) {
  return (
    <li
      data-slot="inbox-item"
      data-inbox-item-id={item.id}
      data-kind={item.kind}
      data-read={item.readAt === null ? "false" : "true"}
      data-resolved={item.resolved === true ? "true" : undefined}
      tabIndex={item.project === null ? -1 : undefined}
      className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {item.project === null ? (
        <MessageItemBody item={item} />
      ) : (
        <InboxItemLink item={item} onOpen={() => onOpen(item)}>
          <InboxItemSummary item={item} />
        </InboxItemLink>
      )}
    </li>
  );
}

function InboxList({ tab }: { tab: InboxTab }) {
  const query = useInbox(tab);
  const markRead = useMarkInboxItemRead();
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  let state: InboxListState;
  if (query.data === undefined) {
    state = query.isError ? "error" : "loading";
  } else {
    state = items.length === 0 ? "empty" : "ready";
  }

  function open(item: InboxItem) {
    if (item.readAt === null) {
      markRead.mutate({ notificationId: item.id });
    }
  }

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
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      );
      break;
    case "empty":
      body = <DataState state="empty" {...INBOX_EMPTY_STATES[tab]} />;
      break;
    case "ready":
      body = (
        <>
          <ul
            aria-label={INBOX_TAB_LABELS[tab]}
            className="divide-y divide-border overflow-hidden rounded-lg border border-border"
          >
            {items.map((item) => (
              <InboxItemRow key={item.id} item={item} onOpen={open} />
            ))}
          </ul>
          {query.isError && !query.isFetchNextPageError ? (
            <p role="alert" className="text-sm text-danger-text">
              The inbox could not be refreshed. These items may be out of date.
            </p>
          ) : null}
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
    <section data-inbox-list-state={state} className="flex flex-col gap-3">
      {body}
    </section>
  );
}

function useRouteId(): string | undefined {
  return useMatches({ select: (matches) => matches.at(-1)?.routeId });
}

/** `/app/inbox`: the tab comes from the URL, so Back from an opened item returns to it. */
export function InboxPage({ tab, onTabChange }: { tab: InboxTab; onTabChange: (tab: InboxTab) => void }) {
  const unreadCount = useInboxUnreadCount().data;
  // The same query as the tab's list (deduplicated by key): the status speaks
  // only once that list has loaded, never above a skeleton or a load error.
  const listLoaded = useInbox(tab).data !== undefined;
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
        <TabsList className="h-11 md:h-9">
          {TAB_ORDER.map((value) => (
            <TabsTrigger key={value} value={value} className="min-w-11 px-4 md:px-3">
              {INBOX_TAB_LABELS[value]}
            </TabsTrigger>
          ))}
        </TabsList>
        {TAB_ORDER.map((value) => (
          <TabsContent key={value} value={value} className="pt-2">
            <InboxList tab={value} />
          </TabsContent>
        ))}
      </Tabs>
    </main>
  );
}
