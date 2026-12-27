import type { CalendarDate } from "@dotteam/shared";
import type { CalendarItem } from "@dotteam/shared/contracts/coordination";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CalendarItemFull } from "./calendar-item";
import { longDayLabel } from "./calendar-search";

// The chronological WIB agenda below 768 px (`ui.calendar`, TASK-088,
// `B03-L2-13`, the contract's escalation: a seven-column grid would clip at
// 390 px). Only days with entries are listed, in date order, each under its
// full WIB day name and total item count; busy days cap at `AGENDA_DAY_ITEMS`
// behind a "Show N more" toggle, and "Jump to Today" scrolls to and focuses
// today's heading when today is in the shown period.

export const AGENDA_DAY_ITEMS = 5;

export function CalendarAgenda({
  days,
  today,
}: {
  /** Days of the shown period with their entries, in date order. */
  days: readonly { date: CalendarDate; items: readonly CalendarItem[] }[];
  today: CalendarDate;
}) {
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<CalendarDate>>(() => new Set());
  const todayHeadingRef = useRef<HTMLHeadingElement>(null);
  const periodKey = `${days[0]?.date ?? ""}:${days.at(-1)?.date ?? ""}`;
  const hasToday = days.some((day) => day.date === today);

  useEffect(() => {
    setExpandedDays(new Set());
  }, [periodKey]);

  function toggleDay(date: CalendarDate) {
    setExpandedDays((current) => {
      const next = new Set(current);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  }

  function jumpToToday() {
    const heading = todayHeadingRef.current;
    if (!heading) return;
    heading.scrollIntoView({ block: "start" });
    heading.focus();
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {hasToday ? (
        <Button
          type="button"
          variant="outline"
          data-slot="calendar-jump-today"
          onClick={jumpToToday}
          className="h-11 self-start"
        >
          Jump to Today
        </Button>
      ) : null}
      <ol data-slot="calendar-agenda" className="flex min-w-0 flex-col gap-4">
        {days.map(({ date, items }) => {
          const isToday = date === today;
          const expanded = expandedDays.has(date);
          const shown = expanded ? items : items.slice(0, AGENDA_DAY_ITEMS);
          const more = items.length - shown.length;
          const listId = `calendar-agenda-day-${date}`;
          return (
            <li
              key={date}
              data-calendar-day={date}
              aria-current={isToday ? "date" : undefined}
              className="flex min-w-0 flex-col gap-1.5"
            >
              <h2
                ref={isToday ? todayHeadingRef : undefined}
                tabIndex={isToday ? -1 : undefined}
                className="flex scroll-mt-20 flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <time dateTime={date} className="tabular-nums">
                  {longDayLabel(date)}
                </time>
                {isToday ? <span className="text-xs font-medium text-brand">Today</span> : null}
                <span data-slot="calendar-day-total" className="text-xs font-normal text-text-secondary tabular-nums">
                  {items.length} {items.length === 1 ? "item" : "items"}
                </span>
              </h2>
              <ul id={listId} className="divide-y divide-border rounded-lg border border-border bg-background">
                {shown.map((item) => (
                  <li key={`${item.kind}-${item.id}`} className="min-w-0">
                    <CalendarItemFull item={item} className="rounded-none px-4 py-2.5" />
                  </li>
                ))}
              </ul>
              {items.length > AGENDA_DAY_ITEMS ? (
                <Button
                  type="button"
                  variant="outline"
                  data-slot="calendar-day-expand"
                  aria-expanded={expanded}
                  aria-controls={listId}
                  aria-label={
                    expanded ? `Show fewer on ${longDayLabel(date)}` : `Show ${more} more on ${longDayLabel(date)}`
                  }
                  onClick={() => toggleDay(date)}
                  className="h-11 self-start"
                >
                  {expanded ? "Show fewer" : `Show ${more} more`}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
