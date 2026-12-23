import type { TaskStatus } from "@dotteam/shared";
import type { TaskListItem, TaskPriority } from "@dotteam/shared/contracts/tasks";
import { CircleAlert, OctagonAlert, SignalHigh, SignalLow, SignalMedium, type LucideIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import {
  BLOCKED_LABEL,
  personInitials,
  taskAssigneeDisplay,
  taskPriorityLabel,
  taskStatusLabel,
} from "./logic/task-labels";

// Task labels of the daily-execution kit (`ui.execution-kit`, TASK-067,
// docs/spec/03 §Kanban). Each label is visible text plus a decorative mark:
// a muted status dot, a functional priority icon (`B02-L2-18`, DEC-029 (3):
// never Sparkles, Stars or wand glyphs) and a Blocked icon. No colored
// background; color is never the only signal.

export function TaskStatusLabel({ status, className }: { status: TaskStatus; className?: string }) {
  return (
    <span data-slot="task-status" data-status={status} className={cn("inline-flex items-center gap-1.5 text-text-secondary", className)}>
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-text-muted" />
      {taskStatusLabel(status)}
    </span>
  );
}

const PRIORITY_ICONS: Readonly<Record<TaskPriority, LucideIcon>> = {
  0: CircleAlert,
  1: SignalHigh,
  2: SignalMedium,
  3: SignalLow,
};

export function PriorityLabel({ priority, className }: { priority: TaskPriority; className?: string }) {
  const Icon = PRIORITY_ICONS[priority];
  return (
    <span data-slot="task-priority" data-priority={priority} className={cn("inline-flex items-center gap-1.5 text-text-secondary", className)}>
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", priority === 0 ? "text-danger-text" : "text-text-muted")} />
      {taskPriorityLabel(priority)}
    </span>
  );
}

/** The Blocked flag (an open blocker on an open task); a flag, never a status. */
export function BlockedLabel({ className }: { className?: string }) {
  return (
    <span data-slot="task-blocked" className={cn("inline-flex items-center gap-1.5 font-medium text-danger-text", className)}>
      <OctagonAlert aria-hidden="true" className="size-4 shrink-0" />
      {BLOCKED_LABEL}
    </span>
  );
}

/** Assignee with an initials avatar, "Unassigned", or "Needs reassignment" with the former name. */
export function TaskAssigneeLabel({
  task,
  className,
}: {
  task: Pick<TaskListItem, "assignee" | "needsReassignment">;
  className?: string;
}) {
  const display = taskAssigneeDisplay(task);
  if (display.kind === "assigned") {
    return (
      <span data-slot="task-assignee" className={cn("inline-flex max-w-full min-w-0 items-center gap-2 text-foreground", className)}>
        <Avatar aria-hidden="true" className="size-6">
          <AvatarFallback className="text-xs font-medium text-text-secondary">{personInitials(display.name)}</AvatarFallback>
        </Avatar>
        <span className="min-w-0 truncate" title={display.name}>
          {display.name}
        </span>
      </span>
    );
  }
  if (display.kind === "unassigned") {
    return (
      <span data-slot="task-assignee" data-assignee="unassigned" className={cn("text-text-muted", className)}>
        {display.text}
      </span>
    );
  }
  return (
    <span
      data-slot="task-assignee"
      data-assignee="needs-reassignment"
      className={cn("inline-flex min-w-0 flex-wrap items-baseline gap-x-1 font-medium text-warning-text", className)}
    >
      {display.text}
      {display.formerName === null ? null : (
        <span className="min-w-0 truncate font-normal text-text-secondary" title={display.formerName}>
          · {display.formerName}
        </span>
      )}
    </span>
  );
}
