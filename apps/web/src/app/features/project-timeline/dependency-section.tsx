import type { ProjectDependencyItem, TaskDependencyTask } from "@dotteam/shared/contracts/tasks";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCreateTaskDependency, useDeleteTaskDependency, useProjectDependencies, useProjectTasks } from "../../api/tasks";
import { newTimelineIdempotencyKey, timelineWriteError, type TimelineWriteError } from "./timeline-logic";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  focusTriggerOr,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TimelineDialog,
  useDialogSession,
  WriteErrorAlert,
} from "./timeline-dialog";

// Finish-to-start dependencies of the Timeline tab (`ui.project-timeline`,
// TASK-089, `B03-L2-06`, AC-03): every link of the project, oldest first, as
// "predecessor → successor" with both statuses. A leader adds a link (a self
// link, a duplicate or a cycle is refused `422` inline at the predecessor)
// and removes one the server allows (`allowedActions.remove`); others only read.

const FORBIDDEN_MESSAGE = "Only a Director, a CTO or the owner can change dependencies.";

function TaskReference({ task }: { task: TaskDependencyTask }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <Link
        to="/app/tasks/$taskId"
        params={{ taskId: task.id }}
        className="inline-flex min-h-6 min-w-0 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        {task.title}
      </Link>
      <TaskStatusLabel status={task.status} />
    </span>
  );
}

function DependencyRow({
  item,
  onRemove,
}: {
  item: ProjectDependencyItem;
  onRemove: (item: ProjectDependencyItem, trigger: HTMLButtonElement) => void;
}) {
  return (
    <li
      data-dependency-id={item.id}
      data-predecessor={item.predecessor.id}
      data-successor={item.successor.id}
      className="flex flex-col gap-2 px-4 py-3 text-sm md:flex-row md:items-center md:justify-between"
    >
      <div className="grid min-w-0 flex-1 gap-1 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-center md:gap-3">
        <TaskReference task={item.predecessor} />
        <span className="inline-flex items-center gap-1.5 text-text-secondary">
          <ArrowRight aria-hidden="true" className="size-4 max-md:rotate-90" />
          must finish before
        </span>
        <TaskReference task={item.successor} />
      </div>
      {item.allowedActions.remove ? (
        <Button type="button" variant="outline" className="h-11 self-start md:h-9 md:self-center" onClick={(event) => onRemove(item, event.currentTarget)}>
          <Trash2 aria-hidden="true" />
          Remove<span className="sr-only"> dependency of {item.successor.title} on {item.predecessor.title}</span>
        </Button>
      ) : null}
    </li>
  );
}

