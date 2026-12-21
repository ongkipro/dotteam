import { TASK_STATUS_LABELS, type TaskStatus } from "@dotteam/shared";
import type { TaskListItem, TaskPriority } from "@dotteam/shared/contracts/tasks";

// Display text of task fields in the daily-execution kit (`ui.execution-kit`,
// TASK-067). Status text comes only from `TASK_STATUS_LABELS`; priorities are
// the fixed P0–P3 set (`B02-L2-18`). Every state is text, never color alone.

/** Fixed priority labels, most urgent first (`B02-L2-18`, fixed until Batch 06). */
export const TASK_PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = {
  0: "P0 Urgent",
  1: "P1 High",
  2: "P2 Normal",
  3: "P3 Low",
};

export const BLOCKED_LABEL = "Blocked";
export const UNASSIGNED_LABEL = "Unassigned";
export const NEEDS_REASSIGNMENT_LABEL = "Needs reassignment";
/** Shown for a person whose stored display name is empty. */
export const UNNAMED_MEMBER = "Unnamed member";

export function taskStatusLabel(status: TaskStatus): string {
  return TASK_STATUS_LABELS[status];
}

export function taskPriorityLabel(priority: TaskPriority): string {
  return TASK_PRIORITY_LABELS[priority];
}

/** Sort comparator: P0 Urgent first, P3 Low last. */
export function compareTaskPriority(a: TaskPriority, b: TaskPriority): number {
  return a - b;
}

/** A person's display name, or a neutral label when the stored name is empty. */
export function personName(name: string): string {
  return name.trim() === "" ? UNNAMED_MEMBER : name;
}

/** Up to two initials for an avatar fallback (`Ana Putri` → `AP`); `?` for an empty name. */
export function personInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter((word) => word !== "");
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase("en");
  return initials === "" ? "?" : initials;
}

/**
 * Who a task row or card names as assignee. An inactive assignee is shown as
 * "Needs reassignment" with the former name (`B02-L2-04`), never as if the
 * task were still covered.
 */
export type TaskAssigneeDisplay =
  | { kind: "assigned"; name: string }
  | { kind: "unassigned"; text: typeof UNASSIGNED_LABEL }
  | { kind: "needs_reassignment"; text: typeof NEEDS_REASSIGNMENT_LABEL; formerName: string | null };

export function taskAssigneeDisplay(
  task: Pick<TaskListItem, "assignee" | "needsReassignment">,
): TaskAssigneeDisplay {
  if (task.needsReassignment) {
    return {
      kind: "needs_reassignment",
      text: NEEDS_REASSIGNMENT_LABEL,
      formerName: task.assignee === null ? null : personName(task.assignee.name),
    };
  }
  if (task.assignee === null) {
    return { kind: "unassigned", text: UNASSIGNED_LABEL };
  }
  return { kind: "assigned", name: personName(task.assignee.name) };
}
