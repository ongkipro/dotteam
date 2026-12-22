import type { CalendarDate } from "@dotteam/shared";
import type { CalendarItem } from "@dotteam/shared/contracts/coordination";
import { CalendarItemFull } from "./calendar-item";
import { longDayLabel } from "./calendar-search";

// The chronological WIB agenda below 768 px (`ui.calendar`, TASK-088,
// `B03-L2-13`, the contract's escalation: a seven-column grid would clip at
// 390 px). Only days with entries are listed, in date order, each under its
// full WIB day name; today is marked in words.

export function CalendarAgenda({
  days,
  today,
}: {
  /** Days of the shown period with their entries, in date order. */
  days: readonly { date: CalendarDate; items: readonly CalendarItem[] }[];
  today: CalendarDate;
}) {
  return (
    <ol data-slot="calendar-agenda" className="flex min-w-0 flex-col gap-4">
      {days.map(({ date, items }) => (
        <li key={date} data-calendar-day={date} aria-current={date === today ? "date" : undefined} className="flex min-w-0 flex-col gap-1.5">
          <h2 className="flex items-baseline gap-2 text-sm font-semibold text-foreground">
            <time dateTime={date} className="tabular-nums">
              {longDayLabel(date)}
            </time>
            {date === today ? <span className="text-xs font-medium text-brand">Today</span> : null}
          </h2>
          <ul className="divide-y divide-border rounded-lg border border-border bg-background">
            {items.map((item) => (
              <li key={`${item.kind}-${item.id}`} className="min-w-0">
                <CalendarItemFull item={item} className="rounded-none px-4 py-2.5" />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
