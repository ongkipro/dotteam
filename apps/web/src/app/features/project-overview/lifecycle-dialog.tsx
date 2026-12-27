import { PLAN_REASON_MAX_LENGTH } from "@dotteam/shared/contracts/milestones";
import type { ProjectDetail, ProjectLifecycleAction, ProjectLifecycleInput } from "@dotteam/shared/contracts/projects";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { wibToday } from "@/components/execution/logic/due-date";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useChangeProjectLifecycle } from "../../api/projects";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  OverviewDialog,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  useOverviewWrite,
  WriteErrorAlert,
  type ReloadProject,
} from "./overview-dialog";

// Leader lifecycle dialogs of UI-03 (`ui.project-overview`, TASK-092,
// `B03-L2-03`): `Start`, `On hold` (reason and a WIB review date that is not
// in the past), `Resume`, `Complete` (a finite project derives it from
// verified milestones; a retainer needs a reason and an explicit leader
// acceptance of its deliverables) and `Cancel` (reason). Which actions exist
// comes only from the server's `allowedActions.lifecycle`; their gates
// (owner, brief, verified milestones) are checked when sent and a `422`
// explains the refusal inline.

export const LIFECYCLE_ACTION_LABELS: Readonly<Record<ProjectLifecycleAction, string>> = {
  start: "Start",
  pause: "Put on hold",
  resume: "Resume",
  complete: "Complete",
  cancel: "Cancel project",
};

interface ActionCopy {
  title: string;
  submit: string;
  pending: string;
  done: string;
  description: (project: ProjectDetail) => string;
}

const ACTION_COPY: Readonly<Record<ProjectLifecycleAction, ActionCopy>> = {
  start: {
    title: "Start project",
    submit: "Start project",
    pending: "Starting…",
    done: "Project started.",
    description: () => "Moves the project from Draft to Active. It needs an accountable owner who can act and a brief.",
  },
  pause: {
    title: "Put project on hold",
    submit: "Put on hold",
    pending: "Saving…",
    done: "Project put on hold.",
    description: () => "Pauses the project until its review date. Tasks, milestones and updates stay as they are.",
  },
  resume: {
    title: "Resume project",
    submit: "Resume project",
    pending: "Resuming…",
    done: "Project resumed.",
    description: () => "Moves the project from On hold back to Active. It needs an accountable owner who can act.",
  },
  complete: {
    title: "Complete project",
    submit: "Complete project",
    pending: "Completing…",
    done: "Project completed.",
    description: (project) =>
      project.reportingMode === "finite"
        ? "Closes the project as Completed. Every milestone of the current baseline must be verified. A completed project takes no further task or plan changes."
        : "Closes the retainer as Completed once you accept its deliverables. A completed project takes no further task or plan changes.",
  },
  cancel: {
    title: "Cancel project",
    submit: "Cancel project",
    pending: "Canceling…",
    done: "Project canceled.",
    description: () =>
      "Closes the project as Canceled. Its records are kept, but it takes no further task or plan changes.",
  },
};

const FORBIDDEN_MESSAGE = "Only the owner, or a Director or CTO in one of this project's teams, can change its lifecycle.";

/** Whether an action asks for a reason (`B03-L2-03`). */
function needsReason(action: ProjectLifecycleAction, project: ProjectDetail): boolean {
  return action === "pause" || action === "cancel" || (action === "complete" && project.reportingMode === "retainer");
}

export function LifecycleDialog({
  project,
  action,
  open,
  onOpenChange,
  reloadProject,
  returnFocus,
}: {
  project: ProjectDetail;
  /** The last chosen action; kept while the dialog closes. */
  action: ProjectLifecycleAction;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadProject: ReloadProject;
  returnFocus: () => void;
}) {
  return (
    <OverviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title={ACTION_COPY[action].title}
      description={ACTION_COPY[action].description(project)}
      slot={`lifecycle-${action}`}
      returnFocus={returnFocus}
    >
      <LifecycleForm
        key={action}
        project={project}
        action={action}
        reloadProject={reloadProject}
        onDone={() => onOpenChange(false)}
      />
    </OverviewDialog>
  );
}

