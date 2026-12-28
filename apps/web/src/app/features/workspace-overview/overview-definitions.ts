import { PROJECT_HEALTH_LABELS, PROJECT_LIFECYCLE_LABELS, type OrgRole } from "@dotteam/shared";
import type { MyWorkGroup, MyWorkResponse } from "@dotteam/shared/contracts/inbox";
import {
  PROJECT_HEALTH_UNKNOWN_LABEL,
  type ProjectDirectorySearch,
  type ProjectHealthState,
  type ProjectListItem,
  type ProjectSummaryResponse,
} from "@dotteam/shared/contracts/projects";

// Definitions and display text of the UI-01 Workspace Overview
// (`ui.workspace-overview`, TASK-045). Every count reads one field of the
// TASK-039 summary and drills down to UI-02 with the directory search that
// lists exactly the rows that field counts (same visibility predicate, same
// filter), so an Overview count and its directory list never disagree.
// Dates and times are formatted only by the shared `ui.format` module
// (`lib/format.ts`).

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
  id: "active" | "draft" | "on_hold" | "needs_owner" | ProjectHealthState;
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

/**
 * Portfolio health distribution (TASK-092, DEC-022, `B03-L2-07`): the
 * summary's `healthCounts` (effective live health of the visible open
 * projects; completed and canceled have none) in the order On track, At risk,
 * Off track, Unknown, each drilling down to UI-02 filtered by that health,
 * which lists exactly the counted rows (same predicate, same WIB instant).
 */
export const PORTFOLIO_HEALTH_COUNTS: readonly (OverviewCount & { id: ProjectHealthState })[] = [
  {
    id: "on_track",
    label: PROJECT_HEALTH_LABELS.on_track,
    search: { health: "on_track" },
    value: (summary) => summary.healthCounts.on_track,
  },
  {
    id: "at_risk",
    label: PROJECT_HEALTH_LABELS.at_risk,
    search: { health: "at_risk" },
    value: (summary) => summary.healthCounts.at_risk,
  },
  {
    id: "off_track",
    label: PROJECT_HEALTH_LABELS.off_track,
    search: { health: "off_track" },
    value: (summary) => summary.healthCounts.off_track,
  },
  {
    id: "unknown",
    label: PROJECT_HEALTH_UNKNOWN_LABEL,
    search: { health: "unknown" },
    value: (summary) => summary.healthCounts.unknown,
  },
];

/** What the health distribution counts, in words (shown under its heading). */
export const PORTFOLIO_HEALTH_BASIS = "Live health of open projects; completed and canceled projects have none";

/** UI-02 search of the Needs attention list (needs-owner projects). */
export const NEEDS_ATTENTION_SEARCH: ProjectDirectorySearch = { needsOwner: true };

/** UI-02 search of the recent project list (every visible project, newest update first). */
export const RECENT_PROJECTS_SEARCH: ProjectDirectorySearch = {};

/** The groups that ask for something today, with the words of their count. */
const URGENT_GROUPS = [
  { group: "review", text: "to review" },
  { group: "overdue", text: "overdue" },
  { group: "today", text: "due today" },
] as const satisfies readonly { group: MyWorkGroup; text: string }[];

/**
 * `1 to review · 2 overdue`: every task counts once, in its one My Work group,
 * however many alerts it caused. My Work cuts its list at the end, so the
 * counts are lower bounds only when nothing less urgent is left in it.
 */
export function urgentWorkText(work: Pick<MyWorkResponse, "groups" | "truncated">): string {
  const parts = URGENT_GROUPS.flatMap(({ group, text }) => {
    const count = work.groups.find((candidate) => candidate.group === group)?.items.length ?? 0;
    return count === 0 ? [] : [`${count} ${text}`];
  });
  if (parts.length === 0) return "Nothing to review, overdue or due today.";
  const isUrgent = (name: MyWorkGroup) => URGENT_GROUPS.some(({ group }) => group === name);
  const isCut = work.truncated && !work.groups.some(({ group, items }) => items.length > 0 && !isUrgent(group));
  return `${isCut ? "At least " : ""}${parts.join(" · ")}`;
}

/** Rows a summary list shows before "View all". */
export const OVERVIEW_LIST_LIMIT = 5;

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
