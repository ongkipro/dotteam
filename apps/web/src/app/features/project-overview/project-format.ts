import type { ProjectReportingMode } from "@dotteam/shared/contracts/projects";
import { formatCalendarDate } from "../../lib/format";

// Display text of the UI-03 Project Overview (`ui.project-overview`). Dates
// use the shared `ui.format` formats (`lib/format.ts`): a `YYYY-MM-DD`
// project date is a calendar day and is never shifted by a timezone; a UTC
// instant is shown in Asia/Jakarta (WIB, DEC-013) with the zone named.

export const REPORTING_MODE_LABELS: Readonly<Record<ProjectReportingMode, string>> = {
  finite: "Finite",
  retainer: "Retainer",
};

/** An optional project date: `2027-01-11` → `Jan 11, 2027`; `null` → `Not set`. */
export function formatOptionalCalendarDate(date: string | null): string {
  return date === null ? "Not set" : formatCalendarDate(date);
}

/** A member name, or a neutral label when the stored name is empty. */
export function displayName(name: string): string {
  return name.trim() === "" ? "Unnamed member" : name;
}

export function formatCadence(days: number): string {
  return days === 1 ? "Every day" : `Every ${days} days`;
}
