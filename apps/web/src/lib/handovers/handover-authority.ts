import {
  allowedHandoverActions,
  isHandoverTeamLeader,
  type HandoverAction,
  type HandoverActor,
  type HandoverStatus,
  type ProjectLifecycle,
} from "@dotteam/shared";
import type { HandoverAllowedActions } from "@dotteam/shared/contracts/handovers";
import type { ActorScope } from "../permissions/actor-scope";
import { projectAcceptsTaskWrites } from "../tasks/task-authority";

// Handover authority (`B03-L2-08`, DEC-020, DEC-022). Pure checks over a scope
// loaded by `loadActorScope()` and a handover already read through the
// TASK-050 predicate on the same request, so every caller here already sees
// the project. A team leader is a `Director`/`CTO` who belongs to that team,
// or the `owner` (`isHandoverTeamLeader` in `packages/shared`). Status rules
// come from the shared `transitionHandover`/`allowedHandoverActions`; this
// module adds the edit rule and the open-project rule of new obligations.
// A refusal here is `403 FORBIDDEN`; the guarded write re-checks visibility
// (`actor_sees_handover`), status (`handover_in_statuses`), receiver
// authority (`handover_receiver_eligible`) and team participation
// (`handover_teams_participate`) in SQL.

/** Statuses in which the sending team may still edit an unoffered draft. */
export const HANDOVER_EDITABLE_STATUSES = ["draft", "changes_requested"] as const satisfies readonly HandoverStatus[];

/** The handover fields authority depends on. */
export interface HandoverAuthoritySubject {
  status: HandoverStatus;
  sendingTeamId: string;
  receivingTeamId: string;
  createdByUserId: string;
  projectLifecycle: ProjectLifecycle;
}

/** The shared rules' actor for a request scope. */
export function handoverActor(scope: ActorScope): HandoverActor {
  return { id: scope.userId, role: scope.role, capabilities: [], team_ids: scope.teamIds };
}

function sharedSubject(subject: HandoverAuthoritySubject) {
  return {
    status: subject.status,
    sending_team_id: subject.sendingTeamId,
    receiving_team_id: subject.receivingTeamId,
    created_by_user_id: subject.createdByUserId,
  };
}

/** The creator or a sending-team leader may edit a handover (in an editable status). */
export function canEditHandover(scope: ActorScope, subject: HandoverAuthoritySubject): boolean {
  return (
    subject.createdByUserId === scope.userId || isHandoverTeamLeader(handoverActor(scope), subject.sendingTeamId)
  );
}

/**
 * Whether the actor holds the authority for `action` whatever the status:
 * `offer` a sending leader; `request_changes`, `acknowledge` and `close` a
 * receiving leader; `cancel` a sending leader, or the creator while `draft`
 * (a creator who is no sending leader never cancels an offered handover).
 */
export function mayActOnHandover(scope: ActorScope, subject: HandoverAuthoritySubject, action: HandoverAction): boolean {
  const actor = handoverActor(scope);
  switch (action) {
    case "offer":
      return isHandoverTeamLeader(actor, subject.sendingTeamId);
    case "request_changes":
    case "acknowledge":
    case "close":
      return isHandoverTeamLeader(actor, subject.receivingTeamId);
    case "cancel":
      return (
        isHandoverTeamLeader(actor, subject.sendingTeamId) ||
        (subject.status === "draft" && subject.createdByUserId === scope.userId)
      );
  }
}

/**
 * The part of `mayActOnHandover` checked before the request body: a `cancel`
 * by the creator passes here while the handover is `draft` or `canceled`
 * and is decided at the version read (a retry of a committed draft cancel
 * then replays instead of failing on the status it moved to); in any other
 * status only a sending leader cancels.
 */
export function holdsHandoverActionRole(
  scope: ActorScope,
  subject: HandoverAuthoritySubject,
  action: HandoverAction,
): boolean {
  return action === "cancel" &&
    subject.createdByUserId === scope.userId &&
    (subject.status === "draft" || subject.status === "canceled")
    ? true
    : mayActOnHandover(scope, subject, action);
}

/**
 * `allowedActions` of a handover response, mirroring the command checks: the
 * shared status and team authority rules, `edit` for the creator or a
 * sending leader in `draft` or `changes_requested`, and `edit`/`offer` only
 * on a project that accepts writes (a closed project takes no new
 * obligation; receiver actions, close and cancel still settle open ones).
 */
export function handoverAllowedActions(scope: ActorScope, subject: HandoverAuthoritySubject): HandoverAllowedActions {
  const allowed = allowedHandoverActions(handoverActor(scope), sharedSubject(subject));
  const projectOpen = projectAcceptsTaskWrites(subject.projectLifecycle);
  return {
    edit:
      projectOpen &&
      (HANDOVER_EDITABLE_STATUSES as readonly string[]).includes(subject.status) &&
      canEditHandover(scope, subject),
    offer: projectOpen && allowed.offer,
    requestChanges: allowed.request_changes,
    acknowledge: allowed.acknowledge,
    close: allowed.close,
    cancel: allowed.cancel,
  };
}
