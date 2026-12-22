import { PROJECT_LIFECYCLE_LABELS, ROLE_LABELS, type OrgRole } from "@dotteam/shared";
import type { TeamWorkspace } from "@dotteam/shared/contracts/coordination";
import { ApiError } from "../../api/client";

// Display text of the Team Workspace screens (`ui.team-workspace`, TASK-088,
// UI-07, `B03-L2-01`). Counts are plain record counts (members, open
// projects, open assigned tasks); none of them is hours, capacity or a
// performance measure, so no text here ranks, scores or totals people.

/** `data-team-workspace-state` of the detail page `main`. */
export type TeamWorkspaceState = "loading" | "error" | "ready" | "not-found";

/** Whether a team read failed with the neutral `404` (hidden or absent team). */
export function isTeamNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

export function lifecycleLabel(lifecycle: TeamWorkspace["projects"][number]["lifecycle"]): string {
  return PROJECT_LIFECYCLE_LABELS[lifecycle];
}

/** `owner` stays lowercase in a sentence; as a list label it starts with a capital. */
export function memberRoleLabel(role: OrgRole): string {
  const label = ROLE_LABELS[role];
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** `1 member`, `3 members`. */
export function memberCountText(count: number): string {
  return `${count} ${count === 1 ? "member" : "members"}`;
}

/** `1 open project`, `0 open projects`. */
export function openProjectCountText(count: number): string {
  return `${count} open ${count === 1 ? "project" : "projects"}`;
}

/** The scope line under the Teams title: `owner` sees every team, others their own (`B03-L2-01`). */
export function teamScopeText(role: OrgRole): string {
  return role === "owner" ? "All teams in the workspace" : "Teams you belong to";
}
