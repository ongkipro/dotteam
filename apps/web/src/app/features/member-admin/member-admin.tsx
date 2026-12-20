import type { InvitationListItem, OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { sessionQueryKeys } from "../session/session-query";
import { ChangeRoleDialog } from "./change-role-dialog";
import { EditTeamsDialog } from "./edit-teams-dialog";
import { InvitationTable } from "./invitation-table";
import { InviteDialog } from "./invite-dialog";
import { useInvitationRows, useOwnerMemberRows, useWholeTeamList } from "./member-admin-queries";
import { STILL_LOADING_STATE } from "./member-dialog";
import { MemberTable, type MemberRowAction } from "./member-table";
import { RecoveryLinkDialog } from "./recovery-link-dialog";
import { ReinstateMemberDialog } from "./reinstate-member-dialog";
import { RemoveMemberDialog } from "./remove-member-dialog";
import { RevokeInvitationDialog } from "./revoke-invitation-dialog";
import { SuspendMemberDialog } from "./suspend-member-dialog";

type OpenDialog =
  | { kind: "invite" }
  | { kind: "revoke-invitation"; invitation: InvitationListItem }
  | { kind: MemberRowAction; member: OwnerMemberDirectoryItem };

/** Shown when the API no longer treats the caller as `owner`: the neutral shell wording, no data. */
const NOT_AVAILABLE_TITLE = "This page is not available.";

/**
 * Members settings (`ui.member-admin`, TASK-047, AC-02): the `owner` lists
 * members and invitations, invites people and revokes invitations, issues
 * recovery links, changes roles and teams, suspends, reinstates and removes
 * members, through one dialog at a time. A dialog is mounted only while open,
 * so closing it drops its state, including a one-time URL. The route renders
 * this for `owner` only; a `403` or non-owner answer still shows nothing.
 */
export function MemberAdmin() {
  const members = useOwnerMemberRows();
  const invitations = useInvitationRows();
  const teams = useWholeTeamList();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const inviteButtonRef = useRef<HTMLButtonElement>(null);
  const invitationsHeadingId = useId();
  const notOwner =
    members.state.status === "not-owner" ||
    invitations.state.status === "not-owner" ||
    teams.status === "not-owner";

  // The API says the role changed: re-check `/api/v1/me` so the shell follows.
  useEffect(() => {
    if (notOwner) {
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
    }
  }, [notOwner, queryClient]);

  const teamNames = useMemo(
    () => new Map(teams.status === "ready" ? teams.items.map((team) => [team.id, team.name] as const) : []),
    [teams],
  );

  if (notOwner) {
    return <DataState state="not-available" title={NOT_AVAILABLE_TITLE} />;
  }

  function openInvite() {
    returnFocusRef.current = inviteButtonRef.current;
    setDialog({ kind: "invite" });
  }

  function openMemberAction(action: MemberRowAction, member: OwnerMemberDirectoryItem, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger;
    setDialog({ kind: action, member });
  }

  function openRevoke(invitation: InvitationListItem, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger;
    setDialog({ kind: "revoke-invitation", invitation });
  }

  const closeDialog = () => setDialog(null);
  const memberState = members.state;
  const memberListLoading = memberState.status === "loading" || (memberState.status === "ready" && teams.status === "loading");
  const memberListError = memberState.status === "error" || teams.status === "error";

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-foreground md:text-2xl">Members</h1>
        <Button ref={inviteButtonRef} type="button" className="h-11 md:h-9" onClick={openInvite}>
          <UserPlus aria-hidden="true" />
          Invite member
        </Button>
      </div>

      {memberListError ? (
        <DataState
          state="error"
          title="Members could not be loaded."
          onRetry={() => {
            if (memberState.status === "error") memberState.retry();
            if (teams.status === "error") teams.retry();
          }}
          retrying={(memberState.status === "error" && memberState.retrying) || (teams.status === "error" && teams.retrying)}
        />
      ) : null}
      {!memberListError && memberListLoading ? <DataState state="loading" className={STILL_LOADING_STATE} label="Loading members…" rows={4} /> : null}
      {!memberListError && memberState.status === "ready" && teams.status === "ready" ? (
        <div className="flex flex-col gap-3">
          <MemberTable members={memberState.items} teamNames={teamNames} onAction={openMemberAction} />
          {members.nextPageFailed ? (
            <p role="alert" className="text-sm text-destructive">
              More members could not be loaded. Try again.
            </p>
          ) : null}
          {members.hasNextPage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                disabled={members.isFetchingNextPage}
                onClick={members.fetchNextPage}
              >
                {members.isFetchingNextPage ? "Loading…" : "Load more members"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <section aria-labelledby={invitationsHeadingId} className="flex flex-col gap-3">
        <h2 id={invitationsHeadingId} className="text-lg font-semibold text-foreground">
          Invitations
        </h2>
        {invitations.state.status === "loading" ? (
          <DataState state="loading" className={STILL_LOADING_STATE} label="Loading invitations…" rows={2} />
        ) : null}
        {invitations.state.status === "error" ? (
          <DataState
            state="error"
            title="Invitations could not be loaded."
            onRetry={invitations.state.retry}
            retrying={invitations.state.retrying}
          />
        ) : null}
        {invitations.state.status === "ready" && invitations.state.items.length === 0 ? (
          <DataState
            state="empty"
            title="No invitations yet"
            description="Invite a member to create a one-time link you hand over yourself."
          />
        ) : null}
        {invitations.state.status === "ready" && invitations.state.items.length > 0 ? (
          <>
            <InvitationTable invitations={invitations.state.items} onRevoke={openRevoke} />
            {invitations.nextPageFailed ? (
              <p role="alert" className="text-sm text-destructive">
                More invitations could not be loaded. Try again.
              </p>
            ) : null}
            {invitations.hasNextPage ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 md:h-9"
                  disabled={invitations.isFetchingNextPage}
                  onClick={invitations.fetchNextPage}
                >
                  {invitations.isFetchingNextPage ? "Loading…" : "Load more invitations"}
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </section>

      {dialog?.kind === "invite" ? <InviteDialog returnFocusRef={returnFocusRef} onClose={closeDialog} /> : null}
      {dialog?.kind === "revoke-invitation" ? (
        <RevokeInvitationDialog invitation={dialog.invitation} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "issue-recovery" ? (
        <RecoveryLinkDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "change-role" ? (
        <ChangeRoleDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "edit-teams" ? (
        <EditTeamsDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "suspend" ? (
        <SuspendMemberDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "reinstate" ? (
        <ReinstateMemberDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "remove" ? (
        <RemoveMemberDialog member={dialog.member} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
    </>
  );
}
