import { MEMBER_OWNED_PROJECTS_MAX } from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useId, useState, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMemberOwnedProjects, useSuspendMember } from "../../api/member-admin";
import { isForbidden, memberDisplayName, useMemberCommandFollowUp } from "./member-admin-queries";
import { memberCommandFailure } from "./member-command-failure";
import {
  conflictNotice,
  DIALOG_BUTTON,
  DIALOG_FORM,
  STILL_LOADING_STATE,
  errorNotice,
  MemberCommandNotice,
  MemberDialog,
  NO_NEWER_VERSION_REASON,
  NotOwnerState,
  refusalNotice,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  SubmitBlockedReason,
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
 * member and stays inline, and when the reload finds no newer version the
 * submit stays off. A `403` on the owned-projects read shows the not-owner state.
 */
export function SuspendMemberDialog({ member: openedMember, returnFocusRef, onClose }: SuspendMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [member, setMember] = useState(openedMember);
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  /** The `409` reload found no newer version: submitting again can only conflict. */
  const [noNewerVersion, setNoNewerVersion] = useState(false);
  const blockedReasonId = useId();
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
          setNoNewerVersion(latest === null);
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
  const notOwner = owned.isError && isForbidden(owned.error);
  return (
    <MemberDialog
      title={`Suspend ${name}`}
      description="They are signed out at once and cannot sign in until you reinstate them. Their open recovery links stop working."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {owned.isPending ? <DataState state="loading" className={STILL_LOADING_STATE} label="Loading owned projects…" rows={2} /> : null}
      {notOwner ? <NotOwnerState /> : null}
      {owned.isError && !notOwner ? (
        <DataState
          state="error"
          title="The projects this member owns could not be loaded."
          onRetry={() => void owned.refetch()}
          retrying={owned.isFetching}
        />
      ) : null}
      {owned.isSuccess ? (
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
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
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule={projects.length > 0 ? "always" : "mobile"}>
            {tooMany ? (
              <MemberCommandNotice
                notice={refusalNotice(
                  "Too many projects for one suspension",
                  `${name} owns more than ${MEMBER_OWNED_PROJECTS_MAX} open projects. Reassign some on their project pages first.`,
                )}
              />
            ) : null}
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
                  variant="destructive"
                  disabled={suspend.isPending || owned.isFetching || noNewerVersion}
                  aria-describedby={noNewerVersion ? blockedReasonId : undefined}
                  className={DIALOG_BUTTON}
                  onClick={() => void confirmSuspension()}
                >
                  {suspend.isPending ? "Suspending…" : "Suspend member"}
                </Button>
              )}
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      ) : null}
    </MemberDialog>
  );
}
