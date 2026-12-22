import type { TaskStatus } from "@dotteam/shared";
import type { TaskDetail, TaskListItem } from "@dotteam/shared/contracts/tasks";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { taskStatusLabel } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useTask } from "../../api/tasks";
import { moveTargets, type MoveActor } from "./task-moves";

// "Move to" (`ui.project-tasks`, `B02-L2-11`): the keyboard and touch path
// for every status move, on list rows, mobile cards and board cards. Opening
// it reloads the task, so the targets follow its current `allowedActions`
// and version (nothing is offered from an older copy).
// A target the member cannot use stays in the menu, focusable but disabled
// (`aria-disabled`, WAI-ARIA APG menu pattern), with its reason as text.

function MoveMenuItems({
  taskId,
  openedAt,
  actor,
  projectLifecycle,
  onSelect,
}: {
  taskId: string;
  /** When the menu opened: only a task loaded since then is offered. */
  openedAt: number;
  actor: MoveActor;
  projectLifecycle: string | undefined;
  onSelect: (task: TaskDetail, to: TaskStatus) => void;
}) {
  const query = useTask(taskId);
  const loaded = query.data !== undefined && query.dataUpdatedAt >= openedAt;
  // Keyboard focus that sat on "Loading moves…" moves to the first target once loaded.
  const loadingFocused = useRef(false);
  const firstTarget = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (loaded && loadingFocused.current) {
      loadingFocused.current = false;
      firstTarget.current?.focus();
    }
  }, [loaded]);
  if (!loaded) {
    const failed = query.isError && query.errorUpdatedAt >= openedAt;
    return (
      <DropdownMenuItem
        aria-disabled="true"
        data-move-loading=""
        onFocus={() => {
          loadingFocused.current = true;
        }}
        onSelect={(event) => event.preventDefault()}
        className="text-text-secondary"
      >
        {failed ? "The moves could not be loaded. Close and try again." : "Loading moves…"}
      </DropdownMenuItem>
    );
  }
  const task = query.data;
  return moveTargets(task, actor, projectLifecycle).map((target, index) =>
    target.kind === "disabled" ? (
      <DropdownMenuItem
        key={target.to}
        ref={index === 0 ? firstTarget : undefined}
        aria-disabled="true"
        data-move-target={target.to}
        data-move-kind="disabled"
        onSelect={(event) => event.preventDefault()}
        className="flex-col items-start gap-0.5 py-2"
      >
        <span className="text-text-muted">{taskStatusLabel(target.to)}</span>
        <span className="max-w-64 text-xs text-text-secondary">{target.reason}</span>
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem
        key={target.to}
        ref={index === 0 ? firstTarget : undefined}
        data-move-target={target.to}
        data-move-kind={target.kind}
        onSelect={() => onSelect(task, target.to)}
        className="flex-col items-start gap-0.5 py-2"
      >
        <span className="font-medium text-foreground">{taskStatusLabel(target.to)}</span>
        <span className="text-xs text-text-secondary">
          {target.action.label}
          {target.kind === "dialog" ? "…" : ""}
        </span>
      </DropdownMenuItem>
    ),
  );
}

export function MoveToMenu({
  task,
  actor,
  projectLifecycle,
  busy,
  onMove,
  className,
}: {
  task: Pick<TaskListItem, "id" | "title">;
  actor: MoveActor;
  projectLifecycle: string | undefined;
  /** A move of this task is being checked or sent. */
  busy: boolean;
  onMove: (task: TaskDetail, to: TaskStatus, trigger: HTMLElement | null) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = useRef<{ task: TaskDetail; to: TaskStatus } | null>(null);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) setOpenedAt(Date.now());
        setOpen(next);
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          data-move-menu={task.id}
          aria-label={`${busy ? "Moving…" : "Move to"}: ${task.title}`}
          disabled={busy}
          // A row opens the task on click; the menu must not.
          onClick={(event) => event.stopPropagation()}
          className={cn("h-11 font-normal md:h-8", className)}
        >
          {busy ? "Moving…" : "Move to"}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-72 max-w-[calc(100vw-2rem)]"
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={() => {
          // The menu has returned focus to its trigger; a dialog may take it now.
          const selection = chosen.current;
          chosen.current = null;
          if (selection !== null) onMove(selection.task, selection.to, trigger.current);
        }}
      >
        <DropdownMenuLabel className="text-xs font-medium text-text-secondary">Move to</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {open ? (
          <MoveMenuItems
            taskId={task.id}
            openedAt={openedAt}
            actor={actor}
            projectLifecycle={projectLifecycle}
            onSelect={(fresh, to) => {
              chosen.current = { task: fresh, to };
            }}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
