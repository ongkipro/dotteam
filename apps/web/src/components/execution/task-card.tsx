import type { CalendarDate } from "@dotteam/shared";
import { cn } from "@/lib/utils";
import { DueDate } from "./due-date";
import { BlockedLabel, PriorityLabel, TaskAssigneeLabel, TaskStatusLabel } from "./task-labels";
import { TaskTitle, type TaskOpenProps, type TaskSummary } from "./task-row";

// One task as a white card (`ui.execution-kit`, docs/spec/03 §Kanban): title,
// Blocked flag, status dot, priority icon, assignee (or Unassigned / Needs
// reassignment) and deadline. 8 px radius, thin neutral border, no colored
// background and no shadow (shadows are for overlays only).

export function TaskCard<Task extends TaskSummary>({
  task,
  today,
  onOpen,
  className,
}: TaskOpenProps<Task> & {
  task: Task;
  /** Today's WIB date (`wibToday()`), computed once per board. */
  today: CalendarDate;
  className?: string;
}) {
  return (
    <article
      data-slot="task-card"
      data-task-id={task.id}
      aria-label={task.title}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-background p-3 text-base md:text-sm",
        className,
      )}
    >
      <TaskTitle task={task} onOpen={onOpen} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <TaskStatusLabel status={task.status} />
        <PriorityLabel priority={task.priority} />
        {task.blocked ? <BlockedLabel /> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <TaskAssigneeLabel task={task} className="max-w-full" />
        <DueDate dueDate={task.dueDate} status={task.status} today={today} />
      </div>
    </article>
  );
}
