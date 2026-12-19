import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { isLeader, ROLE_LABELS, type Actor } from "../roles/index";
import type { CalendarDate } from "../time/index";
import { calendarDaysBetween } from "../time/index";

// Task execution status (docs/spec/02 §Execution and state, DEC-022).
// `Blocked` is an orthogonal flag derived from open blocker records, never a status.

export type TaskStatus = "backlog" | "ready" | "in_progress" | "in_review" | "done" | "canceled";

export const TASK_STATUS_LABELS: Readonly<Record<TaskStatus, string>> = {
  backlog: "Backlog",
  ready: "Ready",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["done", "canceled"];

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

export interface Blocker {
  readonly id: string;
  /** A required blocker prevents `Done` and drives health thresholds. */
  readonly required: boolean;
  /** A critical blocker is always treated as required. */
  readonly critical: boolean;
  readonly opened_at: string;
  readonly resolved_at: string | null;
}

export function isBlockerOpen(blocker: Blocker): boolean {
  return blocker.resolved_at === null;
}

export function isRequiredBlocker(blocker: Blocker): boolean {
  return blocker.required || blocker.critical;
}

/** Blocked flag: any open blocker on a non-terminal task. Status is unchanged. */
export function isTaskBlocked(status: TaskStatus, blockers: readonly Blocker[]): boolean {
  return !isTerminalTaskStatus(status) && blockers.some(isBlockerOpen);
}

// Ready evidence for `In progress → In review` (DEC-022): a validated R2
// `FileRevision`, an external PR/deliverable URL, or a completed required checklist.
export type TaskEvidence =
  | { readonly kind: "file_revision"; readonly file_revision_id: string; readonly validation_state: "pending" | "validated" | "failed" }
  | { readonly kind: "external_url"; readonly url: string }
  | { readonly kind: "checklist"; readonly checklist_id: string; readonly required: boolean; readonly completed: boolean };

// Absolute http(s) URL with a host and no whitespace. Kept as a pattern because
// `packages/shared` compiles against the ES library only (no DOM/Node `URL`).
const HTTP_URL_PATTERN = /^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i;

function isHttpUrl(value: string): boolean {
  return HTTP_URL_PATTERN.test(value);
}

export function isReadyEvidence(evidence: TaskEvidence): boolean {
  switch (evidence.kind) {
    case "file_revision":
      return evidence.validation_state === "validated";
    case "external_url":
      return isHttpUrl(evidence.url);
    case "checklist":
      return evidence.required && evidence.completed;
  }
}

export interface TaskTransitionSubject {
  readonly status: TaskStatus;
  readonly assignee_id: string | null;
  /** Designated task reviewer, if any (DEC-022). */
  readonly reviewer_id: string | null;
}

export interface TaskTransitionRequest {
  readonly task: TaskTransitionSubject;
  readonly to: TaskStatus;
  readonly actor: Actor;
  readonly reason?: string;
  readonly evidence?: readonly TaskEvidence[];
  readonly blockers?: readonly Blocker[];
  /** Applicable acceptance criteria satisfied (required for `Done`). */
  readonly criteria_satisfied?: boolean;
}

export type TaskTransitionKind =
  | "triage"
  | "start"
  | "submit_for_review"
  | "request_changes"
  | "accept"
  | "reopen"
  | "cancel";

export interface TaskTransitionOutcome {
  readonly status: TaskStatus;
  /** Always the same accountable assignee; transitions never reassign. */
  readonly assignee_id: string | null;
  readonly transition: TaskTransitionKind;
  readonly reason: string | null;
}

const TRANSITIONS: Readonly<Record<TaskStatus, Partial<Record<TaskStatus, TaskTransitionKind>>>> = {
  backlog: { ready: "triage", canceled: "cancel" },
  ready: { in_progress: "start", canceled: "cancel" },
  in_progress: { in_review: "submit_for_review", canceled: "cancel" },
  in_review: { in_progress: "request_changes", done: "accept", canceled: "cancel" },
  done: { in_progress: "reopen" },
  canceled: {},
};

export function allowedTaskTransitions(from: TaskStatus): readonly TaskStatus[] {
  return Object.keys(TRANSITIONS[from]) as TaskStatus[];
}

function isAssignee(actor: Actor, task: TaskTransitionSubject): boolean {
  return task.assignee_id !== null && task.assignee_id === actor.id;
}

function isDesignatedReviewer(actor: Actor, task: TaskTransitionSubject): boolean {
  return task.reviewer_id !== null && task.reviewer_id === actor.id;
}

/** Reviewer sign-off: `Director`, `CTO`, `owner`, or the designated reviewer who is not the assignee. */
function canSignOff(actor: Actor, task: TaskTransitionSubject): boolean {
  if (isLeader(actor)) return true;
  return isDesignatedReviewer(actor, task) && !isAssignee(actor, task);
}

export function transitionTask(request: TaskTransitionRequest): DomainResult<TaskTransitionOutcome> {
  const { task, to, actor } = request;
  const kind = TRANSITIONS[task.status][to];
  if (kind === undefined) {
    return transitionRejected(
      `Cannot move a task from ${TASK_STATUS_LABELS[task.status]} to ${TASK_STATUS_LABELS[to]}.`,
    );
  }
  const role = ROLE_LABELS[actor.role];
  const outcome = (reason: string | null = null): DomainResult<TaskTransitionOutcome> =>
    ok({ status: to, assignee_id: task.assignee_id, transition: kind, reason });

  switch (kind) {
    case "triage": {
      if (!isLeader(actor)) return forbidden(`${role} cannot triage and assign a task.`);
      if (task.assignee_id === null) {
        return validationFailed("A task needs one accountable assignee before it is Ready.");
      }
      return outcome();
    }
    case "start":
    case "submit_for_review": {
      if (!isLeader(actor) && !isAssignee(actor, task)) {
        return forbidden(`${role} can only move tasks assigned to them.`);
      }
      if (task.assignee_id === null) {
        return validationFailed("A task needs one accountable assignee before execution.");
      }
      if (kind === "submit_for_review" && !(request.evidence ?? []).some(isReadyEvidence)) {
        return transitionRejected("Submitting for review requires at least 1 ready evidence item.");
      }
      return outcome();
    }
    case "request_changes": {
      if (!canSignOff(actor, task)) return forbidden(`${role} cannot request changes on this task.`);
      return outcome(isNonEmptyReason(request.reason) ? request.reason.trim() : null);
    }
    case "accept": {
      if (!canSignOff(actor, task)) {
        return forbidden(`${role} cannot sign off Done; Reviewer sign-off is required.`);
      }
      if ((request.blockers ?? []).some((b) => isBlockerOpen(b) && isRequiredBlocker(b))) {
        return transitionRejected("Done is refused while a required blocker is unresolved.");
      }
      if (request.criteria_satisfied !== true) {
        return transitionRejected("Done requires the applicable acceptance criteria to be satisfied.");
      }
      return outcome();
    }
    case "reopen":
    case "cancel": {
      const allowed = kind === "reopen" ? canSignOff(actor, task) : isLeader(actor);
      if (!allowed) return forbidden(`${role} cannot ${kind} this task.`);
      if (!isNonEmptyReason(request.reason)) {
        return validationFailed(`${kind === "reopen" ? "Reopening" : "Canceling"} a task requires a reason.`);
      }
      return outcome(request.reason.trim());
    }
  }
}

export interface TaskDependency {
  /** The task that must finish first (finish-to-start). */
  readonly predecessor_id: string;
  readonly successor_id: string;
}

/** True when adding `candidate` to `existing` would create a dependency cycle (including self-dependency). */
export function wouldCreateDependencyCycle(
  existing: readonly TaskDependency[],
  candidate: TaskDependency,
): boolean {
  const successors = new Map<string, string[]>();
  for (const edge of [...existing, candidate]) {
    const list = successors.get(edge.predecessor_id) ?? [];
    list.push(edge.successor_id);
    successors.set(edge.predecessor_id, list);
  }
  // A cycle exists iff the candidate successor can reach the candidate predecessor.
  const stack = [candidate.successor_id];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const node = stack.pop() as string;
    if (node === candidate.predecessor_id) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    stack.push(...(successors.get(node) ?? []));
  }
  return false;
}

/** Overdue excludes done and canceled work and undated tasks; `today` is the WIB calendar date. */
export function isTaskOverdue(
  task: { readonly status: TaskStatus; readonly due_date: CalendarDate | null },
  today: CalendarDate,
): boolean {
  if (task.due_date === null || isTerminalTaskStatus(task.status)) return false;
  return calendarDaysBetween(task.due_date, today) >= 1;
}
