import { epochMsToInstant, hoursBetween, type TaskStatus } from "@dotteam/shared";
import {
  BLOCKER_REJECTION_REASONS,
  type Blocker,
  type BlockerAllowedActions,
  type BlockerStatus,
} from "@dotteam/shared/contracts/blockers";
import type { Milestone } from "@dotteam/shared/contracts/milestones";
import {
  TASK_EDITABLE_ITEM_STATUSES,
  TASK_FLOW_REJECTION_REASONS,
  TASK_REOPEN_MAX_SUCCESSORS,
  type ProjectDependencyItem,
  type TaskBlockerSummary,
  type TaskDependencyLink,
  type TaskDependencyTask,
  type TaskDetail,
  type TaskEvidenceItem,
  type TaskEvidenceProvenance,
  type TaskListItem,
  type TaskMilestoneLink,
} from "@dotteam/shared/contracts/tasks";
import { milestoneStatusLabel } from "../../../components/coordination/logic/milestone";
import { personName, taskPriorityLabel, taskStatusLabel } from "../../../components/execution/logic/task-labels";
import type { ApiError } from "../../api/client";

// Display and authority rules of UI-06 task detail (`ui.task-detail`,
// TASK-068). Status changes come only from the API's `allowedActions`.
// Evidence and checklist rights are not in `allowedActions` (TASK-060 lists
// edit, assign, unassign and transitions): they are read from it plus the
// item-editable statuses, mirroring the TASK-063 rules (the assignee or a
// leader adds evidence and toggles items; the adder or a leader withdraws;
// leaders add items). GitHub candidate evidence (TASK-129) is accepted by a
// leader or the designated reviewer who is not the assignee. `assign` is `true` only for a leader on a project that
// accepts task writes, so it doubles as "leader on a writable project".
// Blocker and dependency actions read the API's own flags (TASK-091). The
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

/** GitHub evidence no person accepted yet: shown, but it counts for nothing (DEC-022). */
export function isCandidateEvidence(item: TaskEvidenceItem): boolean {
  return item.withdrawnAt === null && item.provenance !== undefined && item.provenance.accepted === null;
}

/** Evidence that counts for submitting (DEC-022): not withdrawn, not a candidate, a URL or a live file revision. */
export function isReadyTaskEvidence(item: TaskEvidenceItem): boolean {
  if (item.withdrawnAt !== null || isCandidateEvidence(item)) return false;
  // An accepted GitHub row counts on the server also when its link is withheld (no allowlisted address).
  if (item.kind === "external_url") return item.url !== null || item.provenance !== undefined;
  return item.file !== null && !item.file.deleted;
}

export function readyEvidence(task: TaskDetail): TaskEvidenceItem[] {
  return task.evidence.filter(isReadyTaskEvidence);
}

export const NO_READY_EVIDENCE_REASON = "Add at least one evidence link or file before submitting for review.";

/** Why Submit for review is unavailable without ready evidence; names waiting GitHub evidence. */
export function noReadyEvidenceReason(task: TaskDetail): string {
  return task.evidence.some(isCandidateEvidence)
    ? `${NO_READY_EVIDENCE_REASON} GitHub evidence counts only after the reviewer, a Director, a CTO or the owner accepts it.`
    : NO_READY_EVIDENCE_REASON;
}

/** A GitHub evidence row; `provenance` is always there. */
export type GithubEvidenceItem = TaskEvidenceItem & { provenance: TaskEvidenceProvenance };

/** One entry of the evidence list: a row a person added, or every row of one pull request or check. */
export type EvidenceEntry =
  | { kind: "manual"; item: TaskEvidenceItem }
  | { kind: "github"; key: string; latest: GithubEvidenceItem; earlier: GithubEvidenceItem[] };

/**
 * Newest GitHub state first. At one instant a finished state follows `pending`
 * (the webhook's own order rule), then the row stored last wins.
 */
function newestSourceFirst(a: GithubEvidenceItem, b: GithubEvidenceItem): number {
  const pendingLast = Number(a.provenance.sourceState === "pending") - Number(b.provenance.sourceState === "pending");
  return (
    b.provenance.sourceUpdatedAt.localeCompare(a.provenance.sourceUpdatedAt) ||
    pendingLast ||
    b.createdAt.localeCompare(a.createdAt) ||
    b.id.localeCompare(a.id)
  );
}

/**
 * The evidence in the API's order, with the rows of one (repository, external
 * id) collected at their first row: GitHub sends a new immutable row for each
 * state.
 */
