import { ROLE_LABELS } from "@dotteam/shared";
import { formatRoleLabel } from "../../lib/format";
import {
  ASSIGNABLE_MEMBER_ROLES,
  MEMBER_ADMIN_REASONS,
  MEMBER_OWNED_PROJECTS_MAX,
  type AssignableMemberRole,
} from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useId, useMemo, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useChangeMemberRole, useMemberOwnedProjects } from "../../api/member-admin";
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
  transferCandidates,
  transfersOf,
  type TransferChoices,
} from "./offboarding-fields";

const CHOOSE_ROLE_MESSAGE = "Choose a new role.";

function isAssignableRole(value: string): value is AssignableMemberRole {
  return (ASSIGNABLE_MEMBER_ROLES as readonly string[]).includes(value);
}

export interface ChangeRoleDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Changes an active member's role among Director, CTO and Staff (TASK-051
 * `PUT /api/v1/members/:userId/role`). Staff cannot own projects, so a
 * demotion to Staff names one eligible new owner per open project the member
 * owns. One idempotency key per open dialog. A `409` whose reload finds no
 * newer version keeps the submit off; a `403` on any read, the owned-projects
 * read included, shows the not-owner state.
 */
export function ChangeRoleDialog({ member: openedMember, returnFocusRef, onClose }: ChangeRoleDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [member, setMember] = useState(openedMember);
  const [role, setRole] = useState("");
  const [roleMessage, setRoleMessage] = useState<string | null>(null);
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
  const changeRole = useChangeMemberRole();
  const followUp = useMemberCommandFollowUp();
  const selectId = useId();
  const roleErrorId = useId();
  const name = memberDisplayName(member);

  const teamNames = useMemo(
    () => new Map(teams.status === "ready" ? teams.items.map((team) => [team.id, team.name] as const) : []),
    [teams],
  );
  const candidatesOf = useMemo(
    () => transferCandidates(directory.status === "ready" ? directory.items : [], member.id, teamNames),
    [directory, member.id, teamNames],
  );
  const roleChoices = ASSIGNABLE_MEMBER_ROLES.filter((candidate) => candidate !== member.role);
  /** Only a demotion to Staff moves projects (Directors and CTOs may own them). */
  const demotes = role === "staff" && member.role !== "staff";
  const projects = owned.data?.items ?? [];
  const transfersLoading =
    demotes && (owned.isPending || directory.status === "loading" || teams.status === "loading");
  const transfersError =
    demotes && (owned.isError || directory.status === "error" || teams.status === "error");
  const tooMany = demotes && owned.data?.truncated === true;
  const noCandidate = demotes && projects.some((project) => candidatesOf(project).length === 0);
  const notOwner =
    isForbidden(owned.error) || directory.status === "not-owner" || teams.status === "not-owner";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    if (!isAssignableRole(role) || role === member.role) {
      setRoleMessage(CHOOSE_ROLE_MESSAGE);
      return;
    }
    setRoleMessage(null);
    const transfers = demotes ? transfersOf(projects, choices, candidatesOf) : [];
    setShowMissing(transfers === null);
    if (transfers === null) return;
    try {
      await changeRole.mutateAsync({ userId: member.id, role, expectedVersion: member.version, transfers, idempotencyKey });
      toast.success(`${name} is now ${ROLE_LABELS[role]}.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = memberCommandFailure(error, ["role", "transfers"]);
      switch (failure.kind) {
        case "field": {
          if (failure.field === "role") {
            setRoleMessage(failure.message);
            break;
          }
          // Projects or eligibility changed behind the dialog: show the current ones.
          const [, latest] = await Promise.all([owned.refetch(), followUp.reloadMember(member)]);
          if (latest !== null) setMember(latest);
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
        }
        case "version-conflict": {
          const [, latest] = await Promise.all([owned.refetch(), followUp.reloadMember(member)]);
          if (latest !== null) setMember(latest);
          setNoNewerVersion(!failure.ownedProjectsChanged && latest === null);
          setNotice(
            conflictNotice(
              failure.ownedProjectsChanged
                ? "A project this member owns changed. Review the new owners, then save again."
                : latest === null
                  ? "Someone else changed this member. Close this dialog to see the latest version."
                  : `Someone else changed this member while this dialog was open. They are now ${ROLE_LABELS[latest.role]}. Save again to apply your choice to the latest version, or cancel.`,
            ),
          );
          break;
        }
        case "refusal":
          setBlocked(true);
          setNotice(refusalNotice("Role not changed", failure.message));
          break;
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  function retryTransfers() {
    if (owned.isError) void owned.refetch();
    if (directory.status === "error") directory.retry();
    if (teams.status === "error") teams.retry();
  }

  return (
    <MemberDialog
      title={`Change role of ${name}`}
      description={`Current role: ${formatRoleLabel(member.role)}. Directors and CTOs lead their teams' projects; Staff work on assigned tasks and cannot own projects.`}
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {notOwner ? (
        <NotOwnerState />
      ) : (
        <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            {blocked ? null : (
              <div className="grid gap-2">
                <Label htmlFor={selectId} className={roleMessage ? "text-destructive" : undefined}>
                  New role
                </Label>
                <Select
                  value={role}
                  disabled={changeRole.isPending}
                  onValueChange={(value) => {
                    setRole(value);
                    setRoleMessage(null);
                    setShowMissing(false);
                    setNotice(null);
                  }}
                >
                  <SelectTrigger
                    id={selectId}
                    aria-invalid={roleMessage !== null}
                    aria-describedby={roleMessage ? roleErrorId : undefined}
                    className="w-full"
                  >
                    <SelectValue placeholder="Choose a role" />
                  </SelectTrigger>
                  <SelectContent>
                    {roleChoices.map((candidate) => (
                      <SelectItem key={candidate} value={candidate}>
                        {formatRoleLabel(candidate)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {roleMessage ? (
                  <p id={roleErrorId} role="alert" className="text-sm text-destructive">
                    {roleMessage}
                  </p>
                ) : null}
              </div>
            )}
            {!blocked && transfersError ? (
              <DataState
                state="error"
                title="The projects and possible new owners could not be loaded."
                onRetry={retryTransfers}
                retrying={owned.isFetching}
              />
            ) : null}
            {!blocked && !transfersError && transfersLoading ? (
              <DataState state="loading" className={STILL_LOADING_STATE} label="Loading owned projects…" rows={2} />
            ) : null}
            {!blocked && demotes && !transfersLoading && !transfersError && !tooMany && projects.length > 0 ? (
              <>
                <p className="text-foreground">Choose who takes over each open project {name} owns.</p>
                <ProjectTransferFields
                  projects={projects}
                  candidatesOf={candidatesOf}
                  choices={choices}
                  onChoose={(projectId, ownerUserId) => setChoices((current) => ({ ...current, [projectId]: ownerUserId }))}
                  showMissing={showMissing}
                  disabled={changeRole.isPending}
                />
              </>
            ) : null}
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule={demotes && projects.length > 0 && !blocked ? "always" : "mobile"}>
            {!blocked && tooMany ? (
              <MemberCommandNotice
                notice={refusalNotice(
                  "Too many projects for one role change",
                  `${name} owns more than ${MEMBER_OWNED_PROJECTS_MAX} open projects. Reassign some on their project pages first.`,
                )}
              />
            ) : null}
            {notice ? <MemberCommandNotice notice={notice} /> : null}
            {!blocked && noNewerVersion ? (
              <SubmitBlockedReason id={blockedReasonId}>{NO_NEWER_VERSION_REASON}</SubmitBlockedReason>
            ) : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  {blocked ? "Close" : "Cancel"}
                </Button>
              </DialogClose>
              {blocked ? null : (
                <Button
                  type="submit"
                  disabled={
                    changeRole.isPending ||
                    transfersLoading ||
                    transfersError ||
                    tooMany ||
                    noCandidate ||
                    noNewerVersion ||
                    (demotes && owned.isFetching)
                  }
                  aria-describedby={noNewerVersion ? blockedReasonId : undefined}
                  className={DIALOG_BUTTON}
                >
                  {changeRole.isPending ? "Saving…" : "Save role"}
                </Button>
              )}
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      )}
    </MemberDialog>
  );
}
