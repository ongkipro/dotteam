import { addCalendarDays, isCalendarDate, type CalendarDate } from "@dotteam/shared";
import {
  UPDATE_COMPLETED_TASKS_MAX,
  UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE,
  updatePeriodProblem,
  type CreateUpdateInput,
  type EditUpdateInput,
  type ProjectUpdate,
  type UpdateSuggestedTask,
} from "@dotteam/shared/contracts/updates";
import type { ApiError } from "../../api/client";

// Pure rules of the UI-04 update composer (`ui.project-updates`, TASK-069,
// `B02-L2-15`). Completed work is never typed: the composer lists the tasks the
// suggestion read found `done` in the period, plus the tasks a saved draft or a
// posted update already references, as checkboxes. A new composer pre-checks
// the suggestions (at most `UPDATE_COMPLETED_TASKS_MAX`); a saved record keeps
// exactly the tasks it references checked. Edits and amendments send only the
// changed fields, and completed tasks as add and remove lists.

/** Days before today the default period starts: a seven-day week ending today (WIB). */
const DEFAULT_PERIOD_DAYS = 6;

export interface UpdatePeriod {
  periodStart: CalendarDate;
  periodEnd: CalendarDate;
}

/** The default period of a new update: the seven WIB days ending `today`. */
export function defaultUpdatePeriod(today: CalendarDate): UpdatePeriod {
  return { periodStart: addCalendarDays(today, -DEFAULT_PERIOD_DAYS), periodEnd: today };
}

/** The period problem of two typed dates, or `null` when the suggestion read and the API accept them. */
export function composerPeriodProblem(periodStart: string, periodEnd: string): string | null {
  if (!isCalendarDate(periodStart) || !isCalendarDate(periodEnd)) {
    return "Choose a start and an end date.";
  }
  return updatePeriodProblem(periodStart, periodEnd);
}

/** A saved draft or posted update the composer edits; `null` while nothing is saved yet. */
export type ComposerRecord = Pick<
  ProjectUpdate,
  | "id"
  | "status"
  | "version"
  | "periodStart"
  | "periodEnd"
  | "summary"
  | "activeWork"
  | "nextSteps"
  | "completedTasks"
  | "updatedAt"
>;

export interface ComposerText {
  periodStart: string;
  periodEnd: string;
  summary: string;
  activeWork: string;
  nextSteps: string;
}

/** One completed-task checkbox: a task reference, never typed text. */
export interface CompletedTaskOption {
  id: string;
  title: string;
  /** Live status of a referenced task; `done` for a suggestion. */
  status: ProjectUpdate["completedTasks"][number]["status"];
  /** Who did it, when the suggestion read names an assignee. */
  assigneeName: string | null;
  /** `true` when the saved record references it. */
  stored: boolean;
}

/** Stored references first (their order), then the period's suggestions the record does not hold yet. */
export function completedTaskOptions(
  record: ComposerRecord | null,
  suggestions: readonly UpdateSuggestedTask[],
): CompletedTaskOption[] {
  const options: CompletedTaskOption[] = (record?.completedTasks ?? []).map((task) => ({
    id: task.id,
    title: task.title,
    status: task.status,
    assigneeName: suggestions.find((suggestion) => suggestion.task.id === task.id)?.assignee?.name ?? null,
    stored: true,
  }));
  const seen = new Set(options.map((option) => option.id));
  for (const suggestion of suggestions) {
    if (seen.has(suggestion.task.id)) continue;
    seen.add(suggestion.task.id);
    options.push({
      id: suggestion.task.id,
      title: suggestion.task.title,
      status: "done",
      assigneeName: suggestion.assignee?.name ?? null,
      stored: false,
    });
  }
  return options;
}

/**
 * Whether an option is checked: the member's own choice when made, else
 * pre-checked for a new composer (the first `UPDATE_COMPLETED_TASKS_MAX`
 * suggestions) or exactly the stored references of a saved record.
 */
export function isCompletedTaskChecked(
  option: CompletedTaskOption,
  index: number,
  record: ComposerRecord | null,
  choices: ReadonlyMap<string, boolean>,
): boolean {
  const chosen = choices.get(option.id);
  if (chosen !== undefined) return chosen;
  return record === null ? index < UPDATE_COMPLETED_TASKS_MAX : option.stored;
}

export function checkedTaskIds(
  options: readonly CompletedTaskOption[],
  record: ComposerRecord | null,
  choices: ReadonlyMap<string, boolean>,
): string[] {
  return options.filter((option, index) => isCompletedTaskChecked(option, index, record, choices)).map((option) => option.id);
}

