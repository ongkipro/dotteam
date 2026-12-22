import { epochMsToInstant, hoursBetween, type ProjectLifecycle, type TaskStatus } from "@dotteam/shared";
import { BLOCKER_REJECTION_REASONS, type Blocker, type BlockerStatus } from "@dotteam/shared/contracts/blockers";
import {
  TASK_EDITABLE_ITEM_STATUSES,
  TASK_FLOW_REJECTION_REASONS,
  type TaskBlockerSummary,
  type TaskDetail,
  type TaskEvidenceItem,
} from "@dotteam/shared/contracts/tasks";
import { personName, taskPriorityLabel, taskStatusLabel } from "@/components/execution/logic/task-labels";
import type { ApiError } from "../../api/client";

// Display and authority rules of UI-06 task detail (`ui.task-detail`,
// TASK-068). Status changes come only from the API's `allowedActions`.
// Evidence and checklist rights are not in `allowedActions` (TASK-060 lists
// edit, assign, unassign and transitions): they are read from it plus the
// item-editable statuses, mirroring the TASK-063 rules (the assignee or a
// leader adds evidence and toggles items; the adder or a leader withdraws;
// leaders add items). `assign` is `true` only for a leader on a project that
// accepts task writes, so it doubles as "leader on a writable project". The
// server decides again on every write; a refusal is shown inline.

/** A status change the detail offers, by target status. */
export interface TransitionAction {
  to: TaskStatus;
  label: string;
  /** `required` for Reopen and Cancel, `optional` for Request changes. */
  reason: "none" | "optional" | "required";
  destructive: boolean;
  /** Dialog title and description. */
  title: string;
  description: string;
}

/** Action wording for each transition the domain knows (`allowedTaskTransitions`). */
export function transitionAction(from: TaskStatus, to: TaskStatus): TransitionAction {
  if (to === "canceled") {
    return {
      to,
      label: "Cancel task",
      reason: "required",
      destructive: true,
      title: "Cancel this task?",
      description: "A canceled task leaves the active lists. Give the reason the team will see in the activity.",
    };
  }
  if (from === "backlog" && to === "ready") {
    return {
      to,
      label: "Mark ready",
      reason: "none",
      destructive: false,
      title: "Mark this task ready?",
      description: "The assignee can start a Ready task.",
    };
  }
  if (from === "ready" && to === "in_progress") {
    return {
      to,
      label: "Start",
      reason: "none",
      destructive: false,
      title: "Start this task?",
      description: "The task moves to In progress.",
    };
  }
  if (from === "in_progress" && to === "in_review") {
    return {
      to,
      label: "Submit for review",
      reason: "none",
      destructive: false,
      title: "Submit for review?",
      description: "The reviewer sees this evidence. Evidence and checklist are locked while the task is in review.",
    };
  }
  if (from === "in_review" && to === "in_progress") {
    return {
      to,
      label: "Request changes",
      reason: "optional",
      destructive: false,
      title: "Request changes?",
      description: "The task returns to In progress. Its evidence stays in the history.",
    };
  }
  if (from === "in_review" && to === "done") {
    return {
      to,
      label: "Accept",
      reason: "none",
      destructive: false,
      title: "Accept this task as done?",
      description: "Your sign-off marks the task Done.",
    };
  }
  if (from === "done" && to === "in_progress") {
    return {
      to,
      label: "Reopen",
      reason: "required",
      destructive: false,
      title: "Reopen this task?",
      description: "The task returns to In progress. Give the reason the team will see in the activity.",
    };
  }
  return {
    to,
    label: `Move to ${taskStatusLabel(to)}`,
    reason: "none",
    destructive: false,
    title: `Move this task to ${taskStatusLabel(to)}?`,
    description: "",
  };
}

/** Transitions offered now, in the API's order, Cancel last. */
export function offeredTransitions(task: TaskDetail): TransitionAction[] {
  const actions = task.allowedActions.transitions.map((to) => transitionAction(task.status, to));
  return [...actions.filter((action) => action.to !== "canceled"), ...actions.filter((action) => action.to === "canceled")];
}

/** Evidence that counts for submitting (DEC-022): not withdrawn, a URL or a live file revision. */
export function isReadyTaskEvidence(item: TaskEvidenceItem): boolean {
  if (item.withdrawnAt !== null) return false;
  if (item.kind === "external_url") return item.url !== null;
  return item.file !== null && !item.file.deleted;
}

