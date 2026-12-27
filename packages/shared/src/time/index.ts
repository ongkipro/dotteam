// WIB (`Asia/Jakarta`, UTC+07:00, no daylight saving) time rules (DEC-013, DEC-032).
// Instants are UTC ISO-8601 strings in the D1 text format `YYYY-MM-DDTHH:MM:SSZ`
// (DEC-029); date-only deadlines are `YYYY-MM-DD` calendar dates in WIB.
// Instant -> WIB date uses native `Intl.DateTimeFormat`; WIB date -> instant uses
// fixed +07:00 arithmetic. No date library.

export const WIB_TIME_ZONE = "Asia/Jakarta";
export const WIB_OFFSET_MINUTES = 7 * 60;

/** UTC instant, e.g. `2026-12-19T09:30:00Z`. */
export type Instant = string;
/** Calendar date interpreted in WIB, e.g. `2026-12-19`. */
export type CalendarDate = string;

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const wibDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: WIB_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Rejects impossible dates/times that `Date.parse` would roll over (e.g. `2026-02-30`, `24:00:00`). */
export function isInstant(value: string): boolean {
  if (!INSTANT_PATTERN.test(value) || !isCalendarDate(value.slice(0, 10))) return false;
  const epochMs = Date.parse(value);
  return !Number.isNaN(epochMs) && new Date(epochMs).toISOString().slice(0, 19) === value.slice(0, 19);
}

export function isCalendarDate(value: string): boolean {
  const match = CALENDAR_DATE_PATTERN.exec(value);
  if (!match) return false;
  const [, y, m, d] = match;
  const utc = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return utc.toISOString().slice(0, 10) === value;
}

/** Milliseconds since epoch for a validated instant; throws on malformed input. */
export function instantToEpochMs(instant: Instant): number {
  if (!isInstant(instant)) {
    throw new RangeError(`Invalid UTC instant: ${instant}`);
  }
  return Date.parse(instant);
}

/** Formats epoch milliseconds as `YYYY-MM-DDTHH:MM:SSZ` (sub-second precision dropped). */
export function epochMsToInstant(epochMs: number): Instant {
  return `${new Date(epochMs).toISOString().slice(0, 19)}Z`;
}

export function addHours(instant: Instant, hours: number): Instant {
  return epochMsToInstant(instantToEpochMs(instant) + hours * MS_PER_HOUR);
}

export function addDays(instant: Instant, days: number): Instant {
  return epochMsToInstant(instantToEpochMs(instant) + days * MS_PER_DAY);
}

/** Elapsed whole-or-fractional hours from `from` to `to` (negative when `to` is earlier). */
export function hoursBetween(from: Instant, to: Instant): number {
  return (instantToEpochMs(to) - instantToEpochMs(from)) / MS_PER_HOUR;
}

/** The WIB calendar date on which an instant falls. */
export function toWibCalendarDate(instant: Instant): CalendarDate {
  const parts = wibDateFormatter.formatToParts(new Date(instantToEpochMs(instant)));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function calendarDateToUtcMidnightMs(date: CalendarDate): number {
  const match = CALENDAR_DATE_PATTERN.exec(date);
  if (!match || !isCalendarDate(date)) {
    throw new RangeError(`Invalid calendar date: ${date}`);
  }
  const [, y, m, d] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

/** The UTC instant at which a WIB calendar day starts (00:00 WIB = 17:00Z the previous day). */
export function wibStartOfDay(date: CalendarDate): Instant {
  return epochMsToInstant(calendarDateToUtcMidnightMs(date) - WIB_OFFSET_MINUTES * MS_PER_MINUTE);
}

/**
 * The UTC instant at which a WIB calendar day ends: the exclusive end of a
 * range that includes `date`. Unlike the start of the next date it also exists
 * for 9999-12-31, whose next day is not a `CalendarDate`.
 */
export function wibEndOfDay(date: CalendarDate): Instant {
  return epochMsToInstant(calendarDateToUtcMidnightMs(date) + MS_PER_DAY - WIB_OFFSET_MINUTES * MS_PER_MINUTE);
}

/** Calendar days from `from` to `to` (both WIB dates); negative when `to` is earlier. */
export function calendarDaysBetween(from: CalendarDate, to: CalendarDate): number {
  return Math.round((calendarDateToUtcMidnightMs(to) - calendarDateToUtcMidnightMs(from)) / MS_PER_DAY);
}

export function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
  return new Date(calendarDateToUtcMidnightMs(date) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

// Working hours (`B03-L2-09`): Monday–Friday 09:00–17:00 WIB, 8 hours a day,
// weekends skipped. The handover escalation clock counts only these hours.
// lazy: public holidays are not excluded yet; add a WIB holiday calendar here
// when the owner supplies one.
export const WORKING_DAY_START_HOUR_WIB = 9;
export const WORKING_DAY_END_HOUR_WIB = 17;
const WORKING_DAY_MS = (WORKING_DAY_END_HOUR_WIB - WORKING_DAY_START_HOUR_WIB) * MS_PER_HOUR;
/** 1970-01-01 (WIB day 0) was a Thursday; day `d + 3` is a multiple of 7 exactly on Mondays. */
const MONDAY_ALIGNMENT_DAYS = 3;

function floorMod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

/** Monday–Friday days among the Monday-aligned days `[0, alignedDay)`. */
function workingDaysBeforeAligned(alignedDay: number): number {
  return Math.floor(alignedDay / 7) * 5 + Math.min(floorMod(alignedDay, 7), 5);
}

/** Working milliseconds from a fixed origin to `epochMs`, a non-decreasing step function. */
function workingMsSinceOrigin(epochMs: number): number {
  const wibMs = epochMs + WIB_OFFSET_MINUTES * MS_PER_MINUTE;
  const day = Math.floor(wibMs / MS_PER_DAY);
  const alignedDay = day + MONDAY_ALIGNMENT_DAYS;
  const isWorkingDay = floorMod(alignedDay, 7) < 5;
  const timeOfDayMs = wibMs - day * MS_PER_DAY;
  const workedTodayMs = isWorkingDay
    ? Math.min(Math.max(timeOfDayMs - WORKING_DAY_START_HOUR_WIB * MS_PER_HOUR, 0), WORKING_DAY_MS)
    : 0;
  return workingDaysBeforeAligned(alignedDay) * WORKING_DAY_MS + workedTodayMs;
}

/**
 * Working hours (Mon–Fri 09:00–17:00 WIB) elapsed from `from` to `to`,
 * fractional; negative when `to` is earlier. Fri 16:00 → Mon 09:30 WIB is
 * 1.5 hours.
 */
export function workingHoursBetween(from: Instant, to: Instant): number {
  return (workingMsSinceOrigin(instantToEpochMs(to)) - workingMsSinceOrigin(instantToEpochMs(from))) / MS_PER_HOUR;
}
