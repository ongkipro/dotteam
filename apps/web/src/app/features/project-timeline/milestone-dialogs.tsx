import {
  MILESTONE_TASK_CHANGES_MAX,
  type Milestone,
  type MilestoneListResponse,
} from "@dotteam/shared/contracts/milestones";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useUpdateMilestoneTasks, useVerifyMilestone } from "../../api/milestones";
import { useProjectTasks } from "../../api/tasks";
import { isTaskStatus, timelineWriteError, unfinishedRequiredTasks, type TimelineWriteError } from "./timeline-logic";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TimelineDialog,
  useDialogSession,
  WriteErrorAlert,
} from "./timeline-dialog";

// Leader milestone writes of the Timeline tab (`ui.project-timeline`,
// TASK-089, `B03-L2-05`): Verify (`active → verified`, refused `422`
// `MILESTONE_TASKS_INCOMPLETE` inline with the unfinished required tasks) and
// the task-link editor (`PUT .../milestones/:id/tasks`). Both render only from
// `milestone.allowedActions`; the API decides again. Each form scrolls its
// body above the pinned errors and footer; the task lists grow with the
// project, so the task-link footer carries the rule above it.

const VERIFY_FORBIDDEN = "Only a Director, a CTO or the owner in this project's teams can verify a milestone.";
const LINK_FORBIDDEN = "Only a Director, a CTO or the owner in this project's teams can change linked tasks.";

/** Re-reads the plan after a `409`; resolves with the fresh read, if any. */
export type ReloadPlan = () => Promise<MilestoneListResponse | undefined>;

function freshMilestone(plan: MilestoneListResponse | undefined, milestoneId: string): Milestone | undefined {
  return plan?.milestones.find((candidate) => candidate.id === milestoneId);
}

export function VerifyMilestoneDialog({
  projectId,
  milestone,
  open,
  onOpenChange,
  reloadPlan,
  returnFocus,
  onVerified,
}: {
  projectId: string;
  milestone: Milestone;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadPlan: ReloadPlan;
  returnFocus: () => void;
  onVerified: (name: string) => void;
}) {
  return (
    <TimelineDialog
      open={open}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      slot="verify-milestone"
      title="Verify milestone"
      description="A verified milestone counts its full weight in the project progress."
    >
      <VerifyForm
        projectId={projectId}
        milestone={milestone}
        reloadPlan={reloadPlan}
        onVerified={() => {
          onVerified(milestone.name);
          onOpenChange(false);
        }}
      />
    </TimelineDialog>
  );
}

