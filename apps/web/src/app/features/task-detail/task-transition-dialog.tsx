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
  type TransitionAction,
} from "./task-detail-model";

// UI-06 status change dialog: Start, Submit for review (lists the ready
// evidence the reviewer will see), Request changes (optional reason),
// Accept, Reopen and Cancel (reason required). The target must still be in
// the reloaded task's `allowedActions.transitions`. An Accept the API refuses
// for an open required blocker (TASK-073) reloads the task and names the
// blocking blocker(s).

const REASON_REQUIRED = "Enter a reason.";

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
  const reasonId = useId();
  const reasonErrorId = useId();

  function openChange(next: boolean) {
    if (!next) {
      setReason("");
      setReasonError(null);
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
      fieldNames={["reason"]}
      blockedReason={(current) => {
        if (!current.allowedActions.transitions.includes(action.to)) {
          return "This action is no longer available for this task.";
        }
        if (action.to === "in_review" && readyEvidence(current).length === 0) {
          return NO_READY_EVIDENCE_REASON;
        }
        return null;
      }}
      validate={() => {
        if (action.reason === "required" && reason.trim() === "") {
          setReasonError(REASON_REQUIRED);
          return false;
        }
        setReasonError(null);
        return true;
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
            },
          });
        } catch (error) {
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
                aria-invalid={reasonError !== null || failure?.kind === "field" ? true : undefined}
                aria-describedby={reasonError !== null || failure?.kind === "field" ? reasonErrorId : undefined}
                onChange={(event) => {
                  setReason(event.target.value);
                  if (reasonError !== null) setReasonError(null);
                }}
                className="min-h-24"
              />
              {reasonError !== null || failure?.kind === "field" ? (
                <p id={reasonErrorId} className="text-sm text-danger-text">
                  {reasonError ?? (failure?.kind === "field" ? failure.message : null)}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </TaskCommandDialog>
  );
}
