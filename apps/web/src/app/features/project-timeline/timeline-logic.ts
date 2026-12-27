import { PLAN_REJECTION_REASONS, type Milestone } from "@dotteam/shared/contracts/milestones";
import { TASK_STATUSES } from "@dotteam/shared/contracts/tasks";
import type { TaskStatus } from "@dotteam/shared";
import { ApiError } from "../../api/client";

// Pure rules of the UI-08 Timeline tab (`ui.project-timeline`, TASK-089,
// DEC-024, `B03-L2-04`–`06`): stage order shared by the stage map and the
// milestone list, the map's date geometry, the write-error wording and the
// period KPI number parsing. No React here.

const DAY_MS = 86_400_000;

/** Project lifecycles that accept task and plan writes (`B02-L2-05`, `B03-L2-03`). */
export const TIMELINE_WRITABLE_LIFECYCLES: readonly string[] = ["draft", "active", "on_hold"];

/** One key per opened dialog; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
export function newTimelineIdempotencyKey(action: string): string {
  return `web-timeline-${action}:${crypto.randomUUID()}`;
}

/**
 * Stage order of the map and the list (one order, so they always agree):
 * target date, then start date (none first), then name, then id.
 */
export function orderStages<T extends Pick<Milestone, "id" | "name" | "startDate" | "targetDate">>(
  milestones: readonly T[],
): T[] {
  return [...milestones].sort(
    (a, b) =>
      a.targetDate.localeCompare(b.targetDate) ||
      (a.startDate ?? "").localeCompare(b.startDate ?? "") ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export interface StageBar {
  id: string;
  /** Calendar date the bar starts at: its start date, else the previous stage's target, else its own target. */
  barStart: string;
  /** Left edge in percent of the track, clamped to 0–100. */
  left: number;
  /** Width in percent of the track, clamped so `left + width <= 100`. */
  width: number;
}

export interface StageGeometry {
  /** First and last day of the axis (`YYYY-MM-DD`). */
  axisStart: string;
  axisEnd: string;
  /** Today's place on the axis in percent, clamped to 0–100. */
  today: number;
  bars: StageBar[];
}

/**
 * Horizontal bar geometry of ordered stages on one shared axis that spans
 * every bar and today (WIB). Every value is clamped inside the track, so a
 * bar can never overflow its overflow-safe container.
 */
export function stageGeometry(
  stages: readonly Pick<Milestone, "id" | "startDate" | "targetDate">[],
  today: string,
): StageGeometry {
  const starts = stages.map((stage, index) => {
    const previous = stages[index - 1]?.targetDate ?? null;
    const fallback = previous !== null && previous <= stage.targetDate ? previous : stage.targetDate;
    return stage.startDate ?? fallback;
  });
  const days = [today, ...starts, ...stages.map((stage) => stage.targetDate)];
  const sorted = [...days].sort();
  const axisStart = sorted[0] ?? today;
  const axisEnd = sorted.at(-1) ?? today;
  const first = dayNumber(axisStart);
  // One extra day so a stage ending on the last day still has width.
  const span = Math.max(1, dayNumber(axisEnd) - first + 1);
  const at = (date: string) => clampPercent(((dayNumber(date) - first) / span) * 100);
  const bars = stages.map((stage, index) => {
    const barStart = starts[index] ?? stage.targetDate;
    const left = at(barStart);
    const end = clampPercent(((dayNumber(stage.targetDate) - first + 1) / span) * 100);
    return { id: stage.id, barStart, left, width: Math.max(0, Math.min(100 - left, end - left)) };
  });
  return { axisStart, axisEnd, today: at(today), bars };
}

/** A linked task's status as the task contract's status, when it is one. */
export function isTaskStatus(status: string): status is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(status);
}

/** Linked required non-canceled tasks that hold a verification back (not `done`). */
export function unfinishedRequiredTasks(milestone: Pick<Milestone, "tasks">): Milestone["tasks"] {
  return milestone.tasks.filter((task) => task.required && task.status !== "done" && task.status !== "canceled");
}

/** First verifiable milestone in stage order whose required linked tasks are all done, or `null`. */
export function primaryVerifyMilestoneId(
  stages: readonly Pick<Milestone, "id" | "tasks" | "allowedActions">[],
): string | null {
  return (
    stages.find((milestone) => milestone.allowedActions.verify && unfinishedRequiredTasks(milestone).length === 0)
      ?.id ?? null
  );
}

export const CONFLICT_RELOADED_MESSAGE =
  "This changed after you opened it, so the latest version was loaded. Check it, then try again.";
export const OWNER_APPROVAL_REFUSAL =
  "Only the workspace owner can revise this baseline: this project requires owner approval for baseline revisions.";
const UNAVAILABLE_MESSAGE = "The change was not saved. Check your connection, then try again. Your entries are kept.";

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [PLAN_REJECTION_REASONS.projectClosed]: "The project is completed or canceled, so its plan cannot change.",
  [PLAN_REJECTION_REASONS.reportingModeMismatch]: "This change does not apply to this project's reporting mode.",
  [PLAN_REJECTION_REASONS.milestoneNotActive]: "Only an active milestone can be changed. It may have been verified or excluded already.",
  [PLAN_REJECTION_REASONS.milestoneTasksIncomplete]:
    "Not verified: a linked required task is not done or still has an open required blocker.",
};

export type TimelineWriteError =
  | { kind: "conflict" }
  | { kind: "fields"; fields: Record<string, string>; message: string }
  | { kind: "refused"; reason: string | null; message: string };

/** How a failed Timeline write is shown: `409` reloads, `422` stays inline with its reason or fields. */
export function timelineWriteError(error: unknown, forbiddenMessage: string): TimelineWriteError {
  if (!(error instanceof ApiError)) return { kind: "refused", reason: null, message: UNAVAILABLE_MESSAGE };
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "VALIDATION_FAILED": {
      const fields: Record<string, string> = {};
      for (const [field, messages] of Object.entries(error.fieldErrors)) {
        const message = messages?.[0];
        if (message !== undefined) fields[field] = message;
      }
      return { kind: "fields", fields, message: error.message };
    }
    case "TRANSITION_REJECTED":
      return {
        kind: "refused",
        reason: error.reason,
        message: (error.reason !== null ? REJECTION_MESSAGES[error.reason] : undefined) ?? error.message,
      };
    case "FORBIDDEN":
      return { kind: "refused", reason: null, message: forbiddenMessage };
    case "NOT_FOUND":
      return { kind: "refused", reason: null, message: "This is no longer available. It may have been removed, or your access changed." };
    default:
      return { kind: "refused", reason: null, message: UNAVAILABLE_MESSAGE };
  }
}

/** A KPI number typed by a leader: empty is `null` (an `Unknown` actual), otherwise a finite number. */
export function parseKpiNumber(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) return { ok: false };
  const value = Number.parseFloat(trimmed);
  return Number.isFinite(value) ? { ok: true, value } : { ok: false };
}

/** A whole-number milestone weight of at least 1, or `null`. */
export function parseWeight(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,7}$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value >= 1 ? value : null;
}
