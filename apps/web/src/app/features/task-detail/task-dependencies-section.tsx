import type { TaskDependencyLink, TaskDetail } from "@dotteam/shared/contracts/tasks";
import { Link } from "@tanstack/react-router";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useCreateTaskDependency, useDeleteTaskDependency, useProjectTasks } from "../../api/tasks";
import { TaskCommandDialog, TOUCH_BUTTON } from "./task-command-dialog";
import { dependencyCandidates, isDependencyComplete } from "./task-detail-model";

// UI-06 dependencies (`ui.task-detail`, TASK-091, TASK-083, `B03-L2-06`):
// finish-to-start links seen from this task. "Must finish first" lists the
// predecessors with their status and whether each is finished (a canceled
// predecessor counts as finished, `B03-L2-06a`); "Waiting on this task" lists
// the successors. Add and Remove render only with
// `allowedActions.manageDependencies` (leaders); Staff only read. Every write
// goes through `TaskCommandDialog` (one idempotency key per opening, `409`
// reload); a self link, duplicate or cycle is refused `422` and shown inline
// at the chosen task. The section's `h3` sits under the Blockers `h2`.

type DependencyRole = "predecessor" | "successor";
type OpenDependencyDialog = { kind: "add" } | { kind: "remove"; role: DependencyRole; dependencyId: string } | null;

function DependencyRow({
  link,
  role,
  canRemove,
  onRemove,
}: {
  link: TaskDependencyLink;
  role: DependencyRole;
  canRemove: boolean;
  onRemove: (trigger: HTMLButtonElement) => void;
}) {
  const finished = isDependencyComplete(link.task);
  return (
    <li
      data-dependency-id={link.dependencyId}
      data-dependency-task={link.task.id}
      className="flex flex-col gap-2 p-3 text-sm md:flex-row md:items-center md:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          to="/app/tasks/$taskId"
          params={{ taskId: link.task.id }}
          className="inline-flex min-h-6 min-w-0 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {link.task.title}
        </Link>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <TaskStatusLabel status={link.task.status} />
          {role === "predecessor" ? (
            <span
              data-dependency-finished={finished ? "finished" : "waiting"}
              className={cn("font-medium", finished ? "text-text-secondary" : "text-warning-text")}
            >
              {finished ? "Finished" : "Not finished"}
            </span>
          ) : null}
        </span>
      </div>
      {canRemove ? (
        <Button
          type="button"
          variant="outline"
          className={cn(TOUCH_BUTTON, "self-start md:self-center")}
          data-dependency-action="remove"
          onClick={(event) => onRemove(event.currentTarget)}
        >
          <Trash2 aria-hidden="true" />
          Remove<span className="sr-only"> dependency on {link.task.title}</span>
        </Button>
      ) : null}
    </li>
  );
}

function DependencyList({
  label,
  role,
  links,
  canRemove,
  onRemove,
}: {
  label: string;
  role: DependencyRole;
  links: readonly TaskDependencyLink[];
  canRemove: boolean;
  onRemove: (link: TaskDependencyLink, trigger: HTMLButtonElement) => void;
}) {
  const labelId = useId();
  if (links.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p id={labelId} className="text-xs font-medium text-text-secondary">
        {label}
      </p>
      <ul
        aria-labelledby={labelId}
        data-dependency-list={role === "predecessor" ? "predecessors" : "successors"}
        className="flex flex-col divide-y divide-border rounded-md border border-border"
      >
        {links.map((link) => (
          <DependencyRow
            key={link.dependencyId}
            link={link}
            role={role}
            canRemove={canRemove}
            onRemove={(trigger) => onRemove(link, trigger)}
          />
        ))}
      </ul>
    </div>
  );
}

