import type { ProjectLifecycle } from "@dotteam/shared";
import type { BlockerAllowedActions, BlockerStatus } from "@dotteam/shared/contracts/blockers";
import type { MemberRole } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import type { VisibleTask } from "../permissions/task-visibility";
import { projectAcceptsTaskWrites } from "../tasks/task-authority";

// Blocker authority (`B02-L2-10`, DEC-020). Pure checks over a scope loaded by
// `loadActorScope()` and a task or blocker already read through the TASK-050
// predicate on the same request, so every caller here already sees the
// project; the guarded write re-checks that visibility in SQL
// (`actor_sees_project`). A refusal is `403 FORBIDDEN`.

const BLOCKER_LEADER_ROLES: readonly MemberRole[] = ["owner", "director", "cto"];

function isLeader(scope: ActorScope): boolean {
  return BLOCKER_LEADER_ROLES.includes(scope.role);
}

/** The task's assignee, its designated reviewer, or a leader may raise a blocker on it. */
export function canRaiseBlocker(scope: ActorScope, visibleTask: VisibleTask): boolean {
  return (
    isLeader(scope) ||
    visibleTask.assigneeUserId === scope.userId ||
    visibleTask.reviewerUserId === scope.userId
  );
}

/** The people on a blocker that change authority depends on. */
export interface BlockerPeople {
  ownerUserId: string;
  raisedByUserId: string;
}

/** The blocker's owner, its raiser, or a leader may edit, mitigate or resolve it. */
export function canChangeBlocker(scope: ActorScope, blockerPeople: BlockerPeople): boolean {
  return (
    isLeader(scope) ||
    blockerPeople.ownerUserId === scope.userId ||
    blockerPeople.raisedByUserId === scope.userId
  );
}

/** The blocker fields its `allowedActions` depend on. */
export interface BlockerAuthoritySubject extends BlockerPeople {
  status: BlockerStatus;
  projectLifecycle: ProjectLifecycle;
}

/**
 * `allowedActions` of a blocker response, mirroring the command checks:
 * change authority (`canChangeBlocker`, else 403), a project that accepts
 * task writes (`project_accepts_task_writes`, else `PROJECT_CLOSED`) and an
 * unresolved blocker (`resolved` is final, `BLOCKER_RESOLVED`); mitigation
 * moves only `open` → `mitigating`.
 */
export function blockerAllowedActions(scope: ActorScope, subject: BlockerAuthoritySubject): BlockerAllowedActions {
  if (
    subject.status === "resolved" ||
    !projectAcceptsTaskWrites(subject.projectLifecycle) ||
    !canChangeBlocker(scope, subject)
  ) {
    return { edit: false, mitigate: false, resolve: false };
  }
  return { edit: true, mitigate: subject.status === "open", resolve: true };
}
