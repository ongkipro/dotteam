import {
  HANDOVER_REASON_MAX_LENGTH,
  HANDOVER_REJECTION_REASONS,
  type HandoverDetail,
} from "@dotteam/shared/contracts/handovers";
import { useId, useState, type FormEvent } from "react";
import { HandoverStatusBadge } from "@/components/coordination/handover-badges";
import { handoverStatusLabel } from "@/components/coordination/logic/handover";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "../../api/client";
import { useHandover, useHandoverTransition, type HandoverTransitionVariables } from "../../api/handovers";
import { allowedTransitions, HANDOVER_TRANSITION_COPY, type HandoverTransition } from "./handover-display";

// One handover transition dialog (`ui.project-handovers`, TASK-090,
// `B03-L2-08`): Offer, Request changes (reason required), Acknowledge,
// Close or Cancel (optional reason). Each opening is one dialog session with
// one Idempotency-Key, reused on every retry, and the version the drawer
// showed as `expectedVersion`. A `409` reloads the handover, says what
// changed and sends the new version next time; when the reloaded handover no
// longer allows the action, the dialog says so and sends nothing. Nothing is
// shown as done before the API answers.

/** One key per opened dialog; the Worker accepts `[A-Za-z0-9._:-]{1,128}`. */
function newIdempotencyKey(action: HandoverTransition): string {
  return `web-handover-${action.replace("_", "-")}:${crypto.randomUUID()}`;
}

type Failure =
  | { kind: "conflict" }
  | { kind: "reason"; message: string }
  | { kind: "message"; message: string }
  | { kind: "not-found" };

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [HANDOVER_REJECTION_REASONS.invalidStatus]: "This handover's status no longer allows this. Close this dialog to see it now.",
  [HANDOVER_REJECTION_REASONS.projectClosed]: "The project is completed or canceled, so this handover cannot be offered.",
  [HANDOVER_REJECTION_REASONS.teamNotParticipating]:
    "The sending or receiving team no longer participates in this project.",
};

function failureOf(error: unknown): Failure {
  if (!(error instanceof ApiError)) {
    return { kind: "message", message: "Check your connection, then try again." };
  }
  switch (error.code) {
    case "VERSION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "conflict" };
    case "TRANSITION_REJECTED":
      return { kind: "message", message: (error.reason ? REJECTION_MESSAGES[error.reason] : undefined) ?? error.message };
    case "VALIDATION_FAILED": {
      const reason = error.fieldErrors.reason?.[0];
      return reason !== undefined ? { kind: "reason", message: reason } : { kind: "message", message: error.message };
    }
    case "FORBIDDEN":
      return { kind: "message", message: "You can no longer do this on this handover. Close this dialog to see it now." };
    case "NOT_FOUND":
      return { kind: "not-found" };
    default:
      return { kind: "message", message: "The service is temporarily unavailable. Try again shortly." };
  }
}

interface Session {
  idempotencyKey: string;
  /** The handover as this dialog last loaded it; its version is `expectedVersion`. */
  handover: HandoverDetail;
}

export interface HandoverTransitionDialogProps {
  handover: HandoverDetail;
  /** The open dialog's action; `null` when closed. */
  action: HandoverTransition | null;
  onClose: () => void;
  /** After the API confirmed the transition. */
  onCommitted: (action: HandoverTransition) => void;
}

