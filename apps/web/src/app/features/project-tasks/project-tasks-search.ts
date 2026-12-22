import type { TaskStatus } from "@dotteam/shared";
import {
  TASK_ID_MAX_LENGTH,
  TASK_PRIORITIES,
  TASK_SEARCH_MAX_LENGTH,
  TASK_STATUSES,
  taskPrioritySchema,
  taskStatusSchema,
  type TaskListFilters,
  type TaskPriority,
} from "@dotteam/shared/contracts/tasks";
import { z } from "zod";
import { taskPriorityLabel, taskStatusLabel } from "@/components/execution/logic/task-labels";
import { taskDetailSearchSchema } from "../task-detail/task-detail-sheet";

// URL search of the project Tasks tab (`ui.project-tasks`, TASK-072): the
// view, the filters and the open task (`?task=`, `TaskDetailSheet`). The URL
// is the only filter state, so filters survive refresh and browser Back. An
// invalid or unknown value falls back to "not set" instead of breaking the
// page, so a hand-edited URL still renders.

export const TASK_VIEWS = ["list", "board"] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

export const projectTasksSearchSchema = taskDetailSearchSchema.extend({
  view: z.enum(TASK_VIEWS).optional().catch(undefined),
  status: taskStatusSchema.optional().catch(undefined),
  assignee: z.string().min(1).max(TASK_ID_MAX_LENGTH).optional().catch(undefined),
  priority: taskPrioritySchema.optional().catch(undefined),
  q: z.string().max(TASK_SEARCH_MAX_LENGTH).optional().catch(undefined),
});
export type ProjectTasksSearch = z.infer<typeof projectTasksSearchSchema>;

/** The filter part of the search (no view, no open task). */
export type TaskFilterSearch = Pick<ProjectTasksSearch, "status" | "assignee" | "priority" | "q">;
/** A search change; `undefined` clears that key. */
export type ProjectTasksSearchPatch = Partial<ProjectTasksSearch>;

/** Applies a change and drops cleared values, so the URL only carries set keys. */
export function applySearchPatch(current: ProjectTasksSearch, patch: ProjectTasksSearchPatch): ProjectTasksSearch {
  const next: ProjectTasksSearch = { ...current, ...patch };
  const q = next.q?.trim();
  return {
    ...(next.view === "board" ? { view: "board" } : {}),
    ...(next.status ? { status: next.status } : {}),
    ...(next.assignee ? { assignee: next.assignee } : {}),
    ...(next.priority !== undefined ? { priority: next.priority } : {}),
    ...(q ? { q: next.q } : {}),
    ...(next.task ? { task: next.task } : {}),
  };
}

/** The search without filters (view and open task kept). */
export function clearFilters(current: ProjectTasksSearch): ProjectTasksSearch {
  return applySearchPatch(current, { status: undefined, assignee: undefined, priority: undefined, q: undefined });
}

export function hasActiveFilters(search: TaskFilterSearch): boolean {
  return Boolean(search.q?.trim()) || search.status !== undefined || Boolean(search.assignee) || search.priority !== undefined;
}

/** Board columns in flow order; Canceled shows only behind its toggle (`B02-L2-11`). */
export const BOARD_STATUSES = ["backlog", "ready", "in_progress", "in_review", "done"] as const satisfies readonly TaskStatus[];

/**
 * API filters of the shown view. The list applies every filter; the board
 * shows its columns as the status dimension, so it asks for the column
 * statuses instead of the `status` filter (which stays in the URL for the
 * list).
 */
export function listFiltersOf(search: TaskFilterSearch, board: { showCanceled: boolean } | null): TaskListFilters {
  const status: readonly TaskStatus[] | undefined =
    board === null
      ? search.status
        ? [search.status]
        : undefined
      : board.showCanceled
        ? TASK_STATUSES
        : BOARD_STATUSES;
  return {
    ...(status ? { status } : {}),
    ...(search.assignee ? { assigneeUserId: search.assignee } : {}),
    ...(search.priority !== undefined ? { priority: search.priority } : {}),
    ...(search.q?.trim() ? { q: search.q.trim() } : {}),
  };
}

export interface FilterOption<Value extends string> {
  value: Value;
  label: string;
}

export const STATUS_OPTIONS: readonly FilterOption<TaskStatus>[] = TASK_STATUSES.map((status) => ({
  value: status,
  label: taskStatusLabel(status),
}));

export const PRIORITY_OPTIONS: readonly FilterOption<`${TaskPriority}`>[] = TASK_PRIORITIES.map((priority) => ({
  value: `${priority}`,
  label: taskPriorityLabel(priority),
}));

export function statusFrom(value: string | undefined): TaskStatus | undefined {
  return STATUS_OPTIONS.find((option) => option.value === value)?.value;
}

export function priorityFrom(value: string | undefined): TaskPriority | undefined {
  return TASK_PRIORITIES.find((priority) => `${priority}` === value);
}
