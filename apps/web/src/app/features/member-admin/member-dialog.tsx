import { CircleAlert, TriangleAlert } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { MEMBER_COMMAND_FORBIDDEN_MESSAGE } from "./member-command-failure";

// Shell and notices of every Members settings dialog (TASK-047): full-screen
// below 768 px (docs/spec/03 "mobile full-screen"), a centered 512 px dialog
// from 768 px. The page mounts a dialog only while it is open, so closing it
// unmounts its state, including any one-time URL it held. Closing returns
// focus to the control that opened it, also when that control was a row's
// actions menu, which Radix cannot track on its own.

const RESPONSIVE_DIALOG_CLASS =
  "inset-0 top-0 left-0 h-dvh max-w-none translate-x-0 translate-y-0 grid-cols-1 content-start overflow-y-auto rounded-none border-0 p-4 sm:max-w-none md:inset-auto md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border md:p-6";

/** 44 px touch targets below 768 px; 36 px desktop buttons from `md`. */
export const DIALOG_BUTTON = "h-11 md:h-9";

/**
 * Loading skeletons of this feature stay still: an endless pulse is moving
 * content with no pause control (WCAG 2.2.2, the UI gate's `loop-pause`).
 */
export const STILL_LOADING_STATE = "[&_[data-slot=skeleton]]:animate-none";

/**
 * A dialog read answered `403` or the non-owner row shape: the caller is no
 * longer the `owner`, so the dialog shows nothing of the member's data and
 * offers only Close.
 */
export function NotOwnerState() {
  return (
    <div className="flex flex-col gap-4">
      <DataState state="not-available" title={MEMBER_COMMAND_FORBIDDEN_MESSAGE} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" className={DIALOG_BUTTON}>
            Close
          </Button>
        </DialogClose>
      </DialogFooter>
    </div>
  );
}

/**
 * Why the submit button stays off after a `409` whose reload found no newer
 * version of the member: sending the same version again can only conflict.
 */
export const NO_NEWER_VERSION_REASON = "No newer version found. Reopen this dialog.";

/** One-line reason beside a disabled submit; the button names it with `aria-describedby`. */
export function SubmitBlockedReason({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} data-slot="submit-blocked-reason" className="text-sm text-text-secondary">
      {children}
    </p>
  );
}

export interface MemberDialogProps {
  title: string;
  description: ReactNode;
  /** The control focused again when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

export function MemberDialog({ title, description, returnFocusRef, onClose, children }: MemberDialogProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={RESPONSIVE_DIALOG_CLASS}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef.current;
          if (target?.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        <DialogHeader className="text-start">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-text-secondary">{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** A dialog-level outcome that is not tied to one field. */
export interface MemberNotice {
  /** `conflict`: changed meanwhile; `refusal`: the API refused; `error`: it did not complete. */
  tone: "conflict" | "refusal" | "error";
  title: string;
  text: string;
}

export function conflictNotice(text: string): MemberNotice {
  return { tone: "conflict", title: "This member changed", text };
}

export function refusalNotice(title: string, text: string): MemberNotice {
  return { tone: "refusal", title, text };
}

export function errorNotice(text: string): MemberNotice {
  return { tone: "error", title: "Not saved", text };
}

export function MemberCommandNotice({ notice }: { notice: MemberNotice }) {
  const Icon = notice.tone === "conflict" ? TriangleAlert : CircleAlert;
  return (
    <Alert
      data-notice={notice.tone}
      variant={notice.tone === "conflict" ? "default" : "destructive"}
      className={notice.tone === "conflict" ? "[&>svg]:text-warning-text" : undefined}
    >
      <Icon aria-hidden="true" />
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription className={notice.tone === "conflict" ? "text-text-secondary" : undefined}>
        {notice.text}
      </AlertDescription>
    </Alert>
  );
}
