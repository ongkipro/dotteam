import type { TaskDetail as TaskDetailData } from "@dotteam/shared/contracts/tasks";
import { Link } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { DueDate } from "@/components/execution/due-date";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { BlockedLabel, PriorityLabel, TaskAssigneeLabel, TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import { useTask } from "../../api/tasks";
import { formatCalendarDate } from "../../lib/format";
import { useShellMe } from "../shell/use-shell-me";
import { useShellNotFound } from "../shell/shell-not-found";
import { TaskActivitySection } from "./task-activity-section";
import { TaskAssignDialog } from "./task-assign-dialog";
import { TaskBlockersSection } from "./task-blockers-section";
import { TaskChecklistSection } from "./task-checklist-section";
import { TOUCH_BUTTON } from "./task-command-dialog";
import { TaskCommentsSection } from "./task-comments-section";
import { TaskDependenciesSection } from "./task-dependencies-section";
import {
  milestoneLinkLabel,
  noReadyEvidenceReason,
  offeredTransitions,
  readyEvidence,
  startWaitingReason,
  taskItemRights,
  type TransitionAction,
} from "./task-detail-model";
import { TaskEditDialog } from "./task-edit-dialog";
import { TaskEvidenceSection } from "./task-evidence-section";
import { TaskSource } from "./task-source";
import { TaskTransitionDialog } from "./task-transition-dialog";

// UI-06 Task detail (`ui.task-detail`, TASK-068): the one component behind
// both `/app/tasks/$taskId` and `TaskDetailSheet`. Order (docs/spec/04
// UI-06): title, status, priority, Blocked → assignee, reviewer, dates,
// milestone → actions → description and checklist → blockers and
// dependencies → evidence → activity and comments (TASK-073, TASK-091; kit
// `CommentThread` with the kit `AssignedCommentBar`). The detail renders as
// five blocks (`data-task-group`), each with one `h2` and `h3` sub-sections,
// so the sheet over a list stays within eight page sections (TASK-091, the
// UI gate's `section-count`). Status, priority and Blocked are separate
// labelled values (no progress bar, no colored status fill). Actions come
// only from the API's `allowedActions`; the detail changes only after the
// API confirmed a write. A hidden or absent id shows the neutral not-found
// (never the id).

export type TaskDetailPresentation = "page" | "sheet";
export type TaskDetailState = "loading" | "not-found" | "error" | "ready";

export interface TaskDetailProps {
  taskId: string;
  presentation: TaskDetailPresentation;
  /** Renders the task title (or a state title) as the surface's heading: `h1` on the page, the sheet title in the sheet. */
  renderTitle: (title: string, options: { visuallyHidden: boolean }) => ReactNode;
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-medium text-text-secondary">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function CalendarDay({ value }: { value: string | null }) {
  return value === null ? (
    <span className="text-text-muted">Not set</span>
  ) : (
    <time dateTime={value} className="tabular-nums">
      {formatCalendarDate(value)}
    </time>
  );
}

function DetailSkeleton() {
  return (
    <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-5">
      <span role="status" aria-live="polite" className="sr-only">
        Loading task…
      </span>
      <Skeleton aria-hidden="true" className="h-7 w-2/3 animate-none" />
      <div aria-hidden="true" className="grid grid-cols-2 gap-4 md:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col gap-1">
            <Skeleton className="h-4 w-20 animate-none" />
            <Skeleton className="h-5 w-32 max-w-full animate-none" />
          </div>
        ))}
      </div>
      <Skeleton aria-hidden="true" className="h-16 w-full animate-none" />
    </div>
  );
}