export function HandoverTransitionDialog({ handover, action, onClose, onCommitted }: HandoverTransitionDialogProps) {
  // The action stays rendered while the dialog animates closed.
  const [shownAction, setShownAction] = useState(action);
  if (action !== null && action !== shownAction) {
    setShownAction(action);
  }
  const copy = shownAction === null ? null : HANDOVER_TRANSITION_COPY[shownAction];
  return (
    <Dialog open={action !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent data-handover-dialog={shownAction ?? ""} className={RESPONSIVE_DIALOG_FRAME}>
        <DialogHeader className="text-start">
          <DialogTitle>{copy?.title ?? "Handover"}</DialogTitle>
          <DialogDescription>{copy?.description ?? ""}</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: each opening is a new dialog session. */}
        {action !== null ? (
          <TransitionForm handover={handover} action={action} onClose={onClose} onCommitted={onCommitted} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function TransitionForm({
  handover,
  action,
  onClose,
  onCommitted,
}: {
  handover: HandoverDetail;
  action: HandoverTransition;
  onClose: () => void;
  onCommitted: (action: HandoverTransition) => void;
}) {
  const copy = HANDOVER_TRANSITION_COPY[action];
  const transition = useHandoverTransition();
  const detail = useHandover(handover.id);
  const [session, setSession] = useState<Session>(() => ({ idempotencyKey: newIdempotencyKey(action), handover }));
  const [reason, setReason] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [reloaded, setReloaded] = useState<{ before: HandoverDetail; after: HandoverDetail } | null>(null);
  const [pending, setPending] = useState(false);
  const reasonId = useId();
  const reasonErrorId = useId();
  const stillAllowed = allowedTransitions(session.handover.allowedActions).includes(action);

  async function reloadAfterConflict() {
    const result = await detail.refetch();
    const fresh = result.data?.handover;
    if (fresh === undefined) {
      setFailure({ kind: "not-found" });
      return;
    }
    setReloaded({ before: session.handover, after: fresh });
    setSession((current) => ({ ...current, handover: fresh }));
  }

  function variables(): HandoverTransitionVariables {
    const base = { handoverId: session.handover.id, idempotencyKey: session.idempotencyKey };
    const expectedVersion = session.handover.version;
    const trimmed = reason.trim();
    switch (action) {
      case "request_changes":
        return { ...base, action, input: { expectedVersion, reason } };
      case "cancel":
        return { ...base, action, input: trimmed === "" ? { expectedVersion } : { expectedVersion, reason } };
      default:
        return { ...base, action, input: { expectedVersion } };
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !stillAllowed) return;
    if (copy.reason === "required" && reason.trim() === "") {
      setFailure({ kind: "reason", message: "Enter a reason." });
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      await transition.mutateAsync(variables());
    } catch (error) {
      const next = failureOf(error);
      setFailure(next);
      if (next.kind === "conflict") {
        await reloadAfterConflict();
      }
      setPending(false);
      return;
    }
    setPending(false);
    onCommitted(action);
    onClose();
  }

  const reasonError = failure?.kind === "reason" ? failure.message : undefined;
  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody className="gap-4">
        {copy.reason !== "none" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId}>{copy.reason === "required" ? "Reason" : "Reason (optional)"}</Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={HANDOVER_REASON_MAX_LENGTH}
              disabled={pending}
              required={copy.reason === "required"}
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? reasonErrorId : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                if (failure?.kind === "reason") setFailure(null);
              }}
              className="min-h-24"
            />
            {reasonError ? (
              <p id={reasonErrorId} className="text-sm text-danger-text">
                {reasonError}
              </p>
            ) : null}
          </div>
        ) : null}
        {failure?.kind !== "conflict" ? (
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-text-secondary">
            Now: <HandoverStatusBadge status={session.handover.status} />
          </p>
        ) : null}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned rule="mobile">
        {failure?.kind === "conflict" ? (
          <div role="alert" data-handover-conflict="" className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm">
            <p className="font-medium text-foreground">This handover changed after you opened this dialog.</p>
            {reloaded === null ? (
              <p className="text-text-secondary">Reloading the handover…</p>
            ) : (
              <>
                {reloaded.before.status !== reloaded.after.status ? (
                  <p className="text-text-secondary">
                    Status: {handoverStatusLabel(reloaded.before.status)} → {handoverStatusLabel(reloaded.after.status)}
                  </p>
                ) : null}
                <p className="text-text-secondary">
                  It has been reloaded.{" "}
                  {stillAllowed ? "Check it, then confirm again." : "This action is no longer available."}
                </p>
              </>
            )}
          </div>
        ) : null}
        {failure?.kind === "message" ? (
          <p role="alert" className="text-sm text-danger-text">
            {failure.message}
          </p>
        ) : null}
        {failure?.kind === "not-found" ? (
          <p role="alert" className="text-sm text-danger-text">
            This handover is not available any more.
          </p>
        ) : null}
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Close
            </Button>
          </DialogClose>
          <Button
            type="submit"
            variant={copy.destructive ? "destructive" : "default"}
            className={DIALOG_BUTTON}
            disabled={pending || !stillAllowed || failure?.kind === "not-found"}
          >
            {pending ? copy.pendingLabel : copy.label}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
