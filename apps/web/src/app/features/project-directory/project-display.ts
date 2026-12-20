import { PROJECT_LIFECYCLE_LABELS } from "@dotteam/shared";
import type { ProjectListItem, ProjectReportingMode } from "@dotteam/shared/contracts/projects";

// Display text of project fields in the Project Directory (UI-02). Dates are
// formatted only by the shared `ui.format` module (`lib/format.ts`).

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
