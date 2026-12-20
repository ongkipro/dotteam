import type { ProjectReportingMode } from "@dotteam/shared/contracts/projects";
import { WIB_TIME_ZONE } from "@dotteam/shared";

// Display text of the UI-03 Project Overview (`ui.project-overview`). Dates
// keep their meaning: a `YYYY-MM-DD` project date is a calendar day and is
// never shifted by a timezone; a UTC instant is shown in Asia/Jakarta (WIB,
// DEC-013) with the zone named.

/** UI locale (docs/spec/03 "Approved UI locale"). */
const UI_LOCALE = "en";

export const REPORTING_MODE_LABELS: Readonly<Record<ProjectReportingMode, string>> = {
  finite: "Finite",
  retainer: "Retainer",
};

/**
 * Why health and progress are `Unknown` in Batch 01 (docs/spec/09 Batch 01
 * rules): no milestone or period KPI records exist yet, so neither value has a
 * verified basis. Never shown as 0 % or as a color.
 */
export const UNKNOWN_BASIS: Readonly<Record<ProjectReportingMode, string>> = {
  finite: "No verified milestones yet",
  retainer: "No period KPIs recorded yet",
};

export const UNKNOWN_VALUE = "Unknown";

const calendarDateFormat = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: "medium", timeZone: "UTC" });

const instantFormat = new Intl.DateTimeFormat(UI_LOCALE, {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

/** `2027-01-11` → `Jan 11, 2027`; `null` → `Not set`. */
export function formatCalendarDate(date: string | null): string {
  if (date === null) {
    return "Not set";
  }
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return calendarDateFormat.format(new Date(Date.UTC(year, month - 1, day)));
}

/** `2027-01-11T02:30:00Z` → `Jan 11, 2027, 09:30 WIB`. */
export function formatWibInstant(instant: string): string {
  return `${instantFormat.format(new Date(instant))} WIB`;
}

/** A member name, or a neutral label when the stored name is empty. */
export function displayName(name: string): string {
  return name.trim() === "" ? "Unnamed member" : name;
}

export function formatCadence(days: number): string {
  return days === 1 ? "Every day" : `Every ${days} days`;
}
