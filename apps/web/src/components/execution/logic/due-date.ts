import {
  epochMsToInstant,
  isTerminalTaskStatus,
  toWibCalendarDate,
  type CalendarDate,
  type TaskStatus,
} from "@dotteam/shared";
import { formatCalendarDate } from "../../../app/lib/format";

// Due-date state of a task against today in WIB (DEC-013, `B02-L2-19`). A
// due date is a `YYYY-MM-DD` WIB calendar day, so it is compared with the WIB
// date of "now", never with the viewer's local date. `done` and `canceled`
// tasks are never overdue or due today: their date is shown plainly.

/** Today's WIB calendar date at `nowMs` (WIB is UTC+7: the day turns at 17:00Z). */
export function wibToday(nowMs: number = Date.now()): CalendarDate {
  return toWibCalendarDate(epochMsToInstant(nowMs));
}

export type DueDateState = "none" | "overdue" | "today" | "scheduled";

export interface DueDateDisplay {
  state: DueDateState;
  /** Visible text; the state is always in words, never color alone. */
  text: string;
}

export const NO_DUE_DATE_LABEL = "No due date";

export function dueDateState(
  dueDate: CalendarDate | null,
  status: TaskStatus,
  today: CalendarDate,
): DueDateState {
  if (dueDate === null) return "none";
  if (isTerminalTaskStatus(status)) return "scheduled";
  if (dueDate < today) return "overdue";
  if (dueDate === today) return "today";
  return "scheduled";
}

export function dueDateDisplay(
  dueDate: CalendarDate | null,
  status: TaskStatus,
  today: CalendarDate,
  options?: { omitDuePrefix?: boolean },
): DueDateDisplay {
  const state = dueDateState(dueDate, status, today);
  if (dueDate === null) return { state, text: NO_DUE_DATE_LABEL };
  const date = formatCalendarDate(dueDate);
  const omitPrefix = options?.omitDuePrefix === true;
  switch (state) {
    case "overdue":
      return { state, text: `Overdue · ${date}` };
    case "today":
      return { state, text: omitPrefix ? `Today · ${date}` : `Due today · ${date}` };
    default:
      return { state, text: omitPrefix ? date : `Due ${date}` };
  }
}