export function readyEvidence(task: TaskDetail): TaskEvidenceItem[] {
  return task.evidence.filter(isReadyTaskEvidence);
}

export const NO_READY_EVIDENCE_REASON = "Add at least one evidence link or file before submitting for review.";

/** Evidence and checklist can change only in Backlog, Ready and In progress (`B02-L2-07`, `B02-L2-08`). */
export function itemsEditable(task: TaskDetail): boolean {
  return (TASK_EDITABLE_ITEM_STATUSES as readonly string[]).includes(task.status);
}

/** A leader on a project that accepts task writes. */
function isWritableLeader(task: TaskDetail): boolean {
  return task.allowedActions.assign;
}

/** The assignee on a project that accepts task writes (`edit` lists `description` only then). */
function isWritableAssignee(task: TaskDetail, userId: string): boolean {
  return task.assignee?.id === userId && task.allowedActions.edit.includes("description");
}

export interface TaskItemRights {
  addEvidence: boolean;
  /** Withdraw a given evidence item. */
  withdrawEvidence: (item: TaskEvidenceItem) => boolean;
  toggleChecklist: boolean;
  addChecklistItem: boolean;
}

export function taskItemRights(task: TaskDetail, userId: string): TaskItemRights {
  const editable = itemsEditable(task);
  const leader = isWritableLeader(task);
  const assignee = isWritableAssignee(task, userId);
  return {
    addEvidence: editable && (leader || assignee),
    withdrawEvidence: (item) =>
      editable && item.withdrawnAt === null && (leader || (item.addedBy.id === userId && assignee)),
    toggleChecklist: editable && (leader || assignee),
    addChecklistItem: editable && leader,
  };
}

// Blocker rights (TASK-073, `B02-L2-10`).
// lazy: client mirror of blocker-authority.ts; upgrade = blocker allowedActions in the API.
// The blocker API exposes no allowed actions, so these mirror the server rules
// from API fields only (never the viewer's role): `allowedActions.assign` is
// the "leader on a writable project" signal, identities come from the task and
// blocker rows, and the project lifecycle from the project API. Without a
// known lifecycle nothing is offered. The server decides again on every write.

/** Project lifecycles that accept blocker writes (`TASK_WRITABLE_PROJECT_LIFECYCLES`, `B02-L2-05`). */
const BLOCKER_WRITABLE_PROJECT_LIFECYCLES: readonly ProjectLifecycle[] = ["draft", "active", "on_hold"];

/** Task statuses that accept a new blocker (`BLOCKER_OPEN_TASK_STATUSES`): not `done` or `canceled`. */
const BLOCKER_OPEN_TASK_STATUSES: readonly TaskStatus[] = ["backlog", "ready", "in_progress", "in_review"];

export interface BlockerRights {
  /** Raise a new blocker on this task. */
  raise: boolean;
  /** Move an `open` blocker to `mitigating`. */
  mitigate: (blocker: Blocker) => boolean;
  /** Resolve an unresolved blocker with a reason. */
  resolve: (blocker: Blocker) => boolean;
}

export const NO_BLOCKER_RIGHTS: BlockerRights = { raise: false, mitigate: () => false, resolve: () => false };

/**
 * Raise: a leader, the task's assignee or its designated reviewer, on a task
 * that is not `done`/`canceled`. Mitigate and resolve: a leader, the
 * blocker's owner or its raiser, on a blocker that is not `resolved`. Both
 * only on a `draft`, `active` or `on_hold` project.
 */
export function blockerRights(
  task: TaskDetail,
  userId: string,
  projectLifecycle: ProjectLifecycle | undefined,
): BlockerRights {
  if (projectLifecycle === undefined || !BLOCKER_WRITABLE_PROJECT_LIFECYCLES.includes(projectLifecycle)) {
    return NO_BLOCKER_RIGHTS;
  }
  const leader = task.allowedActions.assign;
  const change = (blocker: Blocker) =>
    blocker.status !== "resolved" && (leader || blocker.owner.id === userId || blocker.raisedBy.id === userId);
  return {
    raise:
      BLOCKER_OPEN_TASK_STATUSES.includes(task.status) &&
      (leader || task.assignee?.id === userId || task.reviewer?.id === userId),
    mitigate: (blocker) => blocker.status === "open" && change(blocker),
    resolve: change,
  };
}

