import type { ProjectLifecycle } from "@dotteam/shared";
import { CLIENT_JOURNEY_REJECTION_REASONS } from "@dotteam/shared/contracts/client-journey";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { and, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { project } from "../../db/schema";
import type { GuardedMutationResult } from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { clientJourneyRights } from "../permissions/project-authority";
import { projectVisibility } from "../permissions/project-visibility";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  guardFieldErrors,
  isPathId,
  planGuardFailure,
  rejected,
  type PlanCommandBase,
  type PlanFailure,
  type PlanOutcome,
} from "../projects/plan-command";
import { findProject } from "../projects/project-read";

// Access and outcome mapping shared by the TASK-101 sharing commands (share
// links, archive, unarchive, cadence; `B04-L2-01`). Every command and the link
// list answer in this order: an inactive actor (403), a hidden or absent
// project (404), a member who is no leader (403), then the request itself. The
// guarded write re-checks visibility and authority in SQL and alone decides
// every race.

export interface SharingCommand extends PlanCommandBase {
  projectId: string;
}

export interface SharingProject {
  id: string;
  version: number;
  lifecycle: ProjectLifecycle;
  requiresOwnerApproval: boolean;
  archivedAt: string | null;
  publicationCadenceDays: number;
}

export type SharingAccess =
  | { ok: true; db: DotteamDb; scope: ActorScope; project: SharingProject }
  | { ok: false; outcome: PlanFailure };

/** The actor's scope and the project, for a leader who sees it. */
export async function authorizeSharing(d1: D1Database, actorId: string, projectId: string): Promise<SharingAccess> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, actorId);
  if (scope === null) {
    return { ok: false, outcome: FORBIDDEN };
  }
  if (!isPathId(projectId)) {
    return { ok: false, outcome: NOT_FOUND };
  }
  const [row] = await db
    .select({
      id: project.id,
      version: project.version,
      lifecycle: project.lifecycle,
      requiresOwnerApproval: project.requiresOwnerApproval,
      archivedAt: project.archivedAt,
      publicationCadenceDays: project.publicationCadenceDays,
    })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  if (row === undefined) {
    return { ok: false, outcome: NOT_FOUND };
  }
  if (!clientJourneyRights(scope, row).manageLinks) {
    return { ok: false, outcome: FORBIDDEN };
  }
  return { ok: true, db, scope, project: row };
}

/** Maps a failed guarded sharing write; `actor_sees_project` is always 404. */
export function sharingGuardFailure(
  result: Extract<GuardedMutationResult, { ok: false }>,
  columnFields: Readonly<Record<string, string>> = {},
): PlanFailure {
  return planGuardFailure(
    result,
    {
      client_journey_leader: FORBIDDEN,
      project_owner_approval_satisfied: FORBIDDEN,
      project_not_archived: rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectArchived),
      project_archived: rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectNotArchived),
      project_closed: rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectNotClosed),
      share_link_count_below: rejected(CLIENT_JOURNEY_REJECTION_REASONS.shareLinkLimit),
      // A link or a publication changed between the read and the write (`B04-L1-10`).
      project_active_share_links_listed: VERSION_CONFLICT,
      publication_is_current: VERSION_CONFLICT,
    },
    (errors) => guardFieldErrors(errors, columnFields),
  );
}

export type ProjectSharingOutcome = PlanOutcome<{ project: ProjectDetail }>;

/** The outcome of a guarded write whose root (or first step) is the project: the project now. */
export async function settleProjectWrite(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  result: GuardedMutationResult,
  columnFields?: Readonly<Record<string, string>>,
): Promise<ProjectSharingOutcome> {
  if (!result.ok) {
    return sharingGuardFailure(result, columnFields);
  }
  const current = await findProject(db, scope, projectId);
  if (current === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    project: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}
