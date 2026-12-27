import type { ReactNode, RefObject } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  RESPONSIVE_DIALOG_FRAME,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
} from "@/components/ui/responsive-dialog";

// Shell of every team command dialog (TASK-052): full-screen below 768 px
// (docs/spec/03 "mobile full-screen"), a centered 512 px dialog from 768 px,
// built on the shared `ui/responsive-dialog` frame so only the body scrolls.
// Closing returns focus to the control that opened it, also when that control
// was a row's actions menu, which Radix cannot track on its own.

export { DIALOG_BUTTON, DIALOG_FORM, ResponsiveDialogBody, ResponsiveDialogPinned };

export interface TeamDialogProps {
  title: string;
  description: ReactNode;
  /** The control focused again when the dialog closes. */
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

export function TeamDialog({ title, description, returnFocusRef, onClose, children }: TeamDialogProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={RESPONSIVE_DIALOG_FRAME}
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