/** One blocker of the task: the task's summary row, plus the full row once the project list has it. */
export interface TaskBlockerView {
  id: string;
  status: BlockerStatus;
  summary: TaskBlockerSummary;
  /** Next action, raiser, resolution and version; `null` while the project blocker list is loading. */
  detail: Blocker | null;
}

function summaryOf(blocker: Blocker): TaskBlockerSummary {
  return {
    id: blocker.id,
    status: blocker.status,
    impact: blocker.impact,
    required: blocker.required,
    critical: blocker.critical,
    owner: blocker.owner,
    followUpDate: blocker.followUpDate,
    createdAt: blocker.createdAt,
  };
}

/**
 * The task's blockers, oldest first: every summary on the task plus any of
 * this task's rows the project list already has (a blocker raised since the
 * task was read). The full row wins where both exist.
 */
export function taskBlockerViews(task: TaskDetail, projectBlockers: readonly Blocker[] | undefined): TaskBlockerView[] {
  const details = new Map((projectBlockers ?? []).filter((row) => row.task.id === task.id).map((row) => [row.id, row]));
  const views = new Map<string, TaskBlockerView>();
  for (const summary of task.blockers) {
    const detail = details.get(summary.id) ?? null;
    views.set(summary.id, {
      id: summary.id,
      status: detail?.status ?? summary.status,
      summary: detail === null ? summary : summaryOf(detail),
      detail,
    });
  }
  for (const detail of details.values()) {
    if (!views.has(detail.id)) {
      views.set(detail.id, { id: detail.id, status: detail.status, summary: summaryOf(detail), detail });
    }
  }
  return [...views.values()].sort(
    (a, b) => a.summary.createdAt.localeCompare(b.summary.createdAt) || a.id.localeCompare(b.id),
  );
}

export const BLOCKER_STATUS_LABELS: Readonly<Record<BlockerStatus, string>> = {
  open: "Open",
  mitigating: "Mitigating",
  resolved: "Resolved",
};

/** How long an unresolved blocker has been open (DEC-022 counts hours): `Open 5 hours`, `Open 3 days`. */
export function blockerOpenAge(createdAt: string, nowMs: number = Date.now()): string {
  const hours = Math.max(0, hoursBetween(createdAt, epochMsToInstant(nowMs)));
  if (hours < 1) return "Open under an hour";
  if (hours < 24) {
    const whole = Math.floor(hours);
    return `Open ${whole} ${whole === 1 ? "hour" : "hours"}`;
  }
  const days = Math.floor(hours / 24);
  return `Open ${days} ${days === 1 ? "day" : "days"}`;
}

const REFUSAL_IMPACT_MAX_LENGTH = 120;

function shortImpact(impact: string): string {
  const text = impact.trim().replace(/\s+/g, " ");
  return text.length > REFUSAL_IMPACT_MAX_LENGTH ? `${text.slice(0, REFUSAL_IMPACT_MAX_LENGTH - 1)}…` : text;
}

/** Unresolved required or critical blockers: what refuses `Done`. */
export function acceptanceBlockers(task: TaskDetail): TaskBlockerSummary[] {
  return task.blockers.filter((blocker) => blocker.status !== "resolved" && (blocker.required || blocker.critical));
}

/** The Accept refusal naming the blocking blocker(s); `null` when none is open on the reloaded task. */
export function acceptanceRefusal(blockers: readonly TaskBlockerSummary[]): string | null {
  if (blockers.length === 0) return null;
  const named = blockers.map(
    (blocker) =>
      `“${shortImpact(blocker.impact)}” (${blocker.critical ? "critical" : "required"}, owner ${personName(blocker.owner.name)})`,
  );
  if (named.length === 1) {
    return `Accept was refused: the blocker ${named[0]} is still open. Resolve it before accepting.`;
  }
  return `Accept was refused: ${named.length} blockers are still open: ${named.join("; ")}. Resolve them before accepting.`;
}

/** Why evidence and checklist are read-only, when they are. */
export function lockedItemsNote(task: TaskDetail): string | null {
  switch (task.status) {
    case "in_review":
      return "Evidence and checklist are locked while the task is in review.";
    case "done":
      return "This task is done. Evidence and checklist are read-only.";
    case "canceled":
      return "This task is canceled. Evidence and checklist are read-only.";
    default:
      return null;
  }
}

const BYTE_UNITS = ["KB", "MB", "GB"] as const;

