import {
  authorizeSnapshotPublication,
  forbidden,
  ok,
  validationFailed,
  type DomainResult,
  type ProjectLifecycle,
} from "@dotteam/shared";
import type { ClientJourneyAllowedActions } from "@dotteam/shared/contracts/projects";
import type { MemberRole } from "../../db/schema";
import type { ActorScope } from "./actor-scope";

// TASK-050 project authority helpers (DEC-020, docs/spec/09 "Batch 01 workflow
// and screen rules"), plus the TASK-096 Client Project Journey rights. Pure
// checks over a scope loaded by `loadActorScope()` on the same request. Authority refusals are `FORBIDDEN` (403); an ineligible
// accountable owner is an input error, `VALIDATION_FAILED` (422).

const PROJECT_CREATOR_ROLES: readonly MemberRole[] = ["owner", "director", "cto"];
const TEAM_SCOPED_LEADER_ROLES: readonly MemberRole[] = ["director", "cto"];

/** Project creation is `owner`, `director` or `cto`; `staff` is execution-only. */
export function authorizeProjectCreation(scope: ActorScope): DomainResult<ActorScope> {
  if (!PROJECT_CREATOR_ROLES.includes(scope.role)) {
    return forbidden("Only a Director, CTO or owner can create a project.");
  }
  return ok(scope);
}

/**
 * Teams the actor may attach to a project: `owner` any team, Director/CTO only
 * teams they belong to, `staff` none. Team existence and list size are input
 * validation and stay with the caller.
 */
export function authorizeTeamAttachment(
  scope: ActorScope,
  teamIds: readonly string[],
): DomainResult<readonly string[]> {
  if (scope.role === "owner") {
    return ok(teamIds);
  }
  if (!TEAM_SCOPED_LEADER_ROLES.includes(scope.role)) {
    return forbidden("Only a Director, CTO or owner can attach teams to a project.");
  }
  const ownTeams = new Set(scope.teamIds);
  if (!teamIds.every((teamId) => ownTeams.has(teamId))) {
    return forbidden("A Director or CTO can only attach teams they belong to.");
  }
  return ok(teamIds);
}

/**
 * Only `owner` may set or clear `requiresOwnerApproval`; anyone else may only
 * keep `current` (on create, the column default `false`).
 */
export function authorizeRequiresOwnerApproval(
  scope: ActorScope,
  requested: boolean,
  current: boolean,
): DomainResult<boolean> {
  if (requested !== current && scope.role !== "owner") {
    return forbidden("Only the owner can change whether a project requires owner approval.");
  }
  return ok(requested);
}

/**
 * An eligible accountable owner is the `owner`, or an active Director/CTO who
 * belongs to at least one participating team. `candidate` is the result of
 * `loadActorScope()` for the proposed owner, so a missing or non-active member
 * (`null`) is never eligible.
 */
export function checkAccountableOwnerEligibility(
  candidate: ActorScope | null,
  participatingTeamIds: readonly string[],
): DomainResult<ActorScope> {
  if (candidate === null) {
    return validationFailed("The accountable owner must be an active member.");
  }
  if (candidate.role === "owner") {
    return ok(candidate);
  }
  if (!TEAM_SCOPED_LEADER_ROLES.includes(candidate.role)) {
    return validationFailed("The accountable owner must be the owner, a Director or a CTO.");
  }
  const candidateTeams = new Set(candidate.teamIds);
  if (!participatingTeamIds.some((teamId) => candidateTeams.has(teamId))) {
    return validationFailed(
      "The accountable owner must belong to a team participating in the project.",
    );
  }
  return ok(candidate);
}

/** Roles with Client Project Journey authority on a project they see (`B04-L2-01`); the guard's `client_journey_leader` renders this list. */
export const CLIENT_JOURNEY_LEADER_ROLES = ["owner", "director", "cto"] as const satisfies readonly MemberRole[];
/** Lifecycles a project archive accepts (`B04-L2-09`); the guard's `project_closed` renders this list. */
export const ARCHIVABLE_PROJECT_LIFECYCLES = ["completed", "canceled"] as const satisfies readonly ProjectLifecycle[];

/** The project state `clientJourneyRights()` reads; the caller already sees the project. */
export interface ClientJourneyProjectState {
  readonly lifecycle: ProjectLifecycle;
  readonly requiresOwnerApproval: boolean;
  readonly archivedAt: string | null;
}

/**
 * Client Project Journey authority (`B04-L2-01`, DEC-020, DEC-024), the one
 * source of `allowedActions.clientJourney`: a leader (`owner`, Director, CTO)
 * who sees the project reads the client state, edits the draft and manages
 * links; publishing is leader-only and `owner`-only on a
 * `requiresOwnerApproval` project (`authorizeSnapshotPublication`); an
 * archived project refuses draft edits and publishing, while link
 * revocation (`manageLinks`) stays open because removing exposure never
 * waits; archive needs a `completed` or `canceled` project that is not
 * archived. `Staff` gets every flag `false`. The guarded writes re-check each
 * rule in SQL; a hidden project never reaches this check (`404` first).
 */
export function clientJourneyRights(
  scope: ActorScope,
  project: ClientJourneyProjectState,
): ClientJourneyAllowedActions {
  const leader = (CLIENT_JOURNEY_LEADER_ROLES as readonly MemberRole[]).includes(scope.role);
  const archived = project.archivedAt !== null;
  return {
    view: leader,
    editDraft: leader && !archived,
    publish:
      leader &&
      !archived &&
      authorizeSnapshotPublication(
        { id: scope.userId, role: scope.role, capabilities: [] },
        project.requiresOwnerApproval,
      ).ok,
    manageLinks: leader,
    archive: leader && !archived && (ARCHIVABLE_PROJECT_LIFECYCLES as readonly ProjectLifecycle[]).includes(project.lifecycle),
    unarchive: leader && archived,
  };
}
