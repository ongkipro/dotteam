import { useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { CONFLICT_RELOADED_MESSAGE, newTimelineIdempotencyKey, type TimelineWriteError } from "./timeline-logic";

// Shared dialog frame of the Timeline writes (`ui.project-timeline`,
// TASK-089): full screen below 768 px, centered from `md`; one
// Idempotency-Key per opened dialog (the body is mounted only while open, so
// each opening starts a new session) reused by every retry; a `409` reloads
// the plan and starts a new session on the version just loaded. The content
// never scrolls as a whole: each form scrolls its own bounded body and keeps
// its errors and footer pinned below it, so a long form never pushes the
// submit, `Cancel` or a refusal out of view (REPAIR-B03-TIMELINE-DIALOG).

/** Full screen below 768 px, the centered dialog from `md` (docs/spec/03 "Detail / composer"). */
const FULL_SCREEN_BELOW_MD =
  "inset-0 flex h-dvh max-w-full translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 sm:max-w-full md:inset-auto md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border";

/** The form of a `TimelineDialog`: as tall as its content, shrinking to the dialog height. */
export const DIALOG_FORM = "flex min-h-0 flex-col text-sm";
/**
 * The bounded body of a `TimelineDialog` form, the only part that scrolls;
 * `-m-1 p-1` keep the fields' focus rings inside the scroll clip without moving them.
 */
export const DIALOG_BODY = "-m-1 flex min-h-0 flex-col overflow-y-auto p-1";
/** The rule between a body that scrolls in common use and the pinned errors and footer below it. */
export const PINNED_FOOTER_RULE = "-mx-6 border-t border-border px-6 pt-4";

/** 44 px touch targets below 768 px; the contract's 36 px buttons from `md`. */
export const DIALOG_BUTTON = "h-11 md:h-9";
/** 44 px fields below 768 px with the 16 px mobile font; 36 px and 14 px from `md`. */
export const DIALOG_FIELD = "h-11 text-base md:h-9 md:text-sm";

export function TimelineDialog({
  open,
  onOpenChange,
  title,
  description,
  slot,
  wide = false,
  returnFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** `data-timeline-dialog` of the content, for tests and evidence. */
  slot: string;
  wide?: boolean;
  /**
   * Takes focus back when the dialog closes (the dialogs open from state, not
   * from a Radix trigger): the control that opened it, or a fallback when that
   * control left with the change.
   */
  returnFocus?: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-timeline-dialog={slot}
        // Cancel and Escape close it; the kit's 16 px corner X is below the 24 px target floor.
        showCloseButton={false}
        className={cn(FULL_SCREEN_BELOW_MD, wide && "md:max-w-2xl")}
        onCloseAutoFocus={(event) => {
          if (returnFocus === undefined) return;
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * After a refused local submit, focuses the form's first invalid field once
 * React has rendered the errors: the footer is pinned, so a field error can sit
 * below the body's fold and the submit would otherwise seem to do nothing.
 */
export function focusFirstInvalid(form: HTMLFormElement) {
  requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

/** Focuses `trigger` when it is still on the page, else `fallback`. */
export function focusTriggerOr(trigger: HTMLElement | null, fallback: HTMLElement | null): void {
  (trigger?.isConnected ? trigger : fallback)?.focus();
}

export interface DialogSession {
  /** One per opened dialog, reused on every retry of the same submission. */
  idempotencyKey: string;
  /** The version the dialog works on (refreshed only after a `409` reload). */
  expectedVersion: number;
}

/** The session of one opened dialog; `restart` follows a `409` reload. */
export function useDialogSession(action: string, version: number) {
  const [session, setSession] = useState<DialogSession>(() => ({
    idempotencyKey: newTimelineIdempotencyKey(action),
    expectedVersion: version,
  }));
  return {
    session,
    restart: (nextVersion: number) =>
      setSession({ idempotencyKey: newTimelineIdempotencyKey(action), expectedVersion: nextVersion }),
  };
}

/** The inline outcome of a failed write; field errors show at their fields instead. */
export function WriteErrorAlert({ error, reloaded }: { error: TimelineWriteError | null; reloaded: boolean }) {
  if (reloaded) {
    return (
      <Alert data-timeline-alert="conflict" role="alert">
        <AlertTitle>Reloaded</AlertTitle>
        <AlertDescription>
          <p>{CONFLICT_RELOADED_MESSAGE}</p>
        </AlertDescription>
      </Alert>
    );
  }
  if (error === null || error.kind === "conflict") return null;
  return (
    <Alert variant="destructive" data-timeline-alert={error.kind === "refused" ? (error.reason ?? "refused") : "fields"}>
      <AlertTitle>{error.kind === "refused" ? "Not saved" : "Check the form"}</AlertTitle>
      <AlertDescription>
        <p data-slot="timeline-error-message">{error.message}</p>
      </AlertDescription>
    </Alert>
  );
}

export function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message === undefined ? null : (
    <p id={id} data-slot="field-error" className="text-sm text-danger-text">
      {message}
    </p>
  );
}
