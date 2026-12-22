import type { CalendarDate, TaskStatus } from "@dotteam/shared";
import { CalendarClock, CalendarX2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { dueDateDisplay } from "./logic/due-date";

// Task due date (`ui.execution-kit`): a WIB calendar day compared with
// `today` in WIB (`wibToday()` in `logic/due-date.ts`); "Overdue" and
// "Due today" are words, the icon and color only repeat them. `done` and
// `canceled` tasks show their date plainly. A dated chip never wraps: the
// year stays on the line of its month and day (TASK-077).

export function DueDate({
  dueDate,
  status,
  today,
  className,
}: {
  dueDate: CalendarDate | null;
  status: TaskStatus;
  /** Today's WIB date, e.g. from `wibToday()`, computed once per list. */
  today: CalendarDate;
  className?: string;
}) {
  const display = dueDateDisplay(dueDate, status, today);
  if (dueDate === null) {
    return (
      <span data-slot="task-due-date" data-due-state={display.state} className={cn("text-text-muted", className)}>
        {display.text}
      </span>
    );
  }
  const Icon = display.state === "overdue" ? CalendarX2 : CalendarClock;
  return (
    <span
      data-slot="task-due-date"
      data-due-state={display.state}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums",
        display.state === "overdue"
          ? "font-medium text-danger-text"
          : display.state === "today"
            ? "font-medium text-warning-text"
            : "text-text-secondary",
        className,
      )}
    >
      {display.state === "scheduled" ? null : <Icon aria-hidden="true" className="size-4 shrink-0" />}
      <time dateTime={dueDate}>{display.text}</time>
    </span>
  );
}
