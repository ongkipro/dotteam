import { isCalendarDate, isInstant, ROLE_LABELS, WIB_TIME_ZONE, type OrgRole } from "@dotteam/shared";

// Display formats of the web client (`ui.format`, docs/spec/03 "Approved UI
// locale"): one `en` calendar-date format and one WIB instant format, both
// native `Intl` only. A `YYYY-MM-DD` calendar date (a deadline, a project
// start or target) is a day, never an instant: it is formatted as that same
// day whatever the viewer's timezone. A UTC instant is shown in Asia/Jakarta
// with the zone named (DEC-013).

/** UI locale (docs/spec/03 "Approved UI locale"). */
const UI_LOCALE = "en";

// The calendar day is placed at UTC midnight and formatted in UTC, so no
// timezone (the viewer's or WIB) can move it to a neighbouring day.
const calendarDateFormat = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: "medium", timeZone: "UTC" });

const wibInstantFormat = new Intl.DateTimeFormat(UI_LOCALE, {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

const wibInstantWithSecondsFormat = new Intl.DateTimeFormat(UI_LOCALE, {
  dateStyle: "medium",
  timeStyle: "medium",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

/** `2027-01-11` → `Jan 11, 2027`. Throws `RangeError` unless `date` is a real `YYYY-MM-DD` day. */
export function formatCalendarDate(date: string): string {
  if (!isCalendarDate(date)) {
    throw new RangeError(`Invalid calendar date: ${date}`);
  }
  return calendarDateFormat.format(new Date(`${date}T00:00:00Z`));
}

/** UTC instant `2027-01-11T02:30:00Z` → `Jan 11, 2027, 09:30 WIB`. Throws `RangeError` on anything but a UTC instant. */
export function formatWibInstant(instant: string): string {
  if (!isInstant(instant)) {
    throw new RangeError(`Invalid UTC instant: ${instant}`);
  }
  return `${wibInstantFormat.format(new Date(instant))} WIB`;
}

/** `formatWibInstant` with seconds, to tell apart records made in the same minute: `Jan 11, 2027, 09:30:05 WIB`. */
export function formatWibInstantWithSeconds(instant: string): string {
  if (!isInstant(instant)) {
    throw new RangeError(`Invalid UTC instant: ${instant}`);
  }
  return `${wibInstantWithSecondsFormat.format(new Date(instant))} WIB`;
}

/**
 * Standalone role label (table cell, select option, radio choice, badge):
 * capitalizes `ROLE_LABELS` so `owner` reads `Owner` alongside `Director`,
 * `CTO` and `Staff`. Keep `ROLE_LABELS` lowercase inside sentences.
 */
export function formatRoleLabel(role: OrgRole): string {
  const label = ROLE_LABELS[role];
  return label.charAt(0).toUpperCase() + label.slice(1);
}