function PageNotFoundMarker() {
  useShellNotFound();
  return null;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

function DetailFrame({
  state,
  presentation,
  children,
}: {
  state: TaskDetailState;
  presentation: TaskDetailPresentation;
  children: ReactNode;
}) {
  return (
    <article data-task-detail={presentation} data-task-state={state} className="flex w-full min-w-0 flex-col gap-6">
      {children}
    </article>
  );
}

export function TaskDetail({ taskId, presentation, renderTitle }: TaskDetailProps) {
  const taskQuery = useTask(taskId);
  const task = taskQuery.data;

  // A 404 on the first load or on a background refetch hides everything.
  if (isNotFound(taskQuery.error)) {
    return (
      <DetailFrame state="not-found" presentation={presentation}>
        {presentation === "page" ? <PageNotFoundMarker /> : null}
        {renderTitle("Task", { visuallyHidden: true })}
        <DataState
          state="not-available"
          title="This task is not available."
          description="It may not exist, or you may not have access to it."
          className="py-0"
        />
      </DetailFrame>
    );
  }
  if (task === undefined) {
    return (
      <DetailFrame state={taskQuery.isError ? "error" : "loading"} presentation={presentation}>
        {renderTitle("Task", { visuallyHidden: true })}
        {taskQuery.isError ? (
          <DataState
            state="error"
            title="This task could not be loaded."
            onRetry={() => void taskQuery.refetch()}
            retrying={taskQuery.isFetching}
            className="py-0"
          />
        ) : (
          <DetailSkeleton />
        )}
      </DetailFrame>
    );
  }
  return (
    <DetailFrame state="ready" presentation={presentation}>
      <TaskDetailReady task={task} presentation={presentation} renderTitle={renderTitle} />
    </DetailFrame>
  );
}

type OpenDialog = { kind: "transition"; action: TransitionAction } | { kind: "assign" } | { kind: "edit" } | null;

function TaskDetailReady({
  task,
  presentation,
  renderTitle,
}: {
  task: TaskDetailData;
  presentation: TaskDetailPresentation;
  renderTitle: TaskDetailProps["renderTitle"];
}) {
  const me = useShellMe();
  const today = wibToday();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  /** The last transition opened; kept while its dialog closes. */
  const [lastTransition, setLastTransition] = useState<TransitionAction | null>(null);
  /** Increments on each opening, so every opening is a fresh form. */
  const [dialogSession, setDialogSession] = useState(0);
  const statusRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const rights = taskItemRights(task, me.user.id);
  const transitions = offeredTransitions(task);
  const hasReadyEvidence = readyEvidence(task).length > 0;
  const canEdit = task.allowedActions.edit.length > 0;
  const submitReasonId = `${task.id}-submit-reason`;
  const startReasonId = `${task.id}-start-reason`;
  const startWaiting = startWaitingReason(task);

  function focusStatus() {
    statusRef.current?.focus();
  }

  function returnFocus() {
    if (triggerRef.current?.isConnected) triggerRef.current.focus();
    else focusStatus();
  }

  function open(next: Exclude<OpenDialog, null>, trigger: HTMLElement) {
    triggerRef.current = trigger;
    setDialogSession((session) => session + 1);
    if (next.kind === "transition") setLastTransition(next.action);
    setDialog(next);
  }

  const closeDialog = (isOpen: boolean) => {
    if (!isOpen) setDialog(null);
  };

  return (
    <>
      <div
        data-task-heading=""
        className={cn(
          "flex flex-col gap-3",
          // Pinned over the sheet's scroll area, up to its edges (`-top-4` undoes its padding), so the close button never lies on content.
          presentation === "sheet" &&
            "sticky -top-4 z-10 -mx-4 -mt-4 border-b border-border bg-background px-4 pt-4 pb-2 md:-mx-6 md:px-6",
        )}
      >
        {renderTitle(task.title, { visuallyHidden: false })}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link
            to="/app/projects/$projectId"
            params={{ projectId: task.projectId }}
            data-task-project=""
            className="inline-flex min-h-11 min-w-0 items-center rounded-md text-text-secondary underline-offset-4 outline-none [overflow-wrap:anywhere] hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
          >
            {task.projectName}
          </Link>
          {presentation === "sheet" ? (
            <Link
              to="/app/tasks/$taskId"
              params={{ taskId: task.id }}
              data-task-full-page=""
              className="inline-flex min-h-11 items-center rounded-md text-text-secondary underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
            >
              Open full page
            </Link>
          ) : null}
        </div>
      </div>

      <div data-task-group="summary" className="flex flex-col gap-6">
        <dl data-task-fields="" className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3">
          <Property label="Status">
            <span ref={statusRef} tabIndex={-1} data-task-status-value="" className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <TaskStatusLabel status={task.status} />
            </span>
          </Property>
          <Property label="Priority">
            <PriorityLabel priority={task.priority} />
          </Property>
          <Property label="Blocked">
            {task.blocked ? <BlockedLabel /> : <span className="text-text-secondary">Not blocked</span>}
          </Property>
          <Property label="Assignee">
            <TaskAssigneeLabel task={task} />
          </Property>
          <Property label="Reviewer">
            {task.reviewer === null ? (
              <span className="text-text-muted">No designated reviewer</span>
            ) : (
              personName(task.reviewer.name)
            )}
          </Property>
          <Property label="Start date">
            <CalendarDay value={task.startDate} />
          </Property>
          <Property label="Due date">
            <DueDate dueDate={task.dueDate} status={task.status} today={today} />
          </Property>
          <Property label="Milestone">
            {task.milestone === null ? (
              <span className="text-text-muted">No milestone</span>
            ) : (
              <span data-task-milestone={task.milestone.id} className="flex min-w-0 flex-col items-start gap-0.5">
                <Link
                  to="/app/projects/$projectId/timeline"
                  params={{ projectId: task.projectId }}
                  data-task-milestone-chip=""
                  className="inline-flex min-h-11 max-w-full min-w-0 items-center rounded-md border border-border px-2 text-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-7"
                >
                  {task.milestone.name}
                </Link>
                <span data-task-milestone-status={task.milestone.status} className="text-xs text-text-secondary">
                  {milestoneLinkLabel(task.milestone)}
                </span>
              </span>
            )}
          </Property>
        </dl>

        <TaskSource taskId={task.id} />

        {task.needsReassignment ? (
          <div role="note" data-task-needs-reassignment="" className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm">
            <p className="font-medium text-warning-text">Needs reassignment</p>
            <p className="text-text-secondary">
              The assignee is no longer an active member, so nobody is accountable for this task.
              {task.allowedActions.assign ? " Choose a new assignee." : " A Director, CTO or the owner must reassign it."}
            </p>
          </div>
        ) : null}

        {transitions.length > 0 || task.allowedActions.assign || canEdit ? (
          <div role="group" aria-label="Task actions" data-task-actions="" className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              {transitions.map((action) => {
                const submitWithoutEvidence = action.to === "in_review" && !hasReadyEvidence;
                const startWhileWaiting = task.status === "ready" && action.to === "in_progress" && startWaiting !== null;
                return (
                  <Button
                    key={action.to}
                    type="button"
                    variant={action.reason === "none" ? "default" : "outline"}
                    className={TOUCH_BUTTON}
                    data-task-action={action.to}
                    disabled={submitWithoutEvidence || startWhileWaiting}
                    aria-describedby={
                      submitWithoutEvidence ? submitReasonId : startWhileWaiting ? startReasonId : undefined
                    }
                    onClick={(event) => open({ kind: "transition", action }, event.currentTarget)}
                  >
                    {action.label}
                  </Button>
                );
              })}
              {task.allowedActions.assign ? (
                <Button
                  type="button"
                  variant="outline"
                  className={TOUCH_BUTTON}
                  data-task-action="assign"
                  onClick={(event) => open({ kind: "assign" }, event.currentTarget)}
                >
                  {task.assignee === null || task.needsReassignment ? "Assign" : "Reassign"}
                </Button>
              ) : null}
              {canEdit ? (
                <Button
                  type="button"
                  variant="outline"
                  className={TOUCH_BUTTON}
                  data-task-action="edit"
                  onClick={(event) => open({ kind: "edit" }, event.currentTarget)}
                >
                  Edit
                </Button>
              ) : null}
            </div>
            {transitions.some((action) => action.to === "in_review") && !hasReadyEvidence ? (
              <p id={submitReasonId} data-task-submit-reason="" className="text-sm text-text-secondary">
                {noReadyEvidenceReason(task)}
              </p>
            ) : null}
            {startWaiting !== null && transitions.some((action) => action.to === "in_progress") ? (
              <p id={startReasonId} data-task-start-reason="" className="text-sm text-text-secondary [overflow-wrap:anywhere]">
                {startWaiting}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      <div data-task-group="scope" className="flex flex-col gap-6">
        <section aria-labelledby={`${task.id}-description`} className="flex flex-col gap-2">
          <h2 id={`${task.id}-description`} className="text-base font-semibold text-foreground">
            Description
          </h2>
          {task.description.trim() === "" ? (
            <p className="text-sm text-text-secondary">No description.</p>
          ) : (
            <p className="text-sm whitespace-pre-line text-foreground [overflow-wrap:anywhere]">{task.description}</p>
          )}
        </section>
        <TaskChecklistSection task={task} rights={rights} focusFallback={focusStatus} />
      </div>
      <div data-task-group="blockers" className="flex flex-col gap-6">
        <TaskBlockersSection task={task} focusFallback={focusStatus} />
        <TaskDependenciesSection task={task} focusFallback={focusStatus} />
      </div>
      <TaskEvidenceSection task={task} rights={rights} focusFallback={focusStatus} />
      <div data-task-group="history" className="flex flex-col gap-6">
        <TaskActivitySection taskId={task.id} />
        <TaskCommentsSection task={task} />
      </div>

      {lastTransition !== null ? (
        <TaskTransitionDialog
          key={`transition-${dialogSession}`}
          task={task}
          action={lastTransition}
          open={dialog?.kind === "transition"}
          onOpenChange={closeDialog}
          returnFocus={returnFocus}
        />
      ) : null}
      <TaskAssignDialog
        key={`assign-${dialogSession}`}
        task={task}
        open={dialog?.kind === "assign"}
        onOpenChange={closeDialog}
        returnFocus={returnFocus}
      />
      <TaskEditDialog
        key={`edit-${dialogSession}`}
        task={task}
        open={dialog?.kind === "edit"}
        onOpenChange={closeDialog}
        returnFocus={returnFocus}
      />
    </>
  );
}