export function DependencySection({ projectId, canAdd }: { projectId: string; canAdd: boolean }) {
  const headingId = useId();
  const dependencies = useProjectDependencies(projectId);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ProjectDependencyItem | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const removeTrigger = useRef<HTMLElement | null>(null);
  const items = dependencies.data?.pages.flatMap((page) => page.items) ?? [];

  let content: ReactNode;
  if (dependencies.isPending) {
    content = <DataState state="loading" label="Loading dependencies…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (dependencies.isError && dependencies.data === undefined) {
    content = (
      <DataState
        state="error"
        title="Dependencies could not be loaded."
        onRetry={() => void dependencies.refetch()}
        retrying={dependencies.isFetching}
        className="py-0"
      />
    );
  } else if (items.length === 0) {
    content = <p className="text-sm text-text-secondary">No dependencies. A task with a predecessor waits until it finishes.</p>;
  } else {
    content = (
      <>
        <ul aria-label="Dependencies" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background">
          {items.map((item) => (
            <DependencyRow
              key={item.id}
              item={item}
              onRemove={(next, trigger) => {
                removeTrigger.current = trigger;
                setRemoving(next);
              }}
            />
          ))}
        </ul>
        {dependencies.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start md:h-9"
            disabled={dependencies.isFetchingNextPage}
            onClick={() => void dependencies.fetchNextPage()}
          >
            {dependencies.isFetchingNextPage ? "Loading more…" : "Load more dependencies"}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} data-timeline-section="dependencies" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={heading} id={headingId} tabIndex={-1} className="text-lg leading-6 font-semibold text-foreground outline-none">
          Dependencies
        </h2>
        {canAdd ? (
          <Button ref={addButton} type="button" variant="outline" className="h-11 md:h-9" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            Add dependency
          </Button>
        ) : null}
      </div>
      {content}
      {canAdd ? (
        <TimelineDialog
          open={adding}
          onOpenChange={setAdding}
          slot="add-dependency"
          returnFocus={() => focusTriggerOr(addButton.current, heading.current)}
          title="Add dependency"
          description="The waiting task cannot start until the task it depends on is done."
        >
          <AddDependencyForm projectId={projectId} onAdded={() => setAdding(false)} />
        </TimelineDialog>
      ) : null}
      {removing !== null ? (
        <TimelineDialog
          open
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          slot="remove-dependency"
          returnFocus={() => focusTriggerOr(removeTrigger.current, heading.current)}
          title="Remove dependency"
          description="The waiting task no longer waits for this predecessor. Both tasks stay as they are."
        >
          <RemoveDependencyForm item={removing} reload={() => dependencies.refetch()} onRemoved={() => setRemoving(null)} />
        </TimelineDialog>
      ) : null}
    </section>
  );
}

function AddDependencyForm({ projectId, onAdded }: { projectId: string; onAdded: () => void }) {
  const ids = useId();
  const tasks = useProjectTasks(projectId, {});
  const create = useCreateTaskDependency();
  const [idempotencyKey, setIdempotencyKey] = useState(() => newTimelineIdempotencyKey("dependency-add"));
  const [successorId, setSuccessorId] = useState("");
  const [predecessorId, setPredecessorId] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"successor" | "predecessorTaskId", string>>>({});
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const options = (tasks.data?.pages.flatMap((page) => page.items) ?? []).filter((task) => task.status !== "canceled");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    setError(null);
    setReloaded(false);
    const successor = options.find((task) => task.id === successorId);
    const local: typeof fieldErrors = {};
    if (successor === undefined) local.successor = "Choose the task that waits.";
    if (predecessorId === "") local.predecessorTaskId = "Choose the task it depends on.";
    else if (predecessorId === successorId) local.predecessorTaskId = "A task cannot depend on itself.";
    setFieldErrors(local);
    if (successor === undefined || Object.keys(local).length > 0) return;
    try {
      await create.mutateAsync({
        taskId: successor.id,
        input: { predecessorTaskId: predecessorId, expectedVersion: successor.version },
        idempotencyKey,
      });
    } catch (caught) {
      const next = timelineWriteError(caught, FORBIDDEN_MESSAGE);
      if (next.kind === "conflict") {
        await tasks.refetch();
        setIdempotencyKey(newTimelineIdempotencyKey("dependency-add"));
        setReloaded(true);
      } else if (next.kind === "fields") {
        setFieldErrors({ predecessorTaskId: next.fields.predecessorTaskId ?? next.message });
      } else {
        setError(next);
      }
      return;
    }
    toast.success("Dependency added.");
    onAdded();
  }

  if (tasks.isPending) {
    return <DataState state="loading" label="Loading project tasks…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  }
  if (tasks.isError && tasks.data === undefined) {
    return (
      <DataState state="error" title="Project tasks could not be loaded." onRetry={() => void tasks.refetch()} retrying={tasks.isFetching} className="py-0" />
    );
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${ids}-successor`}>Task that waits</Label>
          <Select
            value={successorId}
            disabled={create.isPending}
            onValueChange={(value) => {
              setSuccessorId(value);
              setFieldErrors((current) => ({ ...current, successor: undefined }));
            }}
          >
            <SelectTrigger
              id={`${ids}-successor`}
              className="w-full min-w-0"
              aria-invalid={fieldErrors.successor ? true : undefined}
              aria-describedby={fieldErrors.successor ? `${ids}-successor-error` : undefined}
            >
              <SelectValue placeholder="Choose a task" />
            </SelectTrigger>
            <SelectContent>
              {options.map((task) => (
                <SelectItem key={task.id} value={task.id}>
                  {task.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id={`${ids}-successor-error`} message={fieldErrors.successor} />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={`${ids}-predecessor`}>Depends on (must finish first)</Label>
          <Select
            value={predecessorId}
            disabled={create.isPending}
            onValueChange={(value) => {
              setPredecessorId(value);
              setFieldErrors((current) => ({ ...current, predecessorTaskId: undefined }));
            }}
          >
            <SelectTrigger
              id={`${ids}-predecessor`}
              className="w-full min-w-0"
              aria-invalid={fieldErrors.predecessorTaskId ? true : undefined}
              aria-describedby={fieldErrors.predecessorTaskId ? `${ids}-predecessor-error` : undefined}
            >
              <SelectValue placeholder="Choose a task" />
            </SelectTrigger>
            <SelectContent>
              {options
                .filter((task) => task.id !== successorId)
                .map((task) => (
                  <SelectItem key={task.id} value={task.id}>
                    {task.title}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <FieldError id={`${ids}-predecessor-error`} message={fieldErrors.predecessorTaskId} />
        </div>
        {tasks.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            className={`${DIALOG_BUTTON} self-start`}
            disabled={tasks.isFetchingNextPage}
            onClick={() => void tasks.fetchNextPage()}
          >
            {tasks.isFetchingNextPage ? "Loading more…" : "Load more tasks"}
          </Button>
        ) : null}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned data-slot="timeline-dialog-pinned">
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={create.isPending}>
            {create.isPending ? "Adding…" : "Add dependency"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}

function RemoveDependencyForm({
  item,
  reload,
  onRemoved,
}: {
  item: ProjectDependencyItem;
  reload: () => Promise<{ data?: { pages: { items: ProjectDependencyItem[] }[] } }>;
  onRemoved: () => void;
}) {
  const remove = useDeleteTaskDependency();
  const { session, restart } = useDialogSession("dependency-remove", item.successor.version);
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (remove.isPending) return;
    setError(null);
    setReloaded(false);
    try {
      await remove.mutateAsync({
        taskId: item.successor.id,
        dependencyId: item.id,
        input: { expectedVersion: session.expectedVersion },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = timelineWriteError(caught, FORBIDDEN_MESSAGE);
      if (next.kind === "conflict") {
        const fresh = (await reload()).data?.pages.flatMap((page) => page.items).find((candidate) => candidate.id === item.id);
        restart(fresh?.successor.version ?? item.successor.version);
        setReloaded(true);
      } else {
        setError(next);
      }
      return;
    }
    toast.success("Dependency removed.");
    onRemoved();
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-4">
        <p className="break-words text-foreground [overflow-wrap:anywhere]">
          <span className="font-medium">{item.successor.title}</span> will no longer wait for{" "}
          <span className="font-medium">{item.predecessor.title}</span>.
        </p>
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned data-slot="timeline-dialog-pinned">
        <WriteErrorAlert error={error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" variant="destructive" className={DIALOG_BUTTON} disabled={remove.isPending}>
            {remove.isPending ? "Removing…" : "Remove dependency"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
