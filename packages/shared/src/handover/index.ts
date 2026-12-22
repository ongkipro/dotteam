import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { ROLE_LABELS, type Actor } from "../roles/index";
import { workingHoursBetween, type Instant } from "../time/index";

// Cross-team handover custody (docs/spec/02 Handover row, DEC-020, DEC-022,
// `B03-L2-08`). The sending team keeps custody through `draft`, `offered`
// and `changes_requested`; only `Acknowledge` moves it to the receiving team.
// A team leader is a `Director` or `CTO` who belongs to that team; the
// `owner` leads every team.

export type HandoverStatus = "draft" | "offered" | "changes_requested" | "acknowledged" | "closed" | "canceled";

export const HANDOVER_STATUS_LABELS: Readonly<Record<HandoverStatus, string>> = {
  draft: "Draft",
  offered: "Offered",
  changes_requested: "Changes requested",
  acknowledged: "Acknowledged",
  closed: "Closed",
  canceled: "Canceled",
};

export type HandoverAction = "offer" | "request_changes" | "acknowledge" | "close" | "cancel";

/** Statuses each action starts from. */
const ACTION_FROM: Readonly<Record<HandoverAction, readonly HandoverStatus[]>> = {
  offer: ["draft", "changes_requested"],
  request_changes: ["offered"],
  acknowledge: ["offered"],
  close: ["acknowledged"],
  cancel: ["draft", "offered", "changes_requested"],
};

const ACTION_TO: Readonly<Record<HandoverAction, HandoverStatus>> = {
  offer: "offered",
  request_changes: "changes_requested",
  acknowledge: "acknowledged",
  close: "closed",
  cancel: "canceled",
};

const ACTION_LABELS: Readonly<Record<HandoverAction, string>> = {
  offer: "offer",
  request_changes: "request changes on",
  acknowledge: "acknowledge",
  close: "close",
  cancel: "cancel",
};

/** Statuses in which the receiving team holds custody (the `handover_custody_check` CHECK). */
export const HANDOVER_RECEIVER_CUSTODY_STATUSES: readonly HandoverStatus[] = ["acknowledged", "closed"];

export interface HandoverActor extends Actor {
  /** Teams the actor belongs to. */
  readonly team_ids: readonly string[];
}

export interface HandoverSubject {
  readonly status: HandoverStatus;
  readonly sending_team_id: string;
  readonly receiving_team_id: string;
  readonly created_by_user_id: string;
}

export interface HandoverTransitionRequest {
  readonly handover: HandoverSubject;
  readonly action: HandoverAction;
  readonly actor: HandoverActor;
  /** Required for `request_changes`; kept when given for `cancel`. */
  readonly reason?: string;
}

export interface HandoverTransitionOutcome {
  readonly status: HandoverStatus;
  readonly custody_team_id: string;
  readonly action: HandoverAction;
  readonly reason: string | null;
}

/** The team holding custody in `status`: receiving after `Acknowledge`, sending otherwise. */
export function handoverCustodyTeamId(
  status: HandoverStatus,
  handover: Pick<HandoverSubject, "sending_team_id" | "receiving_team_id">,
): string {
  return HANDOVER_RECEIVER_CUSTODY_STATUSES.includes(status) ? handover.receiving_team_id : handover.sending_team_id;
}

/** `owner`, or a `Director`/`CTO` who belongs to `teamId`. */
export function isHandoverTeamLeader(actor: HandoverActor, teamId: string): boolean {
  if (actor.role === "owner") return true;
  return (actor.role === "director" || actor.role === "cto") && actor.team_ids.includes(teamId);
}

function mayAct(actor: HandoverActor, handover: HandoverSubject, action: HandoverAction): boolean {
  switch (action) {
    case "offer":
      return isHandoverTeamLeader(actor, handover.sending_team_id);
    case "request_changes":
    case "acknowledge":
    case "close":
      return isHandoverTeamLeader(actor, handover.receiving_team_id);
    case "cancel":
      return (
        isHandoverTeamLeader(actor, handover.sending_team_id) ||
        (handover.status === "draft" && handover.created_by_user_id === actor.id)
      );
  }
}

/**
 * Decides one handover transition: a status the action cannot start from is
 * `TRANSITION_REJECTED`, an actor without that team's authority `FORBIDDEN`,
 * and `request_changes` without a reason `VALIDATION_FAILED`.
 */
export function transitionHandover(request: HandoverTransitionRequest): DomainResult<HandoverTransitionOutcome> {
  const { handover, action, actor } = request;
  if (!ACTION_FROM[action].includes(handover.status)) {
    return transitionRejected(
      `Cannot ${ACTION_LABELS[action]} a handover that is ${HANDOVER_STATUS_LABELS[handover.status]}.`,
    );
  }
  if (!mayAct(actor, handover, action)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot ${ACTION_LABELS[action]} this handover.`);
  }
  if (action === "request_changes" && !isNonEmptyReason(request.reason)) {
    return validationFailed("Requesting changes on a handover requires a reason.");
  }
  const status = ACTION_TO[action];
  return ok({
    status,
    custody_team_id: handoverCustodyTeamId(status, handover),
    action,
    reason: isNonEmptyReason(request.reason) ? request.reason.trim() : null,
  });
}

/** Which actions `actor` may take on `handover` now (the API's `allowedActions`). */
export function allowedHandoverActions(
  actor: HandoverActor,
  handover: HandoverSubject,
): Readonly<Record<HandoverAction, boolean>> {
  const allowed = (action: HandoverAction) =>
    ACTION_FROM[action].includes(handover.status) && mayAct(actor, handover, action);
  return {
    offer: allowed("offer"),
    request_changes: allowed("request_changes"),
    acknowledge: allowed("acknowledge"),
    close: allowed("close"),
    cancel: allowed("cancel"),
  };
}

/** An unacknowledged offer escalates after more than this many working hours (`B03-L2-09`). */
export const HANDOVER_ESCALATION_WORKING_HOURS = 24;

/** `true` once more than 24 working hours (Mon–Fri 09:00–17:00 WIB) passed since the offer. */
export function isHandoverEscalationDue(offeredAt: Instant, now: Instant): boolean {
  return workingHoursBetween(offeredAt, now) > HANDOVER_ESCALATION_WORKING_HOURS;
}
