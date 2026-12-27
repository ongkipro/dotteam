import { MEMBER_ADMIN_REASONS, MEMBER_OWNED_PROJECTS_MAX } from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useId, useMemo, useState, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useMemberOwnedProjects, useRemoveMember } from "../../api/member-admin";
import {
  isForbidden,
  memberDisplayName,
  useMemberCommandFollowUp,
  useWholeOwnerDirectory,
  useWholeTeamList,
} from "./member-admin-queries";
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
import {
  ProjectTransferFields,
  ReasonField,
  reasonError,
  transferCandidates,
  transfersOf,
  type TransferChoices,
} from "./offboarding-fields";

export interface RemoveMemberDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Removes a member for good (TASK-051 `POST /api/v1/members/:userId/remove`):
 * one eligible new owner per open project they own and a required audited
 * reason. A project created for the member behind the open dialog comes back
 * as `422 TRANSFER_REQUIRED`; the dialog reloads the list and asks for that
 * owner too. One idempotency key per open dialog. A `409` whose reload finds
 * no newer version keeps the submit off; a `403` on any read, the
 * owned-projects read included, shows the not-owner state.
 */
export function RemoveMemberDialog({ member: openedMember, returnFocusRef, onClose }: RemoveMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [member, setMember] = useState(openedMember);
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | null>(null);
  const [choices, setChoices] = useState<TransferChoices>({});
  const [showMissing, setShowMissing] = useState(false);
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  /** A refusal retrying cannot fix: only Close stays. */
  const [blocked, setBlocked] = useState(false);
  /** The `409` reload found no newer version: submitting again can only conflict. */
  const [noNewerVersion, setNoNewerVersion] = useState(false);
  const blockedReasonId = useId();
  const owned = useMemberOwnedProjects(member.id);
  const directory = useWholeOwnerDirectory();
  const teams = useWholeTeamList();
  const removeMember = useRemoveMember();
  const followUp = useMemberCommandFollowUp();
  const name = memberDisplayName(member);

  const teamNames = useMemo(
    () => new Map(teams.status === "ready" ? teams.items.map((team) => [team.id, team.name] as const) : []),
    [teams],
  );
  const candidatesOf = useMemo(
    () => transferCandidates(directory.status === "ready" ? directory.items : [], member.id, teamNames),
    [directory, member.id, teamNames],
  );

  const projects = owned.data?.items ?? [];
  const tooMany = owned.data?.truncated === true;

  async function confirmRemoval() {
    setNotice(null);
    const invalidReason = reasonError(reason);
    const transfers = transfersOf(projects, choices, candidatesOf);
    setReasonMessage(invalidReason);
    setShowMissing(transfers === null);
    if (invalidReason !== null || transfers === null) return;
    try {
      await removeMember.mutateAsync({
        userId: member.id,
        reason: reason.trim(),
        expectedVersion: member.version,
        transfers,
        idempotencyKey,
      });
      toast.success(`${name} is removed.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = memberCommandFailure(error, ["reason", "transfers"]);
      switch (failure.kind) {
        case "field":
          if (failure.field === "reason") {
            setReasonMessage(failure.message);
            break;
          }
          // Projects or eligibility changed behind the dialog: show the current ones.
          {
            const [, latest] = await Promise.all([owned.refetch(), followUp.reloadMember(member)]);
            if (latest !== null) setMember(latest);
          }
          setShowMissing(true);
          setNotice(
            refusalNotice(
              failure.reason === MEMBER_ADMIN_REASONS.transferRequired
                ? "Every open project needs a new owner"
                : "A new owner cannot take over",
              failure.message,
            ),
          );
          break;
        case "version-conflict": {
          const [, latest] = await Promise.all([owned.refetch(), followUp.reloadMember(member)]);
          if (latest !== null) setMember(latest);
          setNoNewerVersion(!failure.ownedProjectsChanged && latest === null);
          setNotice(
            conflictNotice(
              failure.ownedProjectsChanged
                ? "A project this member owns changed. Review the new owners, then remove again."
                : latest === null
                  ? "Someone else changed this member. Close this dialog to see the latest version."
                  : "Someone else changed this member while this dialog was open. Remove again to apply it to the latest version, or cancel.",
            ),
          );
          break;
        }
        case "refusal":
          setBlocked(true);
          setNotice(refusalNotice("Not removed", failure.message));
          break;
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  const loading = owned.isPending || directory.status === "loading" || teams.status === "loading";
  const notOwner =
    isForbidden(owned.error) || directory.status === "not-owner" || teams.status === "not-owner";
  const loadError = owned.isError || directory.status === "error" || teams.status === "error";
  const refused = blocked || tooMany;
  const noCandidate = projects.some((project) => candidatesOf(project).length === 0);

  function retryLoad() {
    if (owned.isError) void owned.refetch();
    if (directory.status === "error") directory.retry();
    if (teams.status === "error") teams.retry();
  }

  return (
    <MemberDialog
      title={`Remove ${name}`}
      description="Removal is permanent: they lose access at once, leave every team and cannot be reinstated. Their past work and audit history stay."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {notOwner ? <NotOwnerState /> : null}
      {!notOwner && loadError ? (
        <DataState
          state="error"
          title="The projects and possible new owners could not be loaded."
          onRetry={retryLoad}
          retrying={owned.isFetching}
        />
      ) : null}
      {!notOwner && !loadError && loading ? (
        <DataState state="loading" className={STILL_LOADING_STATE} label="Loading owned projects…" rows={2} />
      ) : null}
      {!notOwner && !loadError && !loading ? (
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            {projects.length === 0 ? (
              <p className="text-foreground">{name} owns no open projects.</p>
            ) : refused ? null : (
              <ProjectTransferFields
                projects={projects}
                candidatesOf={candidatesOf}
                choices={choices}
                onChoose={(projectId, ownerUserId) => setChoices((current) => ({ ...current, [projectId]: ownerUserId }))}
                showMissing={showMissing}
                disabled={removeMember.isPending}
              />
            )}
            {refused ? null : (
              <ReasonField
                value={reason}
                onChange={(value) => {
                  setReason(value);
                  if (reasonMessage !== null) setReasonMessage(reasonError(value));
                }}
                error={reasonMessage}
                disabled={removeMember.isPending}
                hint="Recorded in the audit log with the removal."
              />
            )}
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule={projects.length > 0 && !refused ? "always" : "mobile"}>
            {tooMany ? (
              <MemberCommandNotice
                notice={refusalNotice(
                  "Too many projects for one removal",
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
                  disabled={removeMember.isPending || owned.isFetching || noCandidate || noNewerVersion}
                  aria-describedby={noNewerVersion ? blockedReasonId : undefined}
                  className={DIALOG_BUTTON}
                  onClick={() => void confirmRemoval()}
                >
                  {removeMember.isPending ? "Removing…" : "Remove member"}
                </Button>
              )}
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      ) : null}
    </MemberDialog>
  );
}