export function TaskDependenciesSection({
  task,
  focusFallback,
}: {
  task: TaskDetail;
  /** Takes focus when the control that opened a dialog is gone. */
  focusFallback: () => void;
}) {
  const canManage = task.allowedActions.manageDependencies;
  const [dialog, setDialog] = useState<OpenDependencyDialog>(null);
  /** The last remove dialog opened; kept mounted while it closes. */
  const [lastRemove, setLastRemove] = useState<Extract<OpenDependencyDialog, { kind: "remove" }> | null>(null);
  /** Increments on each opening, so every opening is a fresh form. */
  const [dialogSession, setDialogSession] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const headingId = `${task.id}-dependencies`;
  const count = task.predecessors.length + task.successors.length;

  function open(next: Exclude<OpenDependencyDialog, null>, trigger: HTMLElement) {
    triggerRef.current = trigger;
    setDialogSession((session) => session + 1);
    if (next.kind === "remove") setLastRemove(next);
    setDialog(next);
  }

  function returnFocus() {
    const trigger = triggerRef.current;
    if (trigger?.isConnected) trigger.focus();
    else if (headingRef.current) headingRef.current.focus();
    else focusFallback();
  }

  const closeDialog = (isOpen: boolean) => {
    if (!isOpen) setDialog(null);
  };

  return (
    <section aria-labelledby={headingId} data-task-section="dependencies" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          Dependencies{" "}
          {count > 0 ? (
            <span data-dependency-counts="" className="text-sm font-normal text-text-secondary">
              {task.predecessors.length} {task.predecessors.length === 1 ? "predecessor" : "predecessors"} ·{" "}
              {task.successors.length} waiting on it
            </span>
          ) : null}
        </h3>
        {canManage ? (
          <Button
            type="button"
            variant="outline"
            className={TOUCH_BUTTON}
            data-dependency-action="add"
            onClick={(event) => open({ kind: "add" }, event.currentTarget)}
          >
            <Plus aria-hidden="true" />
            Add predecessor
          </Button>
        ) : null}
      </div>
      {count === 0 ? (
        <p data-dependencies-empty="" className="text-sm text-text-secondary">
          No dependencies.
        </p>
      ) : null}
      <DependencyList
        label="Must finish first"
        role="predecessor"
        links={task.predecessors}
        canRemove={canManage}
        onRemove={(link, trigger) => open({ kind: "remove", role: "predecessor", dependencyId: link.dependencyId }, trigger)}
      />
      <DependencyList
        label="Waiting on this task"
        role="successor"
        links={task.successors}
        canRemove={canManage}
        onRemove={(link, trigger) => open({ kind: "remove", role: "successor", dependencyId: link.dependencyId }, trigger)}
      />

      {canManage ? (
        <AddPredecessorDialog
          key={`add-${dialogSession}`}
          task={task}
          open={dialog?.kind === "add"}
          onOpenChange={closeDialog}
          returnFocus={returnFocus}
        />
      ) : null}
      {lastRemove !== null ? (
        <RemoveDependencyDialog
          key={`remove-${dialogSession}`}
          task={task}
          role={lastRemove.role}
          dependencyId={lastRemove.dependencyId}
          open={dialog?.kind === "remove"}
          onOpenChange={closeDialog}
          returnFocus={returnFocus}
        />
      ) : null}
    </section>
  );
}

