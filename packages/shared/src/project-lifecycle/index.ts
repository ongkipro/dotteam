import {
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { requireLeader, type Actor } from "../roles/index";
import { calendarDaysBetween, isCalendarDate, type CalendarDate } from "../time/index";

// Project lifecycle (docs/spec/02 §Execution and state): independent of
// archive retention, health and weighted progress.

export type ProjectLifecycle = "draft" | "active" | "on_hold" | "completed" | "canceled";

export const PROJECT_LIFECYCLE_LABELS: Readonly<Record<ProjectLifecycle, string>> = {
  draft: "Draft",
  active: "Active",
  on_hold: "On hold",
  completed: "Completed",
  canceled: "Canceled",
};

export type ProjectLifecycleTransitionKind = "start" | "pause" | "resume" | "complete" | "cancel";

const TRANSITIONS: Readonly<Record<ProjectLifecycle, Partial<Record<ProjectLifecycle, ProjectLifecycleTransitionKind>>>> = {
  draft: { active: "start", canceled: "cancel" },
  active: { on_hold: "pause", completed: "complete", canceled: "cancel" },
  on_hold: { active: "resume", canceled: "cancel" },
  completed: {},
  canceled: {},
};

export interface ProjectLifecycleTransitionRequest {
  readonly from: ProjectLifecycle;
  readonly to: ProjectLifecycle;
  readonly actor: Actor;
  /** Start requires an accountable owner. */
  readonly owner_id?: string | null;
  /** Start requires a confirmed brief. */
  readonly brief_confirmed?: boolean;
  /** Completion requires the agreed deliverables to be accepted. */
  readonly deliverables_accepted?: boolean;
  /** Pause and cancel require a reason. */
  readonly reason?: string;
  /** Pause requires a next review date on or after `today` (WIB). */
  readonly next_review_date?: CalendarDate;
  readonly today?: CalendarDate;
}

export interface ProjectLifecycleTransitionOutcome {
  readonly lifecycle: ProjectLifecycle;
  readonly transition: ProjectLifecycleTransitionKind;
  readonly reason: string | null;
  readonly next_review_date: CalendarDate | null;
}

export function transitionProjectLifecycle(
  request: ProjectLifecycleTransitionRequest,
): DomainResult<ProjectLifecycleTransitionOutcome> {
  const kind = TRANSITIONS[request.from][request.to];
  if (kind === undefined) {
    return transitionRejected(
      `Cannot move a project from ${PROJECT_LIFECYCLE_LABELS[request.from]} to ${PROJECT_LIFECYCLE_LABELS[request.to]}.`,
    );
  }
  const leader = requireLeader(request.actor, "change the project lifecycle");
  if (!leader.ok) return leader;

  const outcome = (reason: string | null = null, nextReview: CalendarDate | null = null) =>
    ok<ProjectLifecycleTransitionOutcome>({ lifecycle: request.to, transition: kind, reason, next_review_date: nextReview });

  switch (kind) {
    case "start":
      if (!request.owner_id || request.brief_confirmed !== true) {
        return validationFailed("Starting a project requires an accountable owner and a confirmed brief.");
      }
      return outcome();
    case "pause": {
      if (!isNonEmptyReason(request.reason)) {
        return validationFailed("Putting a project on hold requires a reason.");
      }
      const next = request.next_review_date;
      if (next === undefined || !isCalendarDate(next)) {
        return validationFailed("Putting a project on hold requires a next review date.");
      }
      if (request.today !== undefined && calendarDaysBetween(request.today, next) < 0) {
        return validationFailed("The next review date cannot be in the past.");
      }
      return outcome(request.reason.trim(), next);
    }
    case "resume":
      return outcome();
    case "complete":
      if (request.deliverables_accepted !== true) {
        return validationFailed("Completing a project requires the agreed deliverables to be accepted.");
      }
      return outcome();
    case "cancel":
      if (!isNonEmptyReason(request.reason)) {
        return validationFailed("Canceling a project requires a reason.");
      }
      return outcome(request.reason.trim());
  }
}
