import { TASK_FLOW_REJECTION_REASONS, TASK_REASON_MAX_LENGTH, type TaskDetail } from "@dotteam/shared/contracts/tasks";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { useTask, useTransitionTask } from "../../api/tasks";
import { HandledCommandError, TaskCommandDialog } from "./task-command-dialog";
import { EvidenceSummary } from "./task-evidence-section";
import {
  acceptanceBlockers,
  acceptanceRefusal,
  NO_READY_EVIDENCE_REASON,
  readyEvidence,
  startNeedsOverride,
  startOverrideNotice,
  startWaitingReason,
  type CommandFailure,
  type TransitionAction,
} from "./task-detail-model";
import { ReopenImpactNotice } from "./task-reopen-notice";

// UI-06 status change dialog: Start, Submit for review (lists the ready
// evidence the reviewer will see), Request changes (optional reason),
// Accept, Reopen and Cancel (reason required). The target must still be in
// the reloaded task's `allowedActions.transitions`. An Accept the API refuses
// for an open required blocker (TASK-073) reloads the task and names the
// blocking blocker(s). A leader's Start while a predecessor is not finished
// needs an override reason (`dependencyOverrideReason`, `B03-L2-06`; the
// field follows the live task, so a `422 DEPENDENCY_INCOMPLETE` refusal
// reveals it); Reopen names the dependent tasks and verified milestones it
// invalidates (TASK-091).

const REASON_REQUIRED = "Enter a reason.";
function reasonFailure(failure: CommandFailure | null): string | null {
  return failure?.kind === "field" && failure.field === "reason" ? failure.message : null;
}

const OVERRIDE_REASON_REQUIRED = "Enter why this task starts before its predecessors finish.";

