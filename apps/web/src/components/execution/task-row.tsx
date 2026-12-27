import type { CalendarDate } from "@dotteam/shared";
import type { TaskListItem } from "@dotteam/shared/contracts/tasks";
import { cn } from "@/lib/utils";
import { DueDate } from "./due-date";
import { BlockedLabel, PriorityLabel, TaskAssigneeLabel, TaskStatusLabel } from "./task-labels";

// One task as a list row (`ui.execution-kit`): title, Blocked flag, status,
// priority, assignee (or Unassigned / Needs reassignment) and due date. White
// row, no colored background; below `xl` the fields wrap under the title so
// titles always keep the full width without overlapping metadata; from `xl`
// they sit in fixed columns with a 12.5rem due column wide enough for the
// unwrapped `Due today · <date>` chip with its icon. Put it in a list item;
// screens never rebuild these fields locally.

export type TaskSummary = Pick<
  TaskListItem,
  "id" | "title" | "status" | "priority" | "assignee" | "needsReassignment" | "dueDate" | "blocked"
>;

export interface TaskOpenProps<Task extends TaskSummary> {
  /** Opens the task (peek or detail); the clicked title button is passed back for focus return. */
  onOpen?: (task: Task, trigger: HTMLButtonElement) => void;
}

/** The task title: a button when the task can be opened, else text. Long titles wrap. */
export function TaskTitle<Task extends TaskSummary>({
  task,
  onOpen,
  className,
}: TaskOpenProps<Task> & { task: Task; className?: string }) {
  const text = "font-medium break-words text-foreground [overflow-wrap:anywhere]";
  if (onOpen === undefined) {
    return <span className={cn(text, className)}>{task.title}</span>;
  }
  return (
    <button
      type="button"
      data-peek-trigger=""
      onClick={(event) => onOpen(task, event.currentTarget)}
      className={cn(
        text,
        "rounded-sm text-start outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        className,
      )}
    >
      {task.title}
    </button>
  );
}

export function TaskRow<Task extends TaskSummary>({
  task,
  today,
  onOpen,
  className,
}: TaskOpenProps<Task> & {
  task: Task;
  /** Today's WIB date (`wibToday()`), computed once per list. */
  today: CalendarDate;
  className?: string;
}) {
  return (
    <div
      data-slot="task-row"
      data-task-id={task.id}
      className={cn(
        "flex min-h-13 min-w-0 flex-col gap-1 bg-background px-4 py-3 text-base md:min-h-11 md:py-2.5 md:text-sm xl:grid xl:grid-cols-[minmax(0,1fr)_8rem_7rem_11rem_12.5rem] xl:items-center xl:gap-4 xl:py-2",
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <TaskTitle task={task} onOpen={onOpen} />
        {task.blocked ? <BlockedLabel className="text-sm" /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm xl:contents">
        <TaskStatusLabel status={task.status} />
        <PriorityLabel priority={task.priority} />
        <TaskAssigneeLabel task={task} className="max-w-full" />
        <DueDate dueDate={task.dueDate} status={task.status} today={today} />
      </div>
    </div>
  );
}
