import type { CalendarDate, TaskStatus } from "@dotteam/shared";
import type { TaskListItem } from "@dotteam/shared/contracts/tasks";
import { useId, useState, useSyncExternalStore, type DragEvent } from "react";
import { taskStatusLabel } from "@/components/execution/logic/task-labels";
import { TaskCard } from "@/components/execution/task-card";
import { cn } from "@/lib/utils";
import { CARD_FRAME, FRAMED_CARD, type RenderMoveMenu } from "./task-list-views";

// Kanban board (`ui.project-tasks`, docs/spec/03 §Kanban, `B02-L2-11`), from
// 1024 px: one column per status in flow order (Canceled only behind its
// toggle), a muted heading with the count of loaded cards, white cards. Every
// card has "Move to" (keyboard and touch); on a fine pointer a card can also
// be dragged with native HTML drag and dropped on a column, which ends in the
// same transition command. Drag is an extra path, never the only one.

/** MIME type carrying a dragged task id between the card and a column. */
const TASK_DRAG_TYPE = "application/x-dotteam-task";

const FINE_POINTER_QUERY = "(pointer: fine)";

function subscribeFinePointer(onChange: () => void): () => void {
  const query = window.matchMedia(FINE_POINTER_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Native drag is offered only to a mouse or similar fine pointer. */
function useFinePointer(): boolean {
  return useSyncExternalStore(
    subscribeFinePointer,
    () => window.matchMedia(FINE_POINTER_QUERY).matches,
    () => false,
  );
}

function BoardColumn({
  status,
  tasks,
  today,
  draggable,
  dragging,
  findTask,
  onOpen,
  onDropTask,
  onDragStartTask,
  onDragEndTask,
  renderMoveMenu,
}: {
  status: TaskStatus;
  tasks: TaskListItem[];
  today: CalendarDate;
  draggable: boolean;
  /** The task being dragged, if any (for the look only). */
  dragging: TaskListItem | null;
  /** A loaded task by id (the drop reads the dragged id from the drag data). */
  findTask: (taskId: string) => TaskListItem | undefined;
  onOpen: (task: TaskListItem, trigger: HTMLElement | null) => void;
  onDropTask: (task: TaskListItem, to: TaskStatus, trigger: HTMLElement | null) => void;
  onDragStartTask: (task: TaskListItem) => void;
  onDragEndTask: () => void;
  renderMoveMenu: RenderMoveMenu;
}) {
  const headingId = useId();
  const [over, setOver] = useState(false);
  function dragOver(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes(TASK_DRAG_TYPE) || dragging?.status === status) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!over) setOver(true);
  }

  function drop(event: DragEvent<HTMLElement>) {
    setOver(false);
    const task = findTask(event.dataTransfer.getData(TASK_DRAG_TYPE));
    if (task === undefined) return;
    event.preventDefault();
    if (task.status === status) return;
    const trigger = document.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(task.id)}"] [data-peek-trigger]`);
    onDropTask(task, status, trigger);
  }

  return (
    <section
      aria-labelledby={headingId}
      data-board-column={status}
      onDragOver={dragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={drop}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg p-1 outline-offset-2",
        over && "outline-2 outline-dashed outline-brand",
      )}
    >
      <div className="flex items-center gap-2 px-1 text-sm text-text-secondary">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-text-muted" />
        <h2 id={headingId} className="font-medium">
          {taskStatusLabel(status)}
        </h2>
        <span data-column-count="" className="tabular-nums" aria-label={`${tasks.length} loaded`}>
          {tasks.length}
        </span>
      </div>
      {tasks.length === 0 ? (
        <p className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-border px-3 text-center text-sm text-text-muted">
          No tasks
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="flex min-h-24 flex-col gap-3">
          {tasks.map((task) => (
            <li
              key={task.id}
              data-board-card={task.id}
              draggable={draggable}
              onDragStart={(event) => {
                event.dataTransfer.setData(TASK_DRAG_TYPE, task.id);
                event.dataTransfer.effectAllowed = "move";
                // Changing the dragged element inside `dragstart` can cancel the drag.
                setTimeout(() => onDragStartTask(task), 0);
              }}
              onDragEnd={onDragEndTask}
              className={cn(CARD_FRAME, draggable && "cursor-grab", dragging?.id === task.id && "opacity-60")}
            >
              <TaskCard task={task} today={today} onOpen={(item, trigger) => onOpen(item, trigger)} className={FRAMED_CARD} />
              <div className="flex justify-end px-3 pb-3">{renderMoveMenu(task)}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function TaskBoard({
  tasks,
  statuses,
  today,
  onOpen,
  onDropTask,
  renderMoveMenu,
}: {
  tasks: TaskListItem[];
  /** Columns in flow order. */
  statuses: readonly TaskStatus[];
  today: CalendarDate;
  onOpen: (task: TaskListItem, trigger: HTMLElement | null) => void;
  onDropTask: (task: TaskListItem, to: TaskStatus, trigger: HTMLElement | null) => void;
  renderMoveMenu: RenderMoveMenu;
}) {
  const finePointer = useFinePointer();
  const [dragging, setDragging] = useState<TaskListItem | null>(null);
  return (
    // `contain: inline-size` keeps the columns' minimum width from widening
    // the page: more columns than fit scroll inside the board, never the page.
    <div data-slot="task-board" className="w-full overflow-x-auto pb-2 [contain:inline-size]">
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(${statuses.length}, minmax(12rem, 1fr))` }}
      >
        {statuses.map((status) => (
          <BoardColumn
            key={status}
            status={status}
            tasks={tasks.filter((task) => task.status === status)}
            today={today}
            draggable={finePointer}
            dragging={dragging}
            findTask={(taskId) => tasks.find((task) => task.id === taskId)}
            onOpen={onOpen}
            onDropTask={(task, to, trigger) => {
              setDragging(null);
              onDropTask(task, to, trigger);
            }}
            onDragStartTask={setDragging}
            onDragEndTask={() => setDragging(null)}
            renderMoveMenu={renderMoveMenu}
          />
        ))}
      </div>
    </div>
  );
}