function LifecycleForm({
  project,
  action,
  reloadProject,
  onDone,
}: {
  project: ProjectDetail;
  action: ProjectLifecycleAction;
  reloadProject: ReloadProject;
  onDone: () => void;
}) {
  const change = useChangeProjectLifecycle();
  const write = useOverviewWrite(`lifecycle-${action}`, project, reloadProject);
  const [reason, setReason] = useState("");
  const [reviewDate, setReviewDate] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [missing, setMissing] = useState<Record<string, string | undefined>>({});
  const reasonId = useId();
  const reasonErrorId = useId();
  const dateId = useId();
  const dateErrorId = useId();
  const acceptId = useId();
  const acceptErrorId = useId();
  const copy = ACTION_COPY[action];
  const askReason = needsReason(action, project);
  const askDate = action === "pause";
  const askAcceptance = action === "complete" && project.reportingMode === "retainer";
  const today = wibToday();
  // The action left `allowedActions` after a reload (someone else moved the project).
  const stillAllowed = project.allowedActions.lifecycle.includes(action);

  const errorOf = (field: string) => missing[field] ?? write.fieldError(field);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending || !stillAllowed) return;
    const nextMissing: Record<string, string> = {};
    if (askReason && reason.trim() === "") nextMissing.reason = "Enter a reason.";
    if (askDate && reviewDate === "") nextMissing.nextReviewDate = "Choose the date to review the hold.";
    else if (askDate && reviewDate < today) nextMissing.nextReviewDate = "Choose today or a later date (WIB).";
    if (askAcceptance && !accepted) nextMissing.deliverablesAccepted = "Confirm that the deliverables are accepted.";
    setMissing(nextMissing);
    if (Object.keys(nextMissing).length > 0) return;
    const outcome = await write.run(
      (session) => {
        const input: ProjectLifecycleInput = {
          action,
          expectedVersion: session.expectedVersion,
          ...(askReason ? { reason: reason.trim() } : {}),
          ...(askDate ? { nextReviewDate: reviewDate } : {}),
          ...(askAcceptance ? { deliverablesAccepted: true } : {}),
        };
        return change.mutateAsync({ projectId: project.id, input, idempotencyKey: session.idempotencyKey });
      },
      FORBIDDEN_MESSAGE,
    );
    if (outcome.ok) {
      toast.success(copy.done);
      onDone();
    }
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody className="gap-4">
        {askReason ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>Reason</Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={PLAN_REASON_MAX_LENGTH}
              rows={3}
              aria-invalid={errorOf("reason") ? true : undefined}
              aria-describedby={errorOf("reason") ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                setMissing((previous) => ({ ...previous, reason: undefined }));
              }}
              className="text-base md:text-sm"
            />
            <FieldError id={reasonErrorId} message={errorOf("reason")} />
          </div>
        ) : null}
        {askDate ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={dateId}>Review date (WIB)</Label>
            <Input
              id={dateId}
              type="date"
              value={reviewDate}
              min={today}
              aria-invalid={errorOf("nextReviewDate") ? true : undefined}
              aria-describedby={errorOf("nextReviewDate") ? dateErrorId : undefined}
              onChange={(event) => {
                setReviewDate(event.target.value);
                setMissing((previous) => ({ ...previous, nextReviewDate: undefined }));
              }}
            />
            <FieldError id={dateErrorId} message={errorOf("nextReviewDate")} />
          </div>
        ) : null}
        {askAcceptance ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={acceptId} className="flex min-h-11 items-center gap-3 text-foreground">
              <input
                id={acceptId}
                type="checkbox"
                checked={accepted}
                aria-invalid={errorOf("deliverablesAccepted") ? true : undefined}
                aria-describedby={errorOf("deliverablesAccepted") ? acceptErrorId : undefined}
                onChange={(event) => {
                  setAccepted(event.target.checked);
                  setMissing((previous) => ({ ...previous, deliverablesAccepted: undefined }));
                }}
                className="size-4 shrink-0 accent-brand"
              />
              The retainer deliverables are accepted
            </label>
            <FieldError id={acceptErrorId} message={errorOf("deliverablesAccepted")} />
          </div>
        ) : null}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned rule="mobile">
        {stillAllowed ? null : (
          <p role="status" className="text-sm text-text-secondary">
            This action is no longer available for the project&apos;s current lifecycle.
          </p>
        )}
        <WriteErrorAlert
          error={write.error}
          reloaded={write.reloaded}
          shownFields={["reason", "nextReviewDate", "deliverablesAccepted"].filter(
            (field) =>
              (field === "reason" && askReason) ||
              (field === "nextReviewDate" && askDate) ||
              (field === "deliverablesAccepted" && askAcceptance),
          )}
        />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              {action === "cancel" ? "Keep project" : "Cancel"}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            variant={action === "cancel" ? "destructive" : "default"}
            className={DIALOG_BUTTON}
            disabled={change.isPending || !stillAllowed}
          >
            {change.isPending ? copy.pending : copy.submit}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