export function TaskTransitionDialog({
  task,
  action,
  open,
  onOpenChange,
  returnFocus,
}: {
  task: TaskDetail;
  action: TransitionAction;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: () => void;
}) {
  const transition = useTransitionTask();
  const taskQuery = useTask(task.id);
  const [blockerRefusal, setBlockerRefusal] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const reasonId = useId();
  const reasonErrorId = useId();
  const overrideId = useId();
  const overrideErrorId = useId();
  const isStart = task.status === "ready" && action.to === "in_progress";
  const isReopen = task.status === "done" && action.to === "in_progress";
  // The live task: a refusal or another tab may have changed the predecessors.
  const needsOverride = isStart && startNeedsOverride(taskQuery.data ?? task);

  function overrideMessage(failure: CommandFailure | null): string | null {
    return (
      overrideError ??
      (failure?.kind === "field" && failure.field === "dependencyOverrideReason" ? failure.message : null)
    );
  }

  function openChange(next: boolean) {
    if (!next) {
      setReason("");
      setReasonError(null);
      setOverrideReason("");
      setOverrideError(null);
      setBlockerRefusal(null);
    }
    onOpenChange(next);
  }

  return (
    <TaskCommandDialog
      name={`transition-${action.to}`}
      task={task}
      open={open}
      onOpenChange={openChange}
      title={action.title}
      description={action.description}
      submitLabel={action.label}
      pendingLabel="Saving…"
      destructive={action.destructive}
      returnFocus={returnFocus}
      fieldNames={["reason", "dependencyOverrideReason"]}
      blockedReason={(current) => {
        if (!current.allowedActions.transitions.includes(action.to)) {
          return "This action is no longer available for this task.";
        }
        if (action.to === "in_review" && readyEvidence(current).length === 0) {
          return NO_READY_EVIDENCE_REASON;
        }
        if (isStart) return startWaitingReason(taskQuery.data ?? current);
        return null;
      }}
      validate={() => {
        let valid = true;
        if (action.reason === "required" && reason.trim() === "") {
          setReasonError(REASON_REQUIRED);
          valid = false;
        } else {
          setReasonError(null);
        }
        if (needsOverride && overrideReason.trim() === "") {
          setOverrideError(OVERRIDE_REASON_REQUIRED);
          valid = false;
        } else {
          setOverrideError(null);
        }
        return valid;
      }}
      run={async (session) => {
        const trimmed = reason.trim();
        setBlockerRefusal(null);
        try {
          await transition.mutateAsync({
            taskId: session.task.id,
            idempotencyKey: session.idempotencyKey,
            input: {
              to: action.to,
              expectedVersion: session.task.version,
              ...(action.reason !== "none" && trimmed !== "" ? { reason: trimmed } : {}),
              ...(needsOverride ? { dependencyOverrideReason: overrideReason.trim() } : {}),
            },
          });
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.code === "TRANSITION_REJECTED" &&
            error.reason === TASK_FLOW_REJECTION_REASONS.dependencyIncomplete
          ) {
            // A predecessor was reopened meanwhile: the reload shows it (and the override field to a leader).
            await taskQuery.refetch();
          }
          if (
            error instanceof ApiError &&
            error.code === "TRANSITION_REJECTED" &&
            error.reason === TASK_FLOW_REJECTION_REASONS.requiredBlockerOpen
          ) {
            const fresh = (await taskQuery.refetch()).data;
            const message = fresh === undefined ? null : acceptanceRefusal(acceptanceBlockers(fresh));
            if (message !== null) {
              setBlockerRefusal(message);
              throw new HandledCommandError();
            }
          }
          throw error;
        }
        toast.success(`${action.label}: saved.`);
      }}
    >
      {({ session, failure, pending }) => (
        <>
          {blockerRefusal !== null ? (
            <p role="alert" data-task-gate="" data-task-blocker-refusal="" className="rounded-md border border-border p-3 text-danger-text [overflow-wrap:anywhere]">
              {blockerRefusal}
            </p>
          ) : null}
          {needsOverride ? (
            <div className="flex flex-col gap-1.5">
              <p role="note" data-start-override-notice="" className="rounded-md border border-border p-3 text-sm text-foreground [overflow-wrap:anywhere]">
                {startOverrideNotice(taskQuery.data ?? session.task)}
              </p>
              <Label htmlFor={overrideId}>Override reason</Label>
              <Textarea
                id={overrideId}
                value={overrideReason}
                maxLength={TASK_REASON_MAX_LENGTH}
                disabled={pending}
                aria-invalid={overrideMessage(failure) !== null || undefined}
                aria-describedby={overrideMessage(failure) !== null ? overrideErrorId : undefined}
                onChange={(event) => {
                  setOverrideReason(event.target.value);
                  if (overrideError !== null) setOverrideError(null);
                }}
                className="min-h-20"
              />
              {overrideMessage(failure) !== null ? (
                <p id={overrideErrorId} className="text-sm text-danger-text">
                  {overrideMessage(failure)}
                </p>
              ) : null}
            </div>
          ) : null}
          {isReopen ? <ReopenImpactNotice task={session.task} /> : null}
          {action.to === "in_review" ? (
            <section aria-label="Evidence for review" className="flex flex-col gap-2">
              <h3 className="text-sm font-medium text-foreground">Evidence the reviewer will see</h3>
              <EvidenceSummary items={readyEvidence(session.task)} />
            </section>
          ) : null}
          {action.reason !== "none" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={reasonId}>{action.reason === "required" ? "Reason" : "Reason (optional)"}</Label>
              <Textarea
                id={reasonId}
                value={reason}
                maxLength={TASK_REASON_MAX_LENGTH}
                disabled={pending}
                aria-invalid={reasonError !== null || reasonFailure(failure) !== null ? true : undefined}
                aria-describedby={reasonError !== null || reasonFailure(failure) !== null ? reasonErrorId : undefined}
                onChange={(event) => {
                  setReason(event.target.value);
                  if (reasonError !== null) setReasonError(null);
                }}
                className="min-h-24"
              />
              {reasonError !== null || reasonFailure(failure) !== null ? (
                <p id={reasonErrorId} className="text-sm text-danger-text">
                  {reasonError ?? reasonFailure(failure)}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </TaskCommandDialog>
  );
}