/** The too-many message, or `null` when the checked list fits one update. */
export function completedTasksProblem(checkedIds: readonly string[]): string | null {
  return checkedIds.length > UPDATE_COMPLETED_TASKS_MAX ? UPDATE_COMPLETED_TASKS_TOO_MANY_MESSAGE : null;
}

export function composerTextFrom(record: ComposerRecord | null, period: UpdatePeriod): ComposerText {
  return record === null
    ? { ...period, summary: "", activeWork: "", nextSteps: "" }
    : {
        periodStart: record.periodStart,
        periodEnd: record.periodEnd,
        summary: record.summary,
        activeWork: record.activeWork,
        nextSteps: record.nextSteps,
      };
}

export function createUpdateInput(text: ComposerText, checkedIds: readonly string[]): CreateUpdateInput {
  return {
    periodStart: text.periodStart,
    periodEnd: text.periodEnd,
    summary: text.summary,
    activeWork: text.activeWork,
    nextSteps: text.nextSteps,
    completedTaskIds: [...checkedIds],
  };
}

/** Only what changed against `record`, plus its version; `null` when nothing changed. */
export function editUpdateInput(
  record: ComposerRecord,
  text: ComposerText,
  checkedIds: readonly string[],
): EditUpdateInput | null {
  const input: EditUpdateInput = { expectedVersion: record.version };
  let changed = false;
  for (const field of ["periodStart", "periodEnd", "summary", "activeWork", "nextSteps"] as const) {
    if (text[field] !== record[field]) {
      input[field] = text[field];
      changed = true;
    }
  }
  const stored = new Set(record.completedTasks.map((task) => task.id));
  const checked = new Set(checkedIds);
  const add = checkedIds.filter((taskId) => !stored.has(taskId));
  const remove = [...stored].filter((taskId) => !checked.has(taskId));
  if (add.length > 0) {
    input.addCompletedTaskIds = add;
    changed = true;
  }
  if (remove.length > 0) {
    input.removeCompletedTaskIds = remove;
    changed = true;
  }
  return changed ? input : null;
}

export type ComposerCommand = "create" | "edit" | "post";

/**
 * Idempotency keys of one open composer: one per command and request body, so
 * a retry of the same body replays and a changed body is a new command (a reused
 * key with another body would be `IDEMPOTENCY_CONFLICT`). A key is dropped once
 * its command succeeds.
 */
export class ComposerKeys {
  private readonly keys = new Map<ComposerCommand, { key: string; body: string }>();

  constructor(private readonly newKey: () => string = () => crypto.randomUUID()) {}

  keyFor(command: ComposerCommand, body: unknown): string {
    const text = JSON.stringify(body);
    const current = this.keys.get(command);
    if (current !== undefined && current.body === text) return current.key;
    const key = this.newKey();
    this.keys.set(command, { key, body: text });
    return key;
  }

  succeeded(command: ComposerCommand): void {
    this.keys.delete(command);
  }
}

/** What a failed composer command shows. */
export type ComposerFailure =
  | { kind: "conflict"; message: string }
  | { kind: "fields"; message: string; fieldErrors: ApiError["fieldErrors"] }
  | { kind: "gone"; message: string }
  | { kind: "form"; message: string };

export const COMPOSER_CONFLICT_MESSAGE =
  "This update changed in another tab or device since you opened it. Load the latest version to continue; your unsaved changes here will be replaced.";
export const COMPOSER_GONE_MESSAGE = "This update is no longer available to you.";
export const COMPOSER_UNAVAILABLE_MESSAGE = "The update could not be saved. Check your connection, then try again.";

export function composerFailure(error: Pick<ApiError, "code" | "message" | "fieldErrors">): ComposerFailure {
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "TRANSITION_REJECTED":
      return { kind: "conflict", message: COMPOSER_CONFLICT_MESSAGE };
    case "NOT_FOUND":
      return { kind: "gone", message: COMPOSER_GONE_MESSAGE };
    case "VALIDATION_FAILED":
      return {
        kind: "fields",
        message: "Check the highlighted fields.",
        fieldErrors: error.fieldErrors,
      };
    case "AUTH_REQUIRED":
      return { kind: "form", message: "Your session has ended. Sign in again to save; your text is kept until you leave." };
    case "FORBIDDEN":
      return { kind: "form", message: "You can no longer write updates on this project." };
    default:
      return { kind: "form", message: COMPOSER_UNAVAILABLE_MESSAGE };
  }
}
