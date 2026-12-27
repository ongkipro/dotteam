import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { identityRefusal, issueRecoveryLink } from "./identity-request";
import { memberDisplayName, useMemberCommandFollowUp } from "./member-admin-queries";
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
import { OneTimeLink } from "./one-time-link";

/** DEC-032: recovery links expire after 60 minutes (the Worker's value wins when it sends one). */
const DEFAULT_RECOVERY_TTL_SECONDS = 60 * 60;

function expiryText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export interface RecoveryLinkDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Confirms, then issues a one-time recovery link for another active member
 * (TASK-008 `POST /api/auth/recovery/issue`). The reset URL is held only in
 * this component's state, shown once with a copy button, and dropped when the
 * dialog closes (the page unmounts it).
 */
export function RecoveryLinkDialog({ member, returnFocusRef, onClose }: RecoveryLinkDialogProps) {
  const queryClient = useQueryClient();
  const followUp = useMemberCommandFollowUp();
  const [issued, setIssued] = useState<{ resetUrl: string; expiresInSeconds: number } | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const name = memberDisplayName(member);

  useEffect(() => {
    if (issued !== null) copyButtonRef.current?.focus();
  }, [issued]);

  async function issue() {
    setNotice(null);
    setPending(true);
    const result = await issueRecoveryLink(queryClient, member.id);
    setPending(false);
    if (result.ok) {
      setIssued({
        resetUrl: result.data.resetUrl,
        expiresInSeconds: result.data.expiresInSeconds ?? DEFAULT_RECOVERY_TTL_SECONDS,
      });
      return;
    }
    await followUp.refusedWithStatus(result.failure.status);
    const { message } = identityRefusal(result.failure);
    setNotice(
      result.failure.status === 404 || result.failure.status === 409
        ? refusalNotice("No link issued", message)
        : errorNotice(message),
    );
  }

  if (issued !== null) {
    return (
      <MemberDialog
        title="Recovery link"
        description={
          <>
            Hand this link to <strong className="font-semibold text-foreground">{name}</strong> yourself. DotTeam sends no
            email.
          </>
        }
        returnFocusRef={returnFocusRef}
        onClose={onClose}
      >
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <OneTimeLink
              label="Recovery link"
              url={issued.resetUrl}
              copyButtonRef={copyButtonRef}
              note={`Shown only once: it disappears when you close this dialog. It sets a new password once and expires in ${expiryText(issued.expiresInSeconds)}.`}
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" className={DIALOG_BUTTON}>
                  Done
                </Button>
              </DialogClose>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      </MemberDialog>
    );
  }

  const refused = notice?.tone === "refusal";
  return (
    <MemberDialog
      title="Issue recovery link"
      description={
        <>
          Create a one-time link that lets <strong className="font-semibold text-foreground">{name}</strong> (
          {member.email}) choose a new password. It works once and expires after 60 minutes.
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
              <Button type="button" disabled={pending} className={DIALOG_BUTTON} onClick={() => void issue()}>
                {pending ? "Issuing…" : "Issue recovery link"}
              </Button>
            )}
          </DialogFooter>
        </ResponsiveDialogPinned>
      </div>
    </MemberDialog>
  );
}
