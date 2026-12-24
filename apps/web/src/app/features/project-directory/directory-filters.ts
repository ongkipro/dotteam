import { PROJECT_HEALTH_LABELS } from "@dotteam/shared";
import {
  PROJECT_HEALTH_STATES,
  PROJECT_HEALTH_UNKNOWN_LABEL,
  PROJECT_LIFECYCLES,
  type ProjectDirectorySearch,
  type ProjectHealthState,
} from "@dotteam/shared/contracts/projects";
import type { TeamListItem } from "@dotteam/shared/contracts/teams";
import { lifecycleLabel } from "./project-display";

// Project Directory filters (UI-02). The URL search, validated by the shared
// `projectDirectorySearchSchema`, is the only filter state, so filters survive
// refresh and browser Back.

export type DirectoryFilters = ProjectDirectorySearch;
/** A filter change; `undefined` clears that filter. */
export type DirectoryFilterPatch = Partial<DirectoryFilters>;

/** Applies a change and drops cleared values, so the URL only carries set filters. */
export function applyFilterPatch(current: DirectoryFilters, patch: DirectoryFilterPatch): DirectoryFilters {
  const next: DirectoryFilters = { ...current, ...patch };
  const q = next.q?.trim();
  return {
    ...(q ? { q: next.q } : {}),
    ...(next.lifecycle ? { lifecycle: next.lifecycle } : {}),
    ...(next.teamId ? { teamId: next.teamId } : {}),
    ...(next.needsOwner !== undefined ? { needsOwner: next.needsOwner } : {}),
    ...(next.health ? { health: next.health } : {}),
    ...(next.archived ? { archived: next.archived } : {}),
  };
}

/** Whether a filter narrows the list; `archived=include` widens it, so it does not count. */
export function hasActiveFilters(filters: DirectoryFilters): boolean {
  return (
    Boolean(filters.q?.trim()) ||
    Boolean(filters.lifecycle) ||
    Boolean(filters.teamId) ||
    filters.needsOwner !== undefined ||
    Boolean(filters.health)
  );
}

export interface FilterOption<Value> {
  value: Value;
  label: string;
}

export const ANY_VALUE = "any";

export const LIFECYCLE_OPTIONS: readonly FilterOption<NonNullable<DirectoryFilters["lifecycle"]>>[] =
  PROJECT_LIFECYCLES.map((lifecycle) => ({ value: lifecycle, label: lifecycleLabel(lifecycle) }));

export function lifecycleFrom(value: string | undefined): DirectoryFilters["lifecycle"] {
  return LIFECYCLE_OPTIONS.find((option) => option.value === value)?.value;
}

/** Effective live health in words (`B03-L2-07`); a closed project never matches a health filter. */
export function healthStateLabel(health: ProjectHealthState): string {
  return health === "unknown" ? PROJECT_HEALTH_UNKNOWN_LABEL : PROJECT_HEALTH_LABELS[health];
}

export const HEALTH_OPTIONS: readonly FilterOption<ProjectHealthState>[] = PROJECT_HEALTH_STATES.map((health) => ({
  value: health,
  label: healthStateLabel(health),
}));

export function healthFrom(value: string | undefined): DirectoryFilters["health"] {
  return HEALTH_OPTIONS.find((option) => option.value === value)?.value;
}

export type OwnershipValue = "needs-owner" | "has-owner";

export const OWNERSHIP_OPTIONS: readonly FilterOption<OwnershipValue>[] = [
  { value: "needs-owner", label: "Needs owner" },
  { value: "has-owner", label: "Has owner" },
];

export function ownershipValue(needsOwner: boolean | undefined): OwnershipValue | undefined {
  if (needsOwner === undefined) return undefined;
  return needsOwner ? "needs-owner" : "has-owner";
}

export function needsOwnerFrom(value: string): boolean | undefined {
  if (value === "needs-owner") return true;
  if (value === "has-owner") return false;
  return undefined;
}

/** One applied filter, shown as a removable chip on narrow screens. */
export interface AppliedFilter {
  key: "lifecycle" | "health" | "teamId" | "needsOwner" | "archived";
  group: string;
  label: string;
}

/** Label of the selected team; a team id the list does not hold stays honest. */
export function teamFilterLabel(teamId: string, teams: readonly TeamListItem[] | undefined): string {
  if (teams === undefined) return "Loading…";
  return teams.find((team) => team.id === teamId)?.name ?? "Unknown team";
}

export function appliedFilters(
  filters: DirectoryFilters,
  teams: readonly TeamListItem[] | undefined,
): AppliedFilter[] {
  const applied: AppliedFilter[] = [];
  if (filters.lifecycle) {
    applied.push({ key: "lifecycle", group: "Lifecycle", label: lifecycleLabel(filters.lifecycle) });
  }
  if (filters.health) {
    applied.push({ key: "health", group: "Health", label: healthStateLabel(filters.health) });
  }
  if (filters.teamId) {
    applied.push({ key: "teamId", group: "Team", label: teamFilterLabel(filters.teamId, teams) });
  }
  const ownership = ownershipValue(filters.needsOwner);
  if (ownership) {
    applied.push({
      key: "needsOwner",
      group: "Ownership",
      label: OWNERSHIP_OPTIONS.find((option) => option.value === ownership)?.label ?? ownership,
    });
  }
  if (filters.archived) {
    applied.push({ key: "archived", group: "Archived", label: "Included" });
  }
  return applied;
}
