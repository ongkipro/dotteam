import type { CalendarDate } from "@dotteam/shared";
import type { CalendarItem } from "@dotteam/shared/contracts/coordination";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { CalendarItemCompact, CalendarItemWeekCompact } from "./calendar-item";
import {
  calendarGridCells,
  dayOfMonth,
  isInRange,
  longDayLabel,
  WEEKDAYS,
  type CalendarRange,
  type CalendarView,
} from "./calendar-search";

// The WIB calendar grid from 768 px (`ui.calendar`, TASK-088, `B03-L2-13`):
// Monday-first columns. Month: one cell per day of the covering weeks, days
// outside the month in muted text, at most `MONTH_CELL_ITEMS` entries per
// cell and a "N more" control that opens that day's week, so no entry is
// hidden without a count. Week: one column per day with compact entries
// (title + status word), capped at `WEEK_DAY_ITEMS` with a "Show N more" toggle.
// Today (WIB, from the API) is marked in words and with `aria-current`.

export const MONTH_CELL_ITEMS = 3;
export const WEEK_DAY_ITEMS = 8;

function TodayMark() {
  return <span className="text-xs font-medium text-brand">Today</span>;
}

function DayLabel({ date, today, muted }: { date: CalendarDate; today: boolean; muted: boolean }) {
  return (
    <span className="flex items-baseline justify-between gap-1">
      <time
        dateTime={date}
        className={cn(
          "text-sm tabular-nums",
          today ? "font-semibold text-foreground" : muted ? "text-text-muted" : "text-text-secondary",
        )}
      >
        <span aria-hidden="true">{dayOfMonth(date)}</span>
        <span className="sr-only">{longDayLabel(date)}</span>
      </time>
      {today ? <TodayMark /> : null}
    </span>
  );
}

function WeekdayHeader() {
  return (
    <div aria-hidden="true" className="grid grid-cols-7 border-b border-border bg-surface">
      {WEEKDAYS.map((weekday) => (
        <span key={weekday.short} className="px-2 py-1.5 text-xs font-medium text-text-secondary">
          {weekday.short}
        </span>
      ))}
    </div>
  );
}

export function CalendarGrid({
  view,
  range,
  period,
  today,
  byDate,
  onOpenWeek,
}: {
  view: CalendarView;
  /** Every day the grid shows. */
  range: CalendarRange;
  /** The month or week itself; other days are muted. */
  period: CalendarRange;
  today: CalendarDate;
  byDate: ReadonlyMap<CalendarDate, readonly CalendarItem[]>;
  /** Opens the week holding `date` (the month cell's "N more"). */
  onOpenWeek: (date: CalendarDate) => void;
}) {
  const cells = calendarGridCells(range);
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<CalendarDate>>(() => new Set());

  useEffect(() => {
    setExpandedDays(new Set());
  }, [range.from, view]);

  function toggleDay(date: CalendarDate) {
    setExpandedDays((current) => {
      const next = new Set(current);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  }

  return (
    <div data-slot="calendar-grid" data-calendar-view={view} className="min-w-0 overflow-hidden rounded-lg border border-border">
      <WeekdayHeader />
      <ol className="grid grid-cols-7">
        {cells.map((date, index) => {
          const lastColumn = index % 7 === 6;
          const lastRow = index >= cells.length - 7;
          if (date === null) {
            return (
              <li
                key={`empty-${index}`}
                aria-hidden="true"
                data-calendar-empty=""
                className={cn(
                  "min-w-0 bg-surface",
                  view === "week" ? "min-h-64" : "min-h-28",
                  !lastColumn && "border-e border-border",
                  view === "month" && !lastRow && "border-b border-border",
                )}
              />
            );
          }
          const items = byDate.get(date) ?? [];
          const isToday = date === today;
          const muted = !isInRange(date, period);
          if (view === "week") {
            const expanded = expandedDays.has(date);
            const shownWeek = expanded ? items : items.slice(0, WEEK_DAY_ITEMS);
            const moreWeek = items.length - shownWeek.length;
            const listId = `calendar-week-day-${date}`;
            return (
              <li
                key={date}
                data-calendar-day={date}
                aria-current={isToday ? "date" : undefined}
                className={cn(
                  "flex min-h-64 min-w-0 flex-col gap-1.5 p-1.5",
                  !lastColumn && "border-e border-border",
                )}
              >
                <span className="px-1.5 pt-0.5">
                  <DayLabel date={date} today={isToday} muted={false} />
                </span>
                {items.length > WEEK_DAY_ITEMS ? (
                  <span data-slot="calendar-day-total" className="px-1.5 text-xs text-text-secondary tabular-nums">
                    {items.length} {items.length === 1 ? "item" : "items"}
                  </span>
                ) : null}
                {items.length === 0 ? (
                  <span className="px-1.5 text-xs text-text-muted">Nothing due</span>
                ) : (
                  <>
                    <ul id={listId} className="flex min-w-0 flex-col gap-1">
                      {shownWeek.map((item) => (
                        <li key={`${item.kind}-${item.id}`} className="min-w-0">
                          <CalendarItemWeekCompact item={item} className="border border-border" />
                        </li>
                      ))}
                    </ul>
                    {items.length > WEEK_DAY_ITEMS ? (
                      <button
                        type="button"
                        data-slot="calendar-day-expand"
                        aria-expanded={expanded}
                        aria-controls={listId}
                        aria-label={
                          expanded
                            ? `Show fewer on ${longDayLabel(date)}`
                            : `Show ${moreWeek} more on ${longDayLabel(date)}`
                        }
                        onClick={() => toggleDay(date)}
                        className="min-h-8 self-start rounded-sm px-1.5 text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {expanded ? "Show fewer" : `Show ${moreWeek} more`}
                      </button>
                    ) : null}
                  </>
                )}
              </li>
            );
          }
          const shown = items.slice(0, MONTH_CELL_ITEMS);
          const more = items.length - shown.length;
          return (
            <li
              key={date}
              data-calendar-day={date}
              aria-current={isToday ? "date" : undefined}
              className={cn(
                "flex min-h-28 min-w-0 flex-col gap-1 p-1.5",
                muted && "bg-surface",
                !lastColumn && "border-e border-border",
                !lastRow && "border-b border-border",
              )}
            >
              <span className="px-1">
                <DayLabel date={date} today={isToday} muted={muted} />
              </span>
              {shown.length === 0 ? null : (
                <ul className="flex min-w-0 flex-col gap-0.5">
                  {shown.map((item) => (
                    <li key={`${item.kind}-${item.id}`} className="min-w-0">
                      <CalendarItemCompact item={item} />
                    </li>
                  ))}
                </ul>
              )}
              {more > 0 ? (
                <button
                  type="button"
                  data-slot="calendar-day-more"
                  onClick={() => onOpenWeek(date)}
                  aria-label={`${more} more on ${longDayLabel(date)}: open the week`}
                  className="min-h-6 self-start rounded-sm px-1 text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {more} more
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