export function evidenceEntries(evidence: readonly TaskEvidenceItem[]): EvidenceEntry[] {
  const groups = new Map<string, GithubEvidenceItem[]>();
  for (const item of evidence) {
    if (item.provenance === undefined) {
      groups.set(`manual:${item.id}`, []);
      continue;
    }
    const key = `${item.provenance.repoFullName}#${item.provenance.externalId}`;
    const rows = groups.get(key) ?? [];
    rows.push(item as GithubEvidenceItem);
    groups.set(key, rows);
  }
  const manual = new Map(evidence.map((item) => [`manual:${item.id}`, item]));
  return [...groups].flatMap(([key, rows]): EvidenceEntry[] => {
    const [latest, ...earlier] = rows.sort(newestSourceFirst);
    if (latest !== undefined) return [{ kind: "github", key, latest, earlier }];
    const item = manual.get(key);
    return item === undefined ? [] : [{ kind: "manual", item }];
  });
}

/** `2 earlier updates from GitHub, 1 accepted`: what the closed history of one pull request or check holds. */
export function earlierUpdatesLabel(earlier: readonly GithubEvidenceItem[]): string {
  const accepted = earlier.filter((item) => item.withdrawnAt === null && item.provenance.accepted !== null).length;
  const count = `${earlier.length} earlier ${earlier.length === 1 ? "update" : "updates"} from GitHub`;
  return accepted === 0 ? count : `${count}, ${accepted} accepted`;
}

/** `Pull request #12` or `Check 345`. */
export function githubSourceName({ event, externalId }: Pick<TaskEvidenceProvenance, "event" | "externalId">): string {
  const id = externalId.slice(externalId.indexOf(":") + 1);
  return event === "pull_request" ? `Pull request #${id}` : `Check ${id}`;
}

export const CANDIDATE_EVIDENCE_LABEL = "Candidate evidence — human review required";
export const ACCEPTED_EVIDENCE_LABEL = "Accepted evidence";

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
  /** Accept a given GitHub candidate row. */
  acceptEvidence: (item: TaskEvidenceItem) => boolean;
  toggleChecklist: boolean;
  addChecklistItem: boolean;
}

