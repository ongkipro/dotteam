import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useId, useState, type RefObject } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useReinstateMember } from "../../api/member-admin";
import { memberDisplayName, useMemberCommandFollowUp } from "./member-admin-queries";
import { memberCommandFailure } from "./member-command-failure";
import {
  conflictNotice,
  DIALOG_BUTTON,
  DIALOG_FORM,
  errorNotice,
  MemberCommandNotice,
  MemberDialog,
  NO_NEWER_VERSION_REASON,
  refusalNotice,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SubmitBlockedReason,
  type MemberNotice,
} from "./member-dialog";

export interface ReinstateMemberDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Reinstates a suspended member (TASK-051
 * `POST /api/v1/members/:userId/reinstate`) after a confirmation. One
 * idempotency key per open dialog; `409` reloads the member and stays inline,
 * and when the reload finds no newer version the submit stays off.
 */
export function ReinstateMemberDialog({ member: openedMember, returnFocusRef, onClose }: ReinstateMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [member, setMember] = useState(openedMember);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  /** The `409` reload found no newer version: submitting again can only conflict. */
  const [noNewerVersion, setNoNewerVersion] = useState(false);
  const blockedReasonId = useId();
  const reinstate = useReinstateMember();
  const followUp = useMemberCommandFollowUp();
  const name = memberDisplayName(member);

  async function confirmReinstatement() {
    setNotice(null);
    try {
      await reinstate.mutateAsync({ userId: member.id, expectedVersion: member.version, idempotencyKey });
      toast.success(`${name} is reinstated.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = memberCommandFailure(error, []);
      switch (failure.kind) {
        case "version-conflict": {
          const latest = await followUp.reloadMember(member);
          if (latest !== null) setMember(latest);
          setNoNewerVersion(latest === null);
          setNotice(
            conflictNotice(
              latest === null
                ? "Someone else changed this member. Close this dialog to see the latest version."
                : "Someone else changed this member while this dialog was open. Reinstate again to apply it to the latest version, or cancel.",
            ),
          );
          break;
        }
        case "refusal":
          setNotice(refusalNotice("Not reinstated", failure.message));
          break;
        case "field":
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  const refused = notice?.tone === "refusal";
  return (
    <MemberDialog
      title={`Reinstate ${name}`}
      description="They can sign in again with their current password and see their teams' projects. Projects they still own no longer need a new owner."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      <div className={`${DIALOG_FORM} gap-4`}>
        <ResponsiveDialogBody className="gap-4" />
        <ResponsiveDialogPinned rule="mobile">
          {notice ? <MemberCommandNotice notice={notice} /> : null}
          {!refused && noNewerVersion ? (
            <SubmitBlockedReason id={blockedReasonId}>{NO_NEWER_VERSION_REASON}</SubmitBlockedReason>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                {refused ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
            {refused ? null : (
              <Button
                type="button"
                disabled={reinstate.isPending || noNewerVersion}
                aria-describedby={noNewerVersion ? blockedReasonId : undefined}
                className={DIALOG_BUTTON}
                onClick={() => void confirmReinstatement()}
              >
                {reinstate.isPending ? "Reinstating…" : "Reinstate member"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </div>
    </MemberDialog>
  );
}
