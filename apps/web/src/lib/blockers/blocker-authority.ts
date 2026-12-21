import type { MemberRole } from "../../db/schema";
import type { ActorScope } from "../permissions/actor-scope";
import type { VisibleTask } from "../permissions/task-visibility";
import type { VisibleBlocker } from "./blocker-read";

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

/** The blocker's owner, its raiser, or a leader may edit, mitigate or resolve it. */
export function canChangeBlocker(scope: ActorScope, visibleBlocker: VisibleBlocker): boolean {
  return (
    isLeader(scope) ||
    visibleBlocker.ownerUserId === scope.userId ||
    visibleBlocker.raisedByUserId === scope.userId
  );
}
