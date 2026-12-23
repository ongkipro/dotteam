import { isoWeekdayOf, weekStartOf, type WeeklySummary } from "@dotteam/shared/contracts/coordination";
import { addCalendarDays, type CalendarDate } from "@dotteam/shared";
import { formatCalendarDate } from "../../lib/format";

// Display rules of the Weekly summary tab and the leader-only Missing
// check-ins section (`ui.project-updates`, TASK-093, `B03-L2-11`). Weeks run
// Monday–Sunday and check-in days Monday–Friday, both in WIB (DEC-013); the
// server decides the default week and day and every count.

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** `2026-12-21` → `Mon, Dec 21, 2026`. */
export function formatWeekdayDate(date: CalendarDate): string {
  return `${WEEKDAY_NAMES[isoWeekdayOf(date) - 1]}, ${formatCalendarDate(date)}`;
}

/** `Dec 21, 2026 – Dec 27, 2026`. */
export function formatWeekRange(weekStart: CalendarDate): string {
  return `${formatCalendarDate(weekStart)} – ${formatCalendarDate(addCalendarDays(weekStart, 6))}`;
}

/**
 * The week shown when `selected` is `null` (the current WIB week) or a Monday;
 * the next week is offered only before the current one.
 */
export function weekNavigation(selected: CalendarDate | null, today: CalendarDate) {
  const current = weekStartOf(today);
  const shown = selected ?? current;
  const next = addCalendarDays(shown, 7);
  return {
    shown,
    previous: addCalendarDays(shown, -7),
    /** `null` selects the current week again; `undefined` means no later week. */
    next: shown >= current ? undefined : next >= current ? null : next,
  };
}

/** The workday before `date` (Friday before a Monday). */
export function previousWorkday(date: CalendarDate): CalendarDate {
  let day = addCalendarDays(date, -1);
  while (isoWeekdayOf(day) > 5) day = addCalendarDays(day, -1);
  return day;
}

/** The workday after `date`, or `undefined` when it would be after `today`. */
export function nextWorkday(date: CalendarDate, today: CalendarDate): CalendarDate | undefined {
  let day = addCalendarDays(date, 1);
  while (isoWeekdayOf(day) > 5) day = addCalendarDays(day, 1);
  return day > today ? undefined : day;
}

/** One count of the summary band: its group, label and value path. */
export interface SummaryCount {
  key: string;
  label: string;
  value: number;
}

export interface SummaryGroup {
  key: "tasks" | "updates" | "blockers" | "handovers" | "milestones";
  label: string;
  counts: SummaryCount[];
}

/** The five record groups of the summary band, in reading order (`B03-L2-11`). */
export function summaryGroups(summary: WeeklySummary): SummaryGroup[] {
  return [
    {
      key: "tasks",
      label: "Tasks",
      counts: [
        { key: "tasks.completed", label: "Completed", value: summary.tasks.completed },
        { key: "tasks.created", label: "Created", value: summary.tasks.created },
        { key: "tasks.dueInWeek", label: "Due this week", value: summary.tasks.dueInWeek },
      ],
    },
    {
      key: "updates",
      label: "Updates",
      counts: [{ key: "updates.posted", label: "Posted", value: summary.updates.posted }],
    },
    {
      key: "blockers",
      label: "Blockers",
      counts: [
        { key: "blockers.raised", label: "Raised", value: summary.blockers.raised },
        { key: "blockers.resolved", label: "Resolved", value: summary.blockers.resolved },
      ],
    },
    {
      key: "handovers",
      label: "Handovers",
      counts: [
        { key: "handovers.offered", label: "Offered", value: summary.handovers.offered },
        { key: "handovers.acknowledged", label: "Acknowledged", value: summary.handovers.acknowledged },
        { key: "handovers.escalated", label: "Escalated", value: summary.handovers.escalated },
      ],
    },
    {
      key: "milestones",
      label: "Milestones",
      counts: [
        { key: "milestones.verified", label: "Verified", value: summary.milestones.verified },
        { key: "milestones.dueInWeek", label: "Due this week", value: summary.milestones.dueInWeek },
      ],
    },
  ];
}