export function taskItemRights(task: TaskDetail, userId: string): TaskItemRights {
  const editable = itemsEditable(task);
  const leader = isWritableLeader(task);
  const assignee = isWritableAssignee(task, userId);
  // `raiseBlocker` is `true` for the designated reviewer only on a project that accepts task writes.
  const reviewer = task.reviewer?.id === userId && task.allowedActions.raiseBlocker;
  return {
    addEvidence: editable && (leader || assignee),
    withdrawEvidence: (item) =>
      editable && item.withdrawnAt === null && (leader || (item.addedBy.id === userId && assignee)),
    acceptEvidence: (item) => editable && isCandidateEvidence(item) && (leader || reviewer) && task.assignee?.id !== userId,
    toggleChecklist: editable && (leader || assignee),
    addChecklistItem: editable && leader,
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

// Blocker actions (TASK-073, `B02-L2-10`) come from the API only: Raise from
// the task's `allowedActions.raiseBlocker` (TASK-083), Mark mitigating and
// Resolve from each blocker's own `allowedActions` (TASK-079). A row whose
// full blocker has not loaded yet offers nothing.

export const NO_BLOCKER_ACTIONS: BlockerAllowedActions = { edit: false, mitigate: false, resolve: false };

/** What the API allows on this blocker now; nothing until its full row is loaded. */
export function blockerActionsOf(view: TaskBlockerView): BlockerAllowedActions {
  return view.detail?.allowedActions ?? NO_BLOCKER_ACTIONS;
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

// Finish-to-start dependencies (TASK-083, `B03-L2-06`, `B03-L2-06a`). Adding,
// removing and the Start override come only from `allowedActions.manageDependencies`
// (leaders); everyone who sees the task reads the links.

/** A predecessor counts as complete when it is `done` or `canceled` (`B03-L2-06a`). */
export function isDependencyComplete(task: Pick<TaskDependencyTask, "status">): boolean {
  return task.status === "done" || task.status === "canceled";
}

/** Predecessors that keep this task from starting, oldest link first. */
export function incompletePredecessors(task: TaskDetail): TaskDependencyLink[] {
  return task.predecessors.filter((link) => !isDependencyComplete(link.task));
}

/** `Start` (Ready → In progress) is one of the offered transitions. */
function offersStart(task: TaskDetail): boolean {
  return task.status === "ready" && task.allowedActions.transitions.includes("in_progress");
}

/** A leader's Start must carry an override reason: a predecessor is not complete. */
export function startNeedsOverride(task: TaskDetail): boolean {
  return offersStart(task) && task.allowedActions.manageDependencies && incompletePredecessors(task).length > 0;
}

function quotedTitles(links: readonly TaskDependencyLink[]): string {
  return links.map((link) => `“${link.task.title}”`).join(", ");
}

/**
 * Why Start is unavailable to a non-leader: a predecessor is not complete, so
 * the API would refuse it (`422 DEPENDENCY_INCOMPLETE`); only a leader may
 * override. `null` when Start is not offered or nothing is waiting.
 */
export function startWaitingReason(task: TaskDetail): string | null {
  if (!offersStart(task) || task.allowedActions.manageDependencies) return null;
  const waiting = incompletePredecessors(task);
  if (waiting.length === 0) return null;
  return `This task waits for ${quotedTitles(waiting)} to finish. A Director, a CTO or the owner can start it early with a reason.`;
}

/** The override notice in the Start dialog. */
export function startOverrideNotice(task: TaskDetail): string {
  const waiting = incompletePredecessors(task);
  const subject = waiting.length === 1 ? "A predecessor is" : `${waiting.length} predecessors are`;
  return `${subject} not finished: ${quotedTitles(waiting)}. Starting now overrides the dependency; the reason is recorded in the activity.`;
}

/** Project tasks this task may newly depend on: not itself, not already a predecessor, not canceled. */
export function dependencyCandidates(task: TaskDetail, projectTasks: readonly TaskListItem[]): TaskListItem[] {
  const linked = new Set(task.predecessors.map((link) => link.task.id));
  return projectTasks.filter(
    (candidate) => candidate.id !== task.id && !linked.has(candidate.id) && candidate.status !== "canceled",
  );
}

/** Task statuses a reopen moves back to In progress (`B03-L2-06`). */
const INVALIDATED_SUCCESSOR_STATUSES: readonly string[] = ["done", "in_review"];

export interface ReopenInvalidation {
  /** Transitive `done`/`in_review` successors, in the order they are reached. */
  successors: TaskDependencyTask[];
  /** Verified milestones that require this task or one of those successors. */
  milestones: Pick<Milestone, "id" | "name">[];
  /** More than `TASK_REOPEN_MAX_SUCCESSORS` successors: the API refuses the reopen. */
  tooMany: boolean;
}

/**
 * What reopening `taskId` would invalidate, read from the project's links and
 * milestones, mirroring the reopen read: from the task, follow successors that
 * are `done` or `in_review` (and only through them); then every `verified`
 * milestone with a required link to the task or one of those successors. The
 * API decides again when the reopen is sent; this is the notice only.
 */
export function reopenInvalidation(
  taskId: string,
  links: readonly Pick<ProjectDependencyItem, "predecessor" | "successor">[],
  milestones: readonly Pick<Milestone, "id" | "name" | "status" | "tasks">[],
): ReopenInvalidation {
  const reached = new Map<string, TaskDependencyTask>();
  const queue = [taskId];
  while (queue.length > 0 && reached.size <= TASK_REOPEN_MAX_SUCCESSORS) {
    const current = queue.shift() as string;
    for (const link of links) {
      const next = link.successor;
      if (
        link.predecessor.id === current &&
        next.id !== taskId &&
        !reached.has(next.id) &&
        INVALIDATED_SUCCESSOR_STATUSES.includes(next.status)
      ) {
        reached.set(next.id, next);
        queue.push(next.id);
      }
    }
  }
  const covered = new Set([taskId, ...reached.keys()]);
  return {
    successors: [...reached.values()].slice(0, TASK_REOPEN_MAX_SUCCESSORS),
    milestones: milestones
      .filter(
        (milestone) =>
          milestone.status === "verified" && milestone.tasks.some((link) => link.required && covered.has(link.taskId)),
      )
      .map(({ id, name }) => ({ id, name })),
    tooMany: reached.size > TASK_REOPEN_MAX_SUCCESSORS,
  };
}

/** `Milestone status · Required` (or `Optional`): the words beside the milestone chip. */
export function milestoneLinkLabel(milestone: TaskMilestoneLink): string {
  return `${milestoneStatusLabel(milestone.status)} · ${milestone.required ? "Required for verification" : "Optional link"}`;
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
  [TASK_FLOW_REJECTION_REASONS.evidenceNotCandidate]: "Only evidence from GitHub needs to be accepted.",
  [BLOCKER_REJECTION_REASONS.taskClosed]: "This task is done or canceled, so no new blocker can be raised.",
  [BLOCKER_REJECTION_REASONS.blockerResolved]: "This blocker is already resolved.",
  [TASK_FLOW_REJECTION_REASONS.dependencyIncomplete]:
    "A predecessor is not finished yet, so this task cannot start. A Director, a CTO or the owner can start it early with a reason.",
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
    ["Predecessors", (task) => String(task.predecessors.length)],
    ["Waiting tasks", (task) => String(task.successors.length)],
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
