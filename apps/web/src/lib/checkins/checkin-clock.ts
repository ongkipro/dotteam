import {
  WIB_OFFSET_MINUTES,
  addCalendarDays,
  epochMsToInstant,
  toWibCalendarDate,
  wibStartOfDay,
  type CalendarDate,
} from "@dotteam/shared";
import { CHECKIN_PROMPT_OPENS_AT_WIB_MINUTES } from "@dotteam/shared/contracts/updates";

// The check-in clock (TASK-064, `domain.checkins`, `B02-L2-16`, `B02-L1-07`,
// DEC-013, DEC-022): the WIB date always comes from the server clock, never
// from the client. WIB is UTC+07:00 with no daylight saving, so an instant at
// or after 17:00 UTC falls on the next WIB date.

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_DAY = 24 * 60;

/** The WIB calendar date of the server clock `now` (epoch ms). */
export function checkinWibDate(now: number): CalendarDate {
  return toWibCalendarDate(epochMsToInstant(now));
}

/** UTC bounds `[start, end)` of one WIB calendar day, in the D1 text form (DEC-029). */
export function wibDayBounds(wibDate: CalendarDate): { start: string; end: string } {
  return { start: wibStartOfDay(wibDate), end: wibStartOfDay(addCalendarDays(wibDate, 1)) };
}

/**
 * Whether the in-app prompt shows at `now`: from 16:30 WIB to the end of the
 * WIB day, Monday to Friday, while the member has no check-in for that date.
 */
export function isCheckinPromptOpen(now: number, hasCheckin: boolean): boolean {
  if (hasCheckin) {
    return false;
  }
  const wibWallClock = new Date(now + WIB_OFFSET_MINUTES * MS_PER_MINUTE);
  const weekday = wibWallClock.getUTCDay();
  const minuteOfDay = (wibWallClock.getUTCHours() * 60 + wibWallClock.getUTCMinutes()) % MINUTES_PER_DAY;
  return weekday >= 1 && weekday <= 5 && minuteOfDay >= CHECKIN_PROMPT_OPENS_AT_WIB_MINUTES;
}
