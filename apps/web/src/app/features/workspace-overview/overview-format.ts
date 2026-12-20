import { PROJECT_LIFECYCLE_LABELS, WIB_TIME_ZONE, type OrgRole } from "@dotteam/shared";
import type {
  ProjectDirectorySearch,
  ProjectListItem,
  ProjectSummaryResponse,
} from "@dotteam/shared/contracts/projects";

// Definitions and display text of the UI-01 Workspace Overview
// (`ui.workspace-overview`, TASK-045). Every count reads one field of the
// TASK-039 summary and drills down to UI-02 with the directory search that
// lists exactly the rows that field counts (same visibility predicate, same
// filter), so an Overview count and its directory list never disagree.

export type ProjectSummary = ProjectSummaryResponse["summary"];

/** Leaders hold operational authority within their scope (DEC-020); everyone else gets the Staff layout. */
const LEADER_ROLES: readonly OrgRole[] = ["owner", "director", "cto"];

export function isLeaderRole(role: OrgRole): boolean {
  return LEADER_ROLES.includes(role);
}

/** The visibility rule of the counts and lists, in words (TASK-050 `projectVisibility`). */
export function overviewScopeLabel(role: OrgRole): string {
  return role === "owner" ? "All workspace projects" : "Projects you own or your teams take part in";
}

export interface OverviewCount {
  id: "active" | "draft" | "on_hold" | "needs_owner";
  label: string;
  /** UI-02 search that lists the counted rows. */
  search: ProjectDirectorySearch;
  value: (summary: ProjectSummary) => number;
}

/** The four Batch 01 counts, in reading order (UI-01 Invariant: Active, Draft, On hold, Needs owner). */
export const OVERVIEW_COUNTS: readonly OverviewCount[] = [
  {
    id: "active",
    label: PROJECT_LIFECYCLE_LABELS.active,
    search: { lifecycle: "active" },
    value: (summary) => summary.lifecycleCounts.active,
  },
  {
    id: "draft",
    label: PROJECT_LIFECYCLE_LABELS.draft,
    search: { lifecycle: "draft" },
    value: (summary) => summary.lifecycleCounts.draft,
  },
  {
    id: "on_hold",
    label: PROJECT_LIFECYCLE_LABELS.on_hold,
    search: { lifecycle: "on_hold" },
    value: (summary) => summary.lifecycleCounts.on_hold,
  },
  {
    id: "needs_owner",
    label: "Needs owner",
    search: { needsOwner: true },
    value: (summary) => summary.needsOwner,
  },
];

/** UI-02 search of the Needs attention list (needs-owner projects). */
export const NEEDS_ATTENTION_SEARCH: ProjectDirectorySearch = { needsOwner: true };

/** UI-02 search of the recent project list (every visible project, newest update first). */
export const RECENT_PROJECTS_SEARCH: ProjectDirectorySearch = {};

/** Rows a summary list shows before "View all". */
export const OVERVIEW_LIST_LIMIT = 5;

const WIB_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: WIB_TIME_ZONE,
});

const WIB_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: WIB_TIME_ZONE,
});

/** UTC instant → `14:05 WIB` (DEC-013). */
export function formatWibTime(instant: string): string {
  return `${WIB_TIME_FORMAT.format(new Date(instant))} WIB`;
}

/** UTC instant → its WIB calendar day, e.g. `12 May 2027`. */
export function formatWibDate(instant: string): string {
  return WIB_DATE_FORMAT.format(new Date(instant));
}

export function lifecycleLabel(lifecycle: ProjectListItem["lifecycle"]): string {
  return PROJECT_LIFECYCLE_LABELS[lifecycle];
}

/** Participating team names, in the API's name order. */
export function teamNames(project: Pick<ProjectListItem, "teams">): string {
  return project.teams.map((team) => team.name).join(", ");
}

/** `1 project` / `3 projects`. */
export function projectCountText(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

/**
 * Bounds the skeleton pulse of a loading `DataState` to two 2 s cycles, so no
 * animation runs longer than 5 s without a pause control (WCAG 2.2.2).
 */
export const BOUNDED_LOADING_PULSE = "[&_[data-slot=skeleton]]:[animation-iteration-count:2]";
