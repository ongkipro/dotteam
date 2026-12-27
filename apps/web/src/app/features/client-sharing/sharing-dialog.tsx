import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  OverviewDialog,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  WriteErrorAlert,
  type OverviewWriteError,
  type ReloadProject,
} from "../project-overview/overview-dialog";
import { sharingRejectionMessage } from "./sharing-logic";

export { DIALOG_FORM, ResponsiveDialogBody, ResponsiveDialogPinned };

// Parts shared by the Client Sharing dialogs (TASK-104) on top of the UI-03
// dialog frame. The page mounts a dialog only while it is open, so closing it,
// or leaving the page, drops all of its state, a one-time address included.

export interface SharingDialogProps {
  project: ProjectDetail;
  /** Reloads the links and the project (`409` recovery). */
  reload: ReloadProject;
  /** Refetches both in the background after any other failure, whose outcome may be on the page already. */
  refresh: () => Promise<void>;
  returnFocus: () => void;
  onClose: () => void;
}

export function SharingDialog({
  title,
  description,
  slot,
  returnFocus,
  onClose,
  children,
}: Pick<SharingDialogProps, "returnFocus" | "onClose"> & {
  title: string;
  description: ReactNode;
  slot: string;
  children: ReactNode;
}) {
  return (
    <OverviewDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={title}
      description={description}
      slot={slot}
      returnFocus={returnFocus}
    >
      {children}
    </OverviewDialog>
  );
}

/** `WriteErrorAlert` with the sharing text of a `422` reason. */
export function SharingWriteError({
  error,
  reloaded,
  shownFields = [],
}: {
  error: OverviewWriteError | null;
  reloaded: boolean;
  shownFields?: readonly string[];
}) {
  const shown =
    error?.kind === "refused"
      ? { ...error, message: sharingRejectionMessage(error.reason) ?? error.message }
      : error;
  return <WriteErrorAlert error={shown} reloaded={reloaded} shownFields={shownFields} />;
}

export function SharingDialogFooter({
  submit,
  pendingLabel,
  pending,
  destructive = false,
  submitDisabled = false,
  closeLabel = "Cancel",
}: {
  /** Label of the submit button; absent when only closing is left. */
  submit?: string;
  pendingLabel?: string;
  pending: boolean;
  destructive?: boolean;
  /** Disables the submit button while a required choice is still open. */
  submitDisabled?: boolean;
  closeLabel?: string;
}) {
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline" className={DIALOG_BUTTON} disabled={pending}>
          {closeLabel}
        </Button>
      </DialogClose>
      {submit === undefined ? null : (
        <Button
          type="submit"
          variant={destructive ? "destructive" : "default"}
          className={DIALOG_BUTTON}
          disabled={pending || submitDisabled}
        >
          {pending ? pendingLabel : submit}
        </Button>
      )}
    </DialogFooter>
  );
}
