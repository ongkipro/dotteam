import { addCalendarDays, isCalendarDate, type CalendarDate } from "@dotteam/shared";
import { isoWeekdayOf, weekStartOf, type CalendarItem } from "@dotteam/shared/contracts/coordination";
import { PROJECT_ID_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import { z } from "zod";
import { formatCalendarDate } from "../../lib/format";

// URL search and WIB date arithmetic of `/app/calendar` (`ui.calendar`,
// TASK-088, `B03-L2-13`, DEC-013). Every date here is a `YYYY-MM-DD`
// Asia/Jakarta calendar day handled as a string or at UTC midnight, never in
// the viewer's timezone, so a browser in any zone shows each item on exactly
// the date the API returned. Weeks run Monday to Sunday, as in the weekly
// summary. An invalid or unknown URL value falls back to "not set", so a
// hand-edited URL still renders.

export const CALENDAR_VIEWS = ["month", "week"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

const identifierSchema = z.string().min(1).max(PROJECT_ID_MAX_LENGTH);

export const calendarSearchSchema = z.object({
  view: z.enum(CALENDAR_VIEWS).optional().catch(undefined),
  /** Any day inside the shown month or week; today (WIB) when absent. */
  date: z
    .string()
    .refine((value) => isCalendarDate(value))
    .optional()
    .catch(undefined),
  teamId: identifierSchema.optional().catch(undefined),
  projectId: identifierSchema.optional().catch(undefined),
});
export type CalendarSearch = z.infer<typeof calendarSearchSchema>;

/** Applies a change and drops cleared values, so the URL only carries set keys. */
export function applyCalendarSearch(current: CalendarSearch, patch: Partial<CalendarSearch>): CalendarSearch {
  const next: CalendarSearch = { ...current, ...patch };
  return {
    ...(next.view === "week" ? { view: "week" } : {}),
    ...(next.date ? { date: next.date } : {}),
    ...(next.teamId ? { teamId: next.teamId } : {}),
    ...(next.projectId ? { projectId: next.projectId } : {}),
  };
}

export function hasCalendarFilters(search: CalendarSearch): boolean {
  return Boolean(search.teamId) || Boolean(search.projectId);
}

/** Inclusive WIB date range of a read. */
export interface CalendarRange {
  from: CalendarDate;
  to: CalendarDate;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** ISO weekday 1 (Monday) … 7 (Sunday) → short and long names. */
export const WEEKDAYS = [
  { short: "Mon", long: "Monday" },
  { short: "Tue", long: "Tuesday" },
  { short: "Wed", long: "Wednesday" },
  { short: "Thu", long: "Thursday" },
  { short: "Fri", long: "Friday" },
  { short: "Sat", long: "Saturday" },
  { short: "Sun", long: "Sunday" },
] as const;

/** The first day of the month holding `date`. */
export function monthStartOf(date: CalendarDate): CalendarDate {
  return `${date.slice(0, 7)}-01`;
}

/** The first day of the month `months` after (or before, when negative) the month of `date`. */
export function addCalendarMonths(date: CalendarDate, months: number): CalendarDate {
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1 + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-01`;
}

/** The last day of the month holding `date`. */
export function monthEndOf(date: CalendarDate): CalendarDate {
  return addCalendarDays(addCalendarMonths(date, 1), -1);
}

/**
 * The days a view shows: a month is the Monday-to-Sunday weeks covering it
 * (at most 42 days), a week is Monday to Sunday. Both stay far inside the
 * API's 93-day window.
 */
export function calendarRangeOf(view: CalendarView, anchor: CalendarDate): CalendarRange {
  if (view === "week") {
    const from = weekStartOf(anchor);
    return { from, to: addCalendarDays(from, 6) };
  }
  return { from: weekStartOf(monthStartOf(anchor)), to: addCalendarDays(weekStartOf(monthEndOf(anchor)), 6) };
}

/** The period a view lists as its own: the month itself, or the whole week. */
export function calendarPeriodOf(view: CalendarView, anchor: CalendarDate): CalendarRange {
  return view === "week" ? calendarRangeOf("week", anchor) : { from: monthStartOf(anchor), to: monthEndOf(anchor) };
}

/** The anchor one period earlier (`-1`) or later (`1`). */
export function shiftAnchor(view: CalendarView, anchor: CalendarDate, direction: -1 | 1): CalendarDate {
  return view === "week" ? addCalendarDays(weekStartOf(anchor), 7 * direction) : addCalendarMonths(anchor, direction);
}

/** `January 2027` or `Jan 11, 2027 – Jan 17, 2027`. */
export function periodTitle(view: CalendarView, anchor: CalendarDate): string {
  if (view === "month") {
    return `${MONTH_NAMES[Number(anchor.slice(5, 7)) - 1] ?? ""} ${anchor.slice(0, 4)}`;
  }
  const { from, to } = calendarRangeOf("week", anchor);
  return `${formatCalendarDate(from)} – ${formatCalendarDate(to)}`;
}

/** `Monday, Jan 11, 2027`. */
export function longDayLabel(date: CalendarDate): string {
  return `${WEEKDAYS[isoWeekdayOf(date) - 1]?.long ?? ""}, ${formatCalendarDate(date)}`;
}

/** Day of the month without a leading zero: `2027-01-05` → `5`. */
export function dayOfMonth(date: CalendarDate): string {
  return String(Number(date.slice(8, 10)));
}

/** Every day from `from` to `to`, inclusive. */
export function daysOf(range: CalendarRange): CalendarDate[] {
  const days: CalendarDate[] = [];
  for (let day = range.from; day <= range.to; day = addCalendarDays(day, 1)) {
    days.push(day);
  }
  return days;
}

export function isInRange(date: CalendarDate, range: CalendarRange): boolean {
  return date >= range.from && date <= range.to;
}

/** Items by date, in the API's order (date, kind, id) within each day. */
export function itemsByDate(items: readonly CalendarItem[]): Map<CalendarDate, CalendarItem[]> {
  const byDate = new Map<CalendarDate, CalendarItem[]>();
  for (const item of items) {
    const day = byDate.get(item.date);
    if (day) day.push(item);
    else byDate.set(item.date, [item]);
  }
  return byDate;
}