function VerifyForm({
  projectId,
  milestone,
  reloadPlan,
  onVerified,
}: {
  projectId: string;
  milestone: Milestone;
  reloadPlan: ReloadPlan;
  onVerified: () => void;
}) {
  const verify = useVerifyMilestone();
  const { session, restart } = useDialogSession("verify", milestone.version);
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const unfinished = unfinishedRequiredTasks(milestone);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (verify.isPending) return;
    setError(null);
    setReloaded(false);
    try {
      await verify.mutateAsync({
        projectId,
        milestoneId: milestone.id,
        input: { expectedVersion: session.expectedVersion },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = timelineWriteError(caught, VERIFY_FORBIDDEN);
      if (next.kind === "conflict") {
        const fresh = freshMilestone(await reloadPlan(), milestone.id);
        restart(fresh?.version ?? milestone.version);
        setReloaded(true);
      } else {
        // A refusal re-reads the plan too, so the linked task states shown are current.
        if (next.kind === "refused") void reloadPlan();
        setError(next);
      }
      return;
    }
    toast.success(`${milestone.name} verified.`);
    onVerified();
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-4">
        <p className="text-foreground">
          Verify <span className="font-medium">{milestone.name}</span> (weight {milestone.weight})? Every linked required task
          must be done with no open required blocker.
        </p>
        {unfinished.length > 0 ? (
          <div data-slot="verify-unfinished" className="flex flex-col gap-1">
            <span className="font-medium text-foreground">Required tasks not done yet</span>
            <ul className="flex flex-col gap-1 text-text-secondary">
              {unfinished.map((task) => (
                <li key={task.taskId} className="flex flex-wrap items-center gap-x-2">
                  <span className="break-words text-foreground [overflow-wrap:anywhere]">{task.title}</span>
                  {isTaskStatus(task.status) ? <TaskStatusLabel status={task.status} /> : <span>{task.status}</span>}
                </li>
              ))}
            </ul>
          </div>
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
          <Button type="submit" className={DIALOG_BUTTON} disabled={verify.isPending || milestone.status !== "active"}>
            {verify.isPending ? "Verifying…" : "Verify milestone"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}

export function MilestoneTasksDialog({
  projectId,
  milestone,
  linkedElsewhere,
  open,
  onOpenChange,
  reloadPlan,
  returnFocus,
  onSaved,
}: {
  projectId: string;
  milestone: Milestone;
  /** Task ids linked to another milestone of the current baseline (a task belongs to at most one). */
  linkedElsewhere: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadPlan: ReloadPlan;
  returnFocus: () => void;
  onSaved: (name: string) => void;
}) {
  return (
    <TimelineDialog
      open={open}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      slot="milestone-tasks"
      wide
      title="Linked tasks"
      description={`Link project tasks to ${milestone.name}. A required task must be done before the milestone can be verified.`}
    >
      <MilestoneTasksForm
        projectId={projectId}
        milestone={milestone}
        linkedElsewhere={linkedElsewhere}
        reloadPlan={reloadPlan}
        onSaved={() => {
          onSaved(milestone.name);
          onOpenChange(false);
        }}
      />
    </TimelineDialog>
  );
}

interface LinkChoice {
  link: boolean;
  required: boolean;
}

function MilestoneTasksForm({
  projectId,
  milestone,
  linkedElsewhere,
  reloadPlan,
  onSaved,
}: {
  projectId: string;
  milestone: Milestone;
  linkedElsewhere: ReadonlySet<string>;
  reloadPlan: ReloadPlan;
  onSaved: () => void;
}) {
  const ids = useId();
  const update = useUpdateMilestoneTasks();
  const tasks = useProjectTasks(projectId, {});
  const { session, restart } = useDialogSession("milestone-tasks", milestone.version);
  const [unlink, setUnlink] = useState<ReadonlySet<string>>(new Set());
  const [choices, setChoices] = useState<Readonly<Record<string, LinkChoice>>>({});
  const [error, setError] = useState<TimelineWriteError | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const [localMessage, setLocalMessage] = useState<string | null>(null);

  const linkedIds = new Set(milestone.tasks.map((task) => task.taskId));
  const candidates = (tasks.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (task) => task.status !== "canceled" && !linkedIds.has(task.id) && !linkedElsewhere.has(task.id),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (update.isPending) return;
    const add = Object.entries(choices)
      .filter(([, choice]) => choice.link)
      .map(([taskId, choice]) => ({ taskId, required: choice.required }));
    const remove = [...unlink];
    if (add.length + remove.length === 0) {
      setLocalMessage("Link or unlink at least one task.");
      return;
    }
    if (add.length > MILESTONE_TASK_CHANGES_MAX || remove.length > MILESTONE_TASK_CHANGES_MAX) {
      setLocalMessage(`Link or unlink at most ${MILESTONE_TASK_CHANGES_MAX} tasks at once.`);
      return;
    }
    setLocalMessage(null);
    setError(null);
    setReloaded(false);
    try {
      await update.mutateAsync({
        projectId,
        milestoneId: milestone.id,
        input: { expectedVersion: session.expectedVersion, add, remove },
        idempotencyKey: session.idempotencyKey,
      });
    } catch (caught) {
      const next = timelineWriteError(caught, LINK_FORBIDDEN);
      if (next.kind === "conflict") {
        const fresh = freshMilestone(await reloadPlan(), milestone.id);
        restart(fresh?.version ?? milestone.version);
        setUnlink(new Set());
        setChoices({});
        setReloaded(true);
      } else {
        setError(next);
      }
      return;
    }
    toast.success(`Linked tasks of ${milestone.name} saved.`);
    onSaved();
  }

  const fieldMessage =
    localMessage ?? (error?.kind === "fields" ? (Object.values(error.fields)[0] ?? error.message) : null);

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="timeline-dialog-body" className="gap-4">
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 font-medium text-foreground">Linked now</legend>
          {milestone.tasks.length === 0 ? (
            <p className="text-text-secondary">No linked tasks.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {milestone.tasks.map((task, index) => {
                const id = `${ids}-unlink-${index}`;
                return (
                  <li key={task.taskId} data-linked-task={task.taskId} className="flex min-h-11 items-center gap-3 px-3 py-2">
                    <Checkbox
                      id={id}
                      checked={unlink.has(task.taskId)}
                      disabled={update.isPending}
                      onCheckedChange={(value) =>
                        setUnlink((current) => {
                          const next = new Set(current);
                          if (value === true) next.add(task.taskId);
                          else next.delete(task.taskId);
                          return next;
                        })
                      }
                      className="size-6"
                    />
                    <label htmlFor={id} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center md:min-h-0">
                      <span className="break-words text-foreground [overflow-wrap:anywhere]">
                        Unlink {task.title}
                      </span>
                      <span className="text-text-secondary">{task.required ? "Required" : "Optional"}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-2 font-medium text-foreground">Link more tasks</legend>
          {tasks.isPending ? (
            <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-2">
              <span role="status" className="sr-only">
                Loading project tasks…
              </span>
              {[0, 1].map((index) => (
                <Skeleton key={index} aria-hidden="true" className="h-11 w-full animate-none" />
              ))}
            </div>
          ) : tasks.isError && tasks.data === undefined ? (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="font-medium text-foreground">Project tasks could not be loaded.</p>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={() => void tasks.refetch()}>
                Retry
              </Button>
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-text-secondary">No other open task of this project can be linked.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {candidates.map((task, index) => {
                const linkId = `${ids}-link-${index}`;
                const requiredId = `${ids}-required-${index}`;
                const choice = choices[task.id] ?? { link: false, required: true };
                return (
                  <li key={task.id} data-task-candidate={task.id} className="flex flex-col gap-1 px-3 py-2">
                    <div className="flex min-h-11 items-center gap-3">
                      <Checkbox
                        id={linkId}
                        checked={choice.link}
                        disabled={update.isPending}
                        onCheckedChange={(value) =>
                          setChoices((current) => ({ ...current, [task.id]: { ...choice, link: value === true } }))
                        }
                        className="size-6"
                      />
                      <label htmlFor={linkId} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center md:min-h-0">
                        <span className="break-words text-foreground [overflow-wrap:anywhere]">{task.title}</span>
                        <TaskStatusLabel status={task.status} />
                      </label>
                    </div>
                    {choice.link ? (
                      <div className="flex min-h-11 items-center gap-3 ps-9">
                        <Checkbox
                          id={requiredId}
                          checked={choice.required}
                          disabled={update.isPending}
                          onCheckedChange={(value) =>
                            setChoices((current) => ({ ...current, [task.id]: { ...choice, required: value === true } }))
                          }
                          className="size-6"
                        />
                        <label htmlFor={requiredId} className="flex min-h-11 items-center text-text-secondary md:min-h-0">
                          Required for verification
                        </label>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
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
        </fieldset>
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned data-slot="timeline-dialog-pinned" rule="always">
        {fieldMessage !== null ? (
          <p role="alert" data-slot="field-error" className="text-danger-text">
            {fieldMessage}
          </p>
        ) : null}
        <WriteErrorAlert error={error?.kind === "fields" ? null : error} reloaded={reloaded} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={update.isPending}>
            {update.isPending ? "Saving…" : "Save linked tasks"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
