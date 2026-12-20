import { PROJECT_LIFECYCLE_LABELS, WIB_TIME_ZONE } from "@dotteam/shared";
import type { ProjectListItem, ProjectReportingMode } from "@dotteam/shared/contracts/projects";

// Display text of project fields in the Project Directory (UI-02). Dates are
// day-month-year (`12 May 2027`); calendar dates keep their day, instants are
// shown in Asia/Jakarta (DEC-013).

const CALENDAR_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const WIB_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: WIB_TIME_ZONE,
});

const WIB_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

/** `2027-04-30` → `30 Apr 2027` (the calendar day itself, no timezone shift). */
export function formatCalendarDate(date: string): string {
  return CALENDAR_DATE_FORMAT.format(new Date(`${date}T00:00:00Z`));
}

/** UTC instant → its WIB calendar day, e.g. `12 May 2027`. */
export function formatInstantDate(instant: string): string {
  return WIB_DATE_FORMAT.format(new Date(instant));
}

/** UTC instant → `12 May 2027, 14:05 WIB`. */
export function formatInstantDateTime(instant: string): string {
  const date = new Date(instant);
  return `${WIB_DATE_FORMAT.format(date)}, ${WIB_TIME_FORMAT.format(date)} WIB`;
}

export function lifecycleLabel(lifecycle: ProjectListItem["lifecycle"]): string {
  return PROJECT_LIFECYCLE_LABELS[lifecycle];
}

export const REPORTING_MODE_LABELS: Readonly<Record<ProjectReportingMode, string>> = {
  finite: "Finite (milestones)",
  retainer: "Retainer (periodic targets)",
};

/** Participating team names, in the API's name order. */
export function teamNames(project: Pick<ProjectListItem, "teams">): string {
  return project.teams.map((team) => team.name).join(", ");
}

/** Text shown for an absent optional date. */
export const NOT_SET = "Not set";

/**
 * Bounds the skeleton pulse of a loading `DataState` to two 2 s cycles, so no
 * animation runs longer than 5 s without a pause control (WCAG 2.2.2).
 */
export const BOUNDED_LOADING_PULSE = "[&_[data-slot=skeleton]]:[animation-iteration-count:2]";
