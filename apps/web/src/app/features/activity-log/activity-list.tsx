import type { ActivityItem } from "@dotteam/shared/contracts/activity";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  activitySentence,
  DELETED_RECORD_COPY,
  formatActivityRowTime,
  groupActivityByWibDay,
  recordDisplay,
} from "./activity-logic";
import { TransportBadge } from "./transport-badge";

/**
 * Row-shaped loading placeholders inside the same bordered list frame as real
 * activity rows (`V8`).
 */
export function ActivityLoadingList() {
  return (
    <div
      role="status"
      aria-label="Loading activity…"
      data-slot="activity-loading"
      className="flex flex-col gap-2 [&_[data-slot=skeleton]]:animate-none [&_[data-slot=skeleton]]:bg-border"
    >
      <Skeleton className="h-4 w-36" />
      <div className="divide-y divide-border rounded-lg border border-border bg-background">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="flex min-h-11 flex-col gap-2 px-4 py-3 md:flex-row md:items-center md:justify-between md:gap-4"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-4 w-3/4 max-w-md" />
              <Skeleton className="h-3 w-1/2 max-w-xs" />
            </div>
            <div className="flex shrink-0 items-center gap-3 md:justify-end">
              <Skeleton className="h-5 w-14 rounded-sm" />
              <Skeleton className="ml-auto h-3.5 w-10 md:ml-0" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Chronological activity list grouped by WIB calendar day (`ui.activity-log`,
 * TASK-131). Each row answers who did what, to which record, when (HH:mm, with
 * WIB named in the day heading), and from where — keeping mutation ID, version,
 * and field diffs inside the drawer only.
 */
export function ActivityList({
  items,
  selectedId,
  hasNextPage,
  isFetchingNextPage,
  isFetchNextPageError,
  onSelect,
  onLoadMore,
}: {
  items: readonly ActivityItem[];
  selectedId: string | null;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  onSelect: (item: ActivityItem, trigger: HTMLButtonElement) => void;
  onLoadMore: () => void;
}) {
  const groups = groupActivityByWibDay(items);

  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => {
        const headingId = `activity-day-${group.day}`;
        return (
          <section key={group.day} aria-labelledby={headingId} className="flex flex-col gap-2">
            <h2 id={headingId} className="text-sm font-semibold text-text-secondary">
              {group.heading} · WIB
            </h2>
            <ol className="divide-y divide-border rounded-lg border border-border bg-background">
              {group.items.map((item) => {
                const record = recordDisplay(item);
                const sentence = activitySentence(item);
                const isSelected = selectedId === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-activity-row={item.id}
                      data-activity-transport={item.transport}
                      aria-haspopup="dialog"
                      aria-expanded={isSelected}
                      onClick={(event) => onSelect(item, event.currentTarget)}
                      className="flex min-h-11 w-full flex-col gap-2 px-4 py-3 text-start transition-colors outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:flex-row md:items-center md:justify-between md:gap-4"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-sm leading-5 break-words text-foreground [overflow-wrap:anywhere]">
                          <span className="font-medium">{item.actor.name}</span>{" "}
                          <span className="text-text-secondary">{sentence.before}</span>
                          {sentence.name !== null ? (
                            <>
                              {" "}
                              <span className="font-medium text-foreground">{sentence.name}</span>
                            </>
                          ) : null}
                          {sentence.after ? (
                            <span className="text-text-secondary"> {sentence.after}</span>
                          ) : null}
                          {record.deleted ? (
                            <span className="text-text-secondary"> · {DELETED_RECORD_COPY}</span>
                          ) : null}
                        </span>
                        {record.context ? (
                          <span className="text-xs break-words text-text-secondary [overflow-wrap:anywhere]">
                            {record.context}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-3 md:justify-end">
                        <TransportBadge transport={item.transport} />
                        <span className="ml-auto flex items-center gap-2 md:ml-0">
                          <time
                            dateTime={item.occurredAt}
                            className="text-xs whitespace-nowrap text-text-secondary tabular-nums"
                          >
                            {formatActivityRowTime(item.occurredAt)}
                          </time>
                          <ChevronRight
                            aria-hidden="true"
                            className="size-4 shrink-0 text-text-muted"
                          />
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}

      {isFetchNextPageError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger-text">
          <span>More activity could not be loaded.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onLoadMore}
            disabled={isFetchingNextPage}
            className="h-11 md:h-9"
          >
            Retry
          </Button>
        </div>
      ) : hasNextPage ? (
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={onLoadMore}
            disabled={isFetchingNextPage}
            className="h-11 md:h-9"
          >
            {isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
