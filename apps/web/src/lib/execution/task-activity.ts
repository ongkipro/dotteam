import type { TaskStatus } from "@dotteam/shared";
import type { TaskActivityKind } from "../../db/schema";

// TASK-057 task activity children (`domain.task-activity`): one insert-only
// `task_activity` row per task write, written in the same guarded batch as
// its root (`task`, `task_checklist_item`, `task_evidence` or `blocker`).
// The guard binds the row id, the task, the task's project and the acting
// user; the caller states only what happened.

/** What one task write did; a status change always names both statuses. */
export type TaskActivityEntry =
  | { kind: "status_changed"; fromStatus: TaskStatus; toStatus: TaskStatus; reason?: string }
  | { kind: Exclude<TaskActivityKind, "status_changed">; reason?: string };

/** A guarded `task_activity` child insert. */
export interface TaskActivityChild {
  kind: "insert";
  table: "task_activity";
  values: {
    kind: TaskActivityKind;
    from_status: TaskStatus | null;
    to_status: TaskStatus | null;
    reason: string | null;
  };
}

export function taskActivityChild(entry: TaskActivityEntry): TaskActivityChild {
  return {
    kind: "insert",
    table: "task_activity",
    values: {
      kind: entry.kind,
      from_status: entry.kind === "status_changed" ? entry.fromStatus : null,
      to_status: entry.kind === "status_changed" ? entry.toStatus : null,
      reason: entry.reason ?? null,
    },
  };
}
