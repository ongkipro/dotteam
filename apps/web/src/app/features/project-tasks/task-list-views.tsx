import type { CalendarDate } from "@dotteam/shared";
import type { TaskListItem } from "@dotteam/shared/contracts/tasks";
import { createColumnHelper } from "@tanstack/react-table";
import { createContext, useContext, type ReactNode } from "react";
import { DataTable } from "@/components/data-table/data-table";
import { DueDate } from "@/components/execution/due-date";
import { TaskCard } from "@/components/execution/task-card";
import { BlockedLabel, PriorityLabel, TaskAssigneeLabel, TaskStatusLabel } from "@/components/execution/task-labels";
import { TaskTitle } from "@/components/execution/task-row";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../lib/format";

// Project task list (`ui.project-tasks`): the shared `DataTable` from 768 px
// (Title, Status, Priority, Assignee, Due, Updated, then the row's "Move to")
// and the kit `TaskCard` below, each with its status actions. A row or card
// opens the task in `TaskDetailSheet` (`?task=`); the title button is the
// keyboard target and gets focus back when the sheet closes.

/** Renders the "Move to" menu of one task. */
export type RenderMoveMenu = (task: TaskListItem) => ReactNode;

/** Card wrapper: one white bordered card around the kit card and its actions. */
export const CARD_FRAME = "flex min-w-0 flex-col rounded-lg border border-border bg-background";

/** The kit card inside `CARD_FRAME`, which owns the border. */
export const FRAMED_CARD = "rounded-none border-0 bg-transparent pb-2";

const column = createColumnHelper<TaskListItem>();

function UpdatedText({ value }: { value: string }) {
  const text = formatWibInstant(value);
  const split = text.lastIndexOf(", ");
  return (
    <time dateTime={value} className="whitespace-normal text-text-secondary tabular-nums">
      {split < 0 ? (
        text
      ) : (
        <>
          <span className="whitespace-nowrap">{text.slice(0, split + 1)}</span>{" "}
          <span className="whitespace-nowrap">{text.slice(split + 2)}</span>
        </>
      )}
    </time>
  );
}

/**
 * What the table cells read besides their row. The columns are module
 * constants (a new cell function per render would remount every cell and
 * lose the focus a closing sheet returns to the title button).
 */
const TaskTableContext = createContext<{ today: CalendarDate; renderMoveMenu: RenderMoveMenu } | null>(null);

function useTaskTableContext() {
  const context = useContext(TaskTableContext);
  if (context === null) throw new Error("TaskTable cells need TaskTableContext.");
  return context;
}

function DueCell({ task }: { task: TaskListItem }) {
  const { today } = useTaskTableContext();
  // The kit chip never wraps (TASK-077); under the "Due" column omit the
  // redundant "Due" word and let overdue/today chips sit on at most two lines.
  return <DueDate dueDate={task.dueDate} status={task.status} today={today} omitDuePrefix className="whitespace-normal" />;
}

function MoveCell({ task }: { task: TaskListItem }) {
  const { renderMoveMenu } = useTaskTableContext();
  // The 32 px button takes one 20 px text line, so its label sits on the row's
  // first line; the cell's 10 px padding leaves room for its focus ring.
  return <div className="-my-1.5 flex justify-end">{renderMoveMenu(task)}</div>;
}

const TASK_COLUMNS = [
  column.accessor("title", {
    id: "title",
    header: "Title",
    cell: (info) => (
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <TaskTitle task={info.row.original} onOpen={() => undefined} className="line-clamp-2 min-w-0" />
        {info.row.original.blocked ? <BlockedLabel className="text-sm" /> : null}
      </div>
    ),
    // `TableCell` is `whitespace-nowrap`; the title wraps to its two-line clamp.
    meta: { headClassName: "px-2.5 lg:px-3", cellClassName: "whitespace-normal align-top px-2.5 lg:px-3" },
  }),
  column.accessor("status", {
    id: "status",
    header: "Status",
    cell: (info) => <TaskStatusLabel status={info.getValue()} className="flex w-fit" />,
    meta: { headClassName: "w-[15.5%] px-2 lg:w-[11%] lg:px-3", cellClassName: "align-top px-2 lg:px-3" },
  }),
  column.accessor("priority", {
    id: "priority",
    header: "Priority",
    cell: (info) => <PriorityLabel priority={info.getValue()} className="flex w-fit" />,
    meta: { headClassName: "w-[17%] px-2 lg:w-[11.5%] lg:px-3", cellClassName: "align-top px-2 lg:px-3" },
  }),
  column.display({
    id: "assignee",
    header: "Assignee",
    cell: (info) => <TaskAssigneeLabel task={info.row.original} wrapName className="max-w-full" />,
    meta: { headClassName: "w-[19%] px-2 lg:w-[17.5%] lg:px-3", cellClassName: "whitespace-normal align-top px-2 lg:px-3" },
  }),
  column.accessor("dueDate", {
    id: "dueDate",
    header: "Due",
    cell: (info) => <DueCell task={info.row.original} />,
    meta: { headClassName: "w-[16.5%] px-2 lg:w-[13%] lg:px-3", cellClassName: "whitespace-normal align-top px-2 lg:px-3" },
  }),
  column.accessor("updatedAt", {
    id: "updatedAt",
    header: "Updated",
    cell: (info) => <UpdatedText value={info.getValue()} />,
    meta: { headClassName: "lg:w-[12.5%] lg:px-3", cellClassName: "align-top lg:px-3" },
  }),
  column.display({
    id: "move",
    header: () => <span className="sr-only">Actions</span>,
    cell: (info) => <MoveCell task={info.row.original} />,
    meta: { headClassName: "w-[7.5rem] px-2.5 lg:w-[8.5rem] lg:px-3", cellClassName: "align-top px-2.5 lg:px-3" },
  }),
];

export function TaskTable({
  tasks,
  today,
  compact,
  selectedId,
  onOpen,
  renderMoveMenu,
}: {
  tasks: TaskListItem[];
  today: CalendarDate;
  /** 768–1023 px: the Updated column is left out. */
  compact: boolean;
  selectedId: string | undefined;
  onOpen: (task: TaskListItem, trigger: HTMLElement | null) => void;
  renderMoveMenu: RenderMoveMenu;
}) {
  return (
    <TaskTableContext.Provider value={{ today, renderMoveMenu }}>
      <DataTable
        label="Tasks"
        columns={TASK_COLUMNS}
        data={tasks}
        getRowId={(task) => task.id}
        columnVisibility={compact ? { updatedAt: false } : undefined}
        selectedRowId={selectedId ?? null}
        onRowClick={(task, row) => onOpen(task, row.querySelector<HTMLElement>("[data-peek-trigger]"))}
      />
    </TaskTableContext.Provider>
  );
}

/** Below 768 px: kit cards with their "Move to" status action. */
export function TaskCardList({
  tasks,
  today,
  onOpen,
  renderMoveMenu,
}: {
  tasks: TaskListItem[];
  today: CalendarDate;
  onOpen: (task: TaskListItem, trigger: HTMLElement | null) => void;
  renderMoveMenu: RenderMoveMenu;
}) {
  return (
    <ul aria-label="Tasks" className="flex flex-col gap-3">
      {tasks.map((task) => (
        <li key={task.id} data-task-item={task.id} className={CARD_FRAME}>
          <TaskCard task={task} today={today} onOpen={(item, trigger) => onOpen(item, trigger)} className={FRAMED_CARD} />
          <div className={cn("flex justify-end px-3 pb-3")}>{renderMoveMenu(task)}</div>
        </li>
      ))}
    </ul>
  );
}
