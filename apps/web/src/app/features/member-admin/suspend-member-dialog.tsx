import { MEMBER_OWNED_PROJECTS_MAX } from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useState, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMemberOwnedProjects, useSuspendMember } from "../../api/member-admin";
import { memberDisplayName, useMemberCommandFollowUp } from "./member-admin-queries";
import { memberCommandFailure } from "./member-command-failure";
import {
  conflictNotice,
  DIALOG_BUTTON,
  STILL_LOADING_STATE,
  errorNotice,
  MemberCommandNotice,
  MemberDialog,
  refusalNotice,
  type MemberNotice,
} from "./member-dialog";
import { OwnedProjectList, ReasonField, reasonError } from "./offboarding-fields";

export interface SuspendMemberDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Suspends an active member (TASK-051 `POST /api/v1/members/:userId/suspend`)
 * after a confirmation that lists the open projects they own, with a required
 * audited reason. One idempotency key per open dialog; `409` reloads the
 * member and stays inline.
 */
export function SuspendMemberDialog({ member: openedMember, returnFocusRef, onClose }: SuspendMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [member, setMember] = useState(openedMember);
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  const owned = useMemberOwnedProjects(member.id);
  const suspend = useSuspendMember();
  const followUp = useMemberCommandFollowUp();
  const name = memberDisplayName(member);

  async function confirmSuspension() {
    setNotice(null);
    const invalidReason = reasonError(reason);
    setReasonMessage(invalidReason);
    if (invalidReason !== null) return;
    try {
      await suspend.mutateAsync({ userId: member.id, reason: reason.trim(), expectedVersion: member.version, idempotencyKey });
      toast.success(`${name} is suspended.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = memberCommandFailure(error, ["reason"]);
      switch (failure.kind) {
        case "field":
          setReasonMessage(failure.message);
          break;
        case "version-conflict": {
          if (failure.ownedProjectsChanged) {
            await owned.refetch();
            setNotice(
              conflictNotice("The projects this member owns changed. Review the list, then suspend again."),
            );
            break;
          }
          const latest = await followUp.reloadMember(member);
          if (latest !== null) setMember(latest);
          setNotice(
            conflictNotice(
              latest === null
                ? "Someone else changed this member. Close this dialog to see the latest version."
                : "Someone else changed this member while this dialog was open. Suspend again to apply it to the latest version, or cancel.",
            ),
          );
          break;
        }
        case "refusal":
          setNotice(refusalNotice("Not suspended", failure.message));
          break;
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  const projects = owned.data?.items ?? [];
  const tooMany = owned.data?.truncated === true;
  const refused = notice?.tone === "refusal" || tooMany;
  return (
    <MemberDialog
      title={`Suspend ${name}`}
      description="They are signed out at once and cannot sign in until you reinstate them. Their open recovery links stop working."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {owned.isPending ? <DataState state="loading" className={STILL_LOADING_STATE} label="Loading owned projects…" rows={2} /> : null}
      {owned.isError ? (
        <DataState
          state="error"
          title="The projects this member owns could not be loaded."
          onRetry={() => void owned.refetch()}
          retrying={owned.isFetching}
        />
      ) : null}
      {owned.isSuccess ? (
        <div className="flex flex-col gap-4">
          {projects.length === 0 ? (
            <p className="text-foreground">{name} owns no open projects.</p>
          ) : (
            <div className="grid gap-2">
              <p className="text-foreground">
                {projects.length === 1
                  ? "This project they own will need a new owner. If it is active, it goes on hold."
                  : `These ${projects.length} projects they own will need a new owner. Active ones go on hold.`}
              </p>
              <OwnedProjectList projects={projects} label={`Projects ${name} owns`} />
            </div>
          )}
          {tooMany ? (
            <MemberCommandNotice
              notice={refusalNotice(
                "Too many projects for one suspension",
                `${name} owns more than ${MEMBER_OWNED_PROJECTS_MAX} open projects. Reassign some on their project pages first.`,
              )}
            />
          ) : null}
          {refused ? null : (
            <ReasonField
              value={reason}
              onChange={(value) => {
                setReason(value);
                if (reasonMessage !== null) setReasonMessage(reasonError(value));
              }}
              error={reasonMessage}
              disabled={suspend.isPending}
              hint="Recorded in the audit log with the suspension."
            />
          )}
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
                disabled={suspend.isPending || owned.isFetching}
                className={DIALOG_BUTTON}
                onClick={() => void confirmSuspension()}
              >
                {suspend.isPending ? "Suspending…" : "Suspend member"}
              </Button>
            )}
          </DialogFooter>
        </div>
      ) : null}
    </MemberDialog>
  );
}