/** `1536` → `1.5 KB`; whole bytes below 1 KB. */
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} ${BYTE_UNITS[unit]}`;
}

const FILE_TYPE_LABELS: Readonly<Record<string, string>> = {
  "application/pdf": "PDF",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
  "image/webp": "WebP image",
};

export function fileTypeLabel(contentType: string): string {
  return FILE_TYPE_LABELS[contentType] ?? contentType;
}

/** Host of an evidence URL, or the URL itself when it does not parse. */
export function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Gate refusals (`422 TRANSITION_REJECTED`) in words. */
const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [TASK_FLOW_REJECTION_REASONS.transitionNotAllowed]: "This task can no longer move to that status.",
  [TASK_FLOW_REJECTION_REASONS.evidenceRequired]: NO_READY_EVIDENCE_REASON,
  [TASK_FLOW_REJECTION_REASONS.criteriaNotSatisfied]:
    "Every required checklist item must be complete before the task can be accepted.",
  [TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen]:
    "A required or critical blocker is still open. Resolve it before accepting.",
  [TASK_FLOW_REJECTION_REASONS.projectClosed]: "The project is closed, so its tasks cannot change.",
  [TASK_FLOW_REJECTION_REASONS.taskLocked]:
    "Evidence and checklist are locked in this status.",
  [TASK_FLOW_REJECTION_REASONS.evidenceWithdrawn]: "This evidence was already withdrawn.",
  [BLOCKER_REJECTION_REASONS.taskClosed]: "This task is done or canceled, so no new blocker can be raised.",
  [BLOCKER_REJECTION_REASONS.blockerResolved]: "This blocker is already resolved.",
};

export const UNAVAILABLE_MESSAGE = "This could not be saved. Check your connection, then try again.";

/** What a failed command shows inline; nothing is applied until the API confirms. */
export type CommandFailure =
  | { kind: "conflict" }
  | { kind: "gate"; message: string }
  | { kind: "field"; field: string; message: string }
  | { kind: "form"; message: string }
  | { kind: "not-found" };

export function commandFailureOf(error: ApiError): CommandFailure {
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "TRANSITION_REJECTED":
      return {
        kind: "gate",
        message: (error.reason ? REJECTION_MESSAGES[error.reason] : undefined) ?? error.message,
      };
    case "VALIDATION_FAILED": {
      const [field, messages] = Object.entries(error.fieldErrors).find(([, list]) => list.length > 0) ?? [];
      return field !== undefined && messages?.[0] !== undefined
        ? { kind: "field", field, message: messages[0] }
        : { kind: "form", message: error.message };
    }
    case "FORBIDDEN":
      return { kind: "form", message: "You can no longer do this on this task. Reload it to see what changed." };
    case "NOT_FOUND":
      return { kind: "not-found" };
    default:
      return { kind: "form", message: UNAVAILABLE_MESSAGE };
  }
}

/** One field that differs between the task a dialog loaded and the task now. */
export interface TaskChange {
  label: string;
  before: string;
  after: string;
}

function personText(person: TaskDetail["assignee"]): string {
  return person === null ? "Nobody" : personName(person.name);
}

/** What changed since `before` was loaded (the `409` explanation). */
export function describeTaskChanges(before: TaskDetail, after: TaskDetail): TaskChange[] {
  const fields: [label: string, read: (task: TaskDetail) => string][] = [
    ["Title", (task) => task.title],
    ["Status", (task) => taskStatusLabel(task.status)],
    ["Priority", (task) => taskPriorityLabel(task.priority)],
    ["Assignee", (task) => personText(task.assignee)],
    ["Reviewer", (task) => personText(task.reviewer)],
    ["Start date", (task) => task.startDate ?? "Not set"],
    ["Due date", (task) => task.dueDate ?? "Not set"],
    ["Ready evidence", (task) => String(readyEvidence(task).length)],
    [
      "Checklist done",
      (task) => `${task.checklist.filter((item) => item.completedAt !== null).length} of ${task.checklist.length}`,
    ],
    ["Description", (task) => (task.description === "" ? "Empty" : "Edited text")],
  ];
  const changes: TaskChange[] = [];
  for (const [label, read] of fields) {
    const was = read(before);
    const now = read(after);
    if (label === "Description" ? before.description !== after.description : was !== now) {
      changes.push({ label, before: was, after: label === "Description" ? "Changed" : now });
    }
  }
  return changes;
}
