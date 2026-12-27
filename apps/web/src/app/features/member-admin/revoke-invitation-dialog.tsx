import type { InvitationListItem } from "@dotteam/shared/contracts/members";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { identityRefusal, revokeInvitation } from "./identity-request";
import { useMemberCommandFollowUp } from "./member-admin-queries";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  errorNotice,
  MemberCommandNotice,
  MemberDialog,
  refusalNotice,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  type MemberNotice,
} from "./member-dialog";

export interface RevokeInvitationDialogProps {
  invitation: InvitationListItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Confirms, then revokes a pending invitation (TASK-008
 * `POST /api/auth/invitation/revoke`); its link stops working at once. An
 * invitation that is no longer pending is refused inline (`409`).
 */
export function RevokeInvitationDialog({ invitation, returnFocusRef, onClose }: RevokeInvitationDialogProps) {
  const queryClient = useQueryClient();
  const followUp = useMemberCommandFollowUp();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<MemberNotice | null>(null);

  async function confirmRevoke() {
    setNotice(null);
    setPending(true);
    const result = await revokeInvitation(queryClient, invitation.id);
    setPending(false);
    if (result.ok) {
      await followUp.invitationsChanged();
      toast.success(`Invitation for ${invitation.email} revoked.`);
      onClose();
      return;
    }
    await followUp.refusedWithStatus(result.failure.status);
    const { message } = identityRefusal(result.failure);
    if (result.failure.status === 404 || result.failure.status === 409) {
      // The list is out of date: show the invitation's current status behind the dialog.
      await followUp.invitationsChanged();
      setNotice(refusalNotice("Not revoked", message));
    } else {
      setNotice(errorNotice(message));
    }
  }

  const refused = notice?.tone === "refusal";
  return (
    <MemberDialog
      title="Revoke invitation"
      description={
        <>
          Revoke the invitation for <strong className="font-semibold text-foreground">{invitation.email}</strong>? Its
          link stops working at once. You can invite this email again afterwards.
        </>
      }
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      <div className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4" />
        <ResponsiveDialogPinned rule="mobile">
          {notice ? <MemberCommandNotice notice={notice} /> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                {refused ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
            {refused ? null : (
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                className={DIALOG_BUTTON}
                onClick={() => void confirmRevoke()}
              >
                {pending ? "Revoking…" : "Revoke invitation"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </div>
    </MemberDialog>
  );
}
