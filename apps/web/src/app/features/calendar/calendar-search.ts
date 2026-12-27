import { addCalendarDays, isCalendarDate, type CalendarDate } from "@dotteam/shared";
import { isoWeekdayOf, type CalendarItem } from "@dotteam/shared/contracts/coordination";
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

const MS_PER_DAY = 86_400_000;
export const MIN_CALENDAR_DATE: CalendarDate = "0100-01-01";
export const MAX_CALENDAR_DATE: CalendarDate = "9999-12-31";
const MIN_CALENDAR_DATE_MS = Date.UTC(100, 0, 1);
const MAX_CALENDAR_DATE_MS = Date.UTC(9999, 11, 31);

function utcMidnightMs(date: CalendarDate): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
}

function clampCalendarDays(date: CalendarDate, days: number): CalendarDate {
  const targetMs = utcMidnightMs(date) + days * MS_PER_DAY;
  if (targetMs <= MIN_CALENDAR_DATE_MS) return MIN_CALENDAR_DATE;
  if (targetMs >= MAX_CALENDAR_DATE_MS) return MAX_CALENDAR_DATE;
  return addCalendarDays(date, days);
}

/** The first day of the month holding `date`. */
export function monthStartOf(date: CalendarDate): CalendarDate {
  return `${date.slice(0, 7)}-01`;
}

/** The first day of the month `months` after (or before, when negative) the month of `date`, clamped to valid dates. */
export function addCalendarMonths(date: CalendarDate, months: number): CalendarDate {
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1 + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  if (targetYear < 100) return MIN_CALENDAR_DATE;
  if (targetYear > 9999) return "9999-12-01";
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-01`;
}

/** The last day of the month holding `date`, computed without stepping into the next year. */
export function monthEndOf(date: CalendarDate): CalendarDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${date.slice(0, 7)}-${String(lastDay).padStart(2, "0")}`;
}

/**
 * The days a view shows: a month is the Monday-to-Sunday weeks covering it
 * (at most 42 days), a week is Monday to Sunday. Ranges that would leave
 * valid calendar dates stop at `MIN_CALENDAR_DATE` / `MAX_CALENDAR_DATE`
 * while ending on the real Sunday when possible.
 */
export function calendarRangeOf(view: CalendarView, anchor: CalendarDate): CalendarRange {
  if (view === "week") {
    const weekday = isoWeekdayOf(anchor);
    return {
      from: clampCalendarDays(anchor, 1 - weekday),
      to: clampCalendarDays(anchor, 7 - weekday),
    };
  }
  const start = monthStartOf(anchor);
  const end = monthEndOf(anchor);
  return {
    from: clampCalendarDays(start, 1 - isoWeekdayOf(start)),
    to: clampCalendarDays(end, 7 - isoWeekdayOf(end)),
  };
}

/**
 * Grid slots covering `range` on Monday-to-Sunday rows: `null` marks missing
 * days outside `MIN_CALENDAR_DATE`..`MAX_CALENDAR_DATE` so every shown day
 * stands under its real weekday.
 */
export function calendarGridCells(range: CalendarRange): (CalendarDate | null)[] {
  const leading = isoWeekdayOf(range.from) - 1;
  const trailing = 7 - isoWeekdayOf(range.to);
  return [
    ...Array.from({ length: leading }, () => null),
    ...daysOf(range),
    ...Array.from({ length: trailing }, () => null),
  ];
}

/** The period a view lists as its own: the month itself, or the whole week. */
export function calendarPeriodOf(view: CalendarView, anchor: CalendarDate): CalendarRange {
  return view === "week" ? calendarRangeOf("week", anchor) : { from: monthStartOf(anchor), to: monthEndOf(anchor) };
}

/** Whether shifting one period earlier (`-1`) or later (`1`) stays inside valid calendar dates. */
export function canShiftAnchor(view: CalendarView, anchor: CalendarDate, direction: -1 | 1): boolean {
  const period = calendarPeriodOf(view, anchor);
  return direction === -1 ? period.from > MIN_CALENDAR_DATE : period.to < MAX_CALENDAR_DATE;
}

/** The anchor one period earlier (`-1`) or later (`1`), clamped to valid calendar dates. */
export function shiftAnchor(view: CalendarView, anchor: CalendarDate, direction: -1 | 1): CalendarDate {
  return view === "week"
    ? clampCalendarDays(anchor, 1 - isoWeekdayOf(anchor) + 7 * direction)
    : addCalendarMonths(anchor, direction);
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

/** Every day from `from` to `to`, inclusive, stopping before leaving valid calendar dates. */
export function daysOf(range: CalendarRange): CalendarDate[] {
  const days: CalendarDate[] = [];
  let day = range.from;
  while (day <= range.to) {
    days.push(day);
    if (day >= range.to || day >= MAX_CALENDAR_DATE) break;
    day = addCalendarDays(day, 1);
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
