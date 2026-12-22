import type { ProjectLifecycle } from "@dotteam/shared";
import type { ProjectLifecycleAction, ProjectReportingMode } from "@dotteam/shared/contracts/projects";
import { and, eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { TASK_WRITABLE_PROJECT_LIFECYCLES } from "../../db/guarded-root-conditions";
import { project, projectTeam } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// The project as the TASK-081 project-plan commands and reads see it, and the
// project-plan authority (`B03-L2-02`–`07`, DEC-020): a project-plan leader is
// the `owner`, or a Director/CTO who belongs to a participating team. That is
// the guard's `eligible_project_owner_of_row` rule, which every project-root
// plan write also sends with the actor's id, so a demotion or team removal
// between the read and the write is refused in SQL too. `Staff` never leads.

export interface PlanProject {
  id: string;
  lifecycle: ProjectLifecycle;
  reportingMode: ProjectReportingMode;
  version: number;
  needsOwner: boolean;
  requiresOwnerApproval: boolean;
  ownerUserId: string;
  brief: string;
  updateCadenceDays: number;
  createdAt: string;
  /** Participating teams, sorted ascending. */
  teamIds: string[];
}

/** One visible project with its participating teams, or `null` for a hidden and an absent id alike. */
export async function loadPlanProject(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
): Promise<PlanProject | null> {
  const [rows, teamRows] = await db.batch([
    db
      .select({
        id: project.id,
        lifecycle: project.lifecycle,
        reportingMode: project.reportingMode,
        version: project.version,
        needsOwner: project.needsOwner,
        requiresOwnerApproval: project.requiresOwnerApproval,
        ownerUserId: project.ownerUserId,
        brief: project.brief,
        updateCadenceDays: project.updateCadenceDays,
        createdAt: project.createdAt,
      })
      .from(project)
      .where(and(eq(project.id, projectId), projectVisibility(scope)))
      .limit(1),
    db.select({ teamId: projectTeam.teamId }).from(projectTeam).where(eq(projectTeam.projectId, projectId)),
  ]);
  const [row] = rows;
  if (row === undefined) {
    return null;
  }
  return { ...row, teamIds: teamRows.map((teamRow) => teamRow.teamId).sort() };
}

/** `owner`, or a Director/CTO in a participating team (the SQL `eligible_project_owner_of_row` rule). */
export function isProjectPlanLeader(scope: ActorScope, teamIds: readonly string[]): boolean {
  if (scope.role === "owner") {
    return true;
  }
  if (scope.role !== "director" && scope.role !== "cto") {
    return false;
  }
  return teamIds.some((teamId) => scope.teamIds.includes(teamId));
}

/** Plan writes (baselines, milestones, KPIs, overrides, teams) need a `draft`, `active` or `on_hold` project. */
export function projectAcceptsPlanWrites(lifecycle: ProjectLifecycle): boolean {
  return (TASK_WRITABLE_PROJECT_LIFECYCLES as readonly string[]).includes(lifecycle);
}

/** The lifecycle action that leads from `from`, and its target (docs/spec/02 §Execution and state). */
export const LIFECYCLE_ACTION_TARGETS: Readonly<
  Record<ProjectLifecycleAction, Partial<Record<ProjectLifecycle, ProjectLifecycle>>>
> = {
  start: { draft: "active" },
  pause: { active: "on_hold" },
  resume: { on_hold: "active" },
  complete: { active: "completed" },
  cancel: { draft: "canceled", active: "canceled", on_hold: "canceled" },
};

/** Lifecycle actions that apply to `lifecycle`; their gates are decided when sent. */
export function lifecycleActionsFrom(lifecycle: ProjectLifecycle): ProjectLifecycleAction[] {
  return (Object.keys(LIFECYCLE_ACTION_TARGETS) as ProjectLifecycleAction[]).filter(
    (action) => LIFECYCLE_ACTION_TARGETS[action][lifecycle] !== undefined,
  );
}

/** A baseline revision (`v2+`) on a `requiresOwnerApproval` project is `owner`-only (`B03-L2-04`). */
export function canApproveBaselineRevision(scope: ActorScope, requiresOwnerApproval: boolean): boolean {
  return !requiresOwnerApproval || scope.role === "owner";
}
