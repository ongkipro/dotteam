import {
  WIB_OFFSET_MINUTES,
  WIB_TIME_ZONE,
  instantToEpochMs,
  isCalendarDate,
  toWibCalendarDate,
  type CalendarDate,
  type Instant,
} from "@dotteam/shared";

// Display formats of the `UI-09` document (DEC-013, docs/spec/05 "Progress,
// freshness and scope"): instants are shown in WIB with an explicit `WIB`
// suffix; date-only targets are calendar dates and are never shifted through
// an instant. Month names are fixed English abbreviations so the output does
// not depend on the runtime's ICU data.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MS_PER_MINUTE = 60_000;

/** Reporting time zone line of the footer. */
export const WIB_TIME_ZONE_LABEL = `${WIB_TIME_ZONE} (WIB)`;

/** `2027-01-31` → `31 Jan 2027`, read as written (no time-zone conversion). */
export function formatCalendarDate(date: CalendarDate): string {
  if (!isCalendarDate(date)) {
    throw new RangeError("formatCalendarDate needs a YYYY-MM-DD calendar date.");
  }
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** The WIB calendar date of an instant, e.g. `16 Dec 2026`. */
export function formatWibDate(instant: Instant): string {
  return formatCalendarDate(toWibCalendarDate(instant));
}

/** An instant in WIB, e.g. `2026-12-23T07:05:00Z` → `23 Dec 2026, 14:05 WIB`. */
export function formatWibDateTime(instant: Instant): string {
  const wib = new Date(instantToEpochMs(instant) + WIB_OFFSET_MINUTES * MS_PER_MINUTE);
  const hours = String(wib.getUTCHours()).padStart(2, "0");
  const minutes = String(wib.getUTCMinutes()).padStart(2, "0");
  return `${formatWibDate(instant)}, ${hours}:${minutes} WIB`;
}

/** `1 Dec 2026 – 31 Dec 2026`, with no-break spaces so that a narrow column only breaks after the dash. */
export function formatPeriod(start: CalendarDate, end: CalendarDate): string {
  const [from, to] = [start, end].map((date) => formatCalendarDate(date).replaceAll(" ", "\u00a0"));
  return `${from}\u00a0– ${to}`;
}

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** A KPI value with its unit, e.g. `1,250 visits`. */
export function formatMeasure(value: number, unit: string): string {
  const number = numberFormat.format(value);
  return unit.trim() === "" ? number : `${number} ${unit.trim()}`;
}