/** Every task of the project, all pages followed (the choice of a predecessor). */
function useAllProjectTasks(projectId: string, enabled: boolean) {
  // lazy: follows every page of the project task list (fine for the seed's scale); upgrade = a task search picker.
  const tasks = useProjectTasks(projectId, {});
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = tasks;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [enabled, hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return tasks;
}

function AddPredecessorDialog({
  task,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const create = useCreateTaskDependency();
  const projectTasks = useAllProjectTasks(task.projectId, open);
  const [predecessorId, setPredecessorId] = useState("");
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const selectId = useId();
  const errorId = useId();
  const rows = projectTasks.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <TaskCommandDialog
      name="add-dependency"
      task={task}
      open={open}
      onOpenChange={onOpenChange}
      title="Add predecessor"
      description="This task cannot start until the chosen task is done. A link that would close a loop is refused."
      submitLabel="Add predecessor"
      pendingLabel="Adding…"
      returnFocus={returnFocus}
      fieldNames={["predecessorTaskId"]}
      blockedReason={(current) =>
        current.allowedActions.manageDependencies ? null : "You can no longer change this task's dependencies."
      }
      validate={() => {
        if (predecessorId === "") {
          setChoiceError("Choose the task that must finish first.");
          return false;
        }
        setChoiceError(null);
        return true;
      }}
      run={(session) =>
        create
          .mutateAsync({
            taskId: session.task.id,
            idempotencyKey: session.idempotencyKey,
            input: { predecessorTaskId: predecessorId, expectedVersion: session.task.version },
          })
          .then(() => {
            toast.success("Predecessor added.");
          })
      }
    >
      {({ session, failure, pending }) => {
        const message =
          choiceError ?? (failure?.kind === "field" && failure.field === "predecessorTaskId" ? failure.message : null);
        const candidates = dependencyCandidates(session.task, rows);
        return (
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor={selectId}>Must finish first</Label>
            <Select
              value={predecessorId}
              disabled={pending || projectTasks.isPending}
              onValueChange={(value) => {
                setPredecessorId(value);
                setChoiceError(null);
              }}
            >
              <SelectTrigger
                id={selectId}
                data-dependency-choice=""
                className="h-11 w-full min-w-0 md:h-9"
                aria-invalid={message !== null || undefined}
                aria-describedby={message !== null ? errorId : undefined}
              >
                <SelectValue placeholder={projectTasks.isPending ? "Loading project tasks…" : "Choose a task"} />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {projectTasks.isError && rows.length === 0 ? (
              <p role="alert" className="text-sm text-danger-text">
                Project tasks could not be loaded. Close the dialog and try again.
              </p>
            ) : null}
            {message !== null ? (
              <p id={errorId} data-dependency-error="" className="text-sm text-danger-text">
                {message}
              </p>
            ) : null}
          </div>
        );
      }}
    </TaskCommandDialog>
  );
}

function RemoveDependencyDialog({
  task,
  role,
  dependencyId,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  role: DependencyRole;
  dependencyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const remove = useDeleteTaskDependency();
  const linkOf = (current: TaskDetail) =>
    (role === "predecessor" ? current.predecessors : current.successors).find((link) => link.dependencyId === dependencyId);
  // The link as this dialog opened it; kept for the wording while the dialog closes.
  const [opened] = useState(() => linkOf(task));

  return (
    <TaskCommandDialog
      name="remove-dependency"
      task={task}
      open={open}
      onOpenChange={onOpenChange}
      title="Remove this dependency?"
      description="Both tasks stay as they are; only the link is removed."
      submitLabel="Remove dependency"
      pendingLabel="Removing…"
      destructive
      returnFocus={returnFocus}
      blockedReason={(current) => {
        if (!current.allowedActions.manageDependencies) return "You can no longer change this task's dependencies.";
        return linkOf(current) === undefined ? "This dependency was already removed." : null;
      }}
      run={(session) => {
        const link = linkOf(session.task);
        if (link === undefined) return Promise.resolve();
        // The link belongs to its successor: this task, or the waiting task at the other end.
        const successor =
          role === "predecessor"
            ? { id: session.task.id, version: session.task.version }
            : { id: link.task.id, version: link.task.version };
        return remove
          .mutateAsync({
            taskId: successor.id,
            dependencyId,
            idempotencyKey: session.idempotencyKey,
            input: { expectedVersion: successor.version },
          })
          .then(() => {
            toast.success("Dependency removed.");
          });
      }}
    >
      {() =>
        opened === undefined ? null : (
          <p className="text-sm break-words text-foreground [overflow-wrap:anywhere]">
            {role === "predecessor" ? (
              <>
                This task will no longer wait for <span className="font-medium">{opened.task.title}</span>.
              </>
            ) : (
              <>
                <span className="font-medium">{opened.task.title}</span> will no longer wait for this task.
              </>
            )}
          </p>
        )
      }
    </TaskCommandDialog>
  );
}
