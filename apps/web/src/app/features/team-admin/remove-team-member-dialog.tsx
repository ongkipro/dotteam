import { formatRoleLabel } from "../../lib/format";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useRemoveTeamMember } from "../../api/teams";
import {
  memberCountLabel,
  memberDisplayName,
  useOwnerMemberDirectory,
  useTeamCommandFollowUp,
} from "./team-admin-queries";
import { teamCommandFailure } from "./team-command-failure";
import {
  errorNotice,
  TeamCommandNotice,
  versionConflictNotice,
  type TeamNotice,
} from "./team-command-notice";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  TeamDialog,
} from "./team-dialog";

const STATUS_LABELS: Readonly<Record<OwnerMemberDirectoryItem["status"], string | null>> = {
  active: null,
  suspended: "Suspended",
  removed: "Removed",
};

function memberDetail(member: OwnerMemberDirectoryItem): string {
  const status = STATUS_LABELS[member.status];
  return status ? `${formatRoleLabel(member.role)} · ${status}` : formatRoleLabel(member.role);
}

export interface RemoveTeamMemberDialogProps {
  team: OwnerTeamListItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Removes one member from a team in two steps: choose the member, then
 * confirm. The owner-eligibility refusal (`422`
 * `ACCOUNTABLE_OWNER_OUTSIDE_TEAMS`) shows in the confirmation step with the
 * projects it names; a stale version shows as a conflict notice. One
 * idempotency key per open dialog.
 */
export function RemoveTeamMemberDialog({ team: openedTeam, returnFocusRef, onClose }: RemoveTeamMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [team, setTeam] = useState(openedTeam);
  const [chosen, setChosen] = useState<OwnerMemberDirectoryItem | null>(null);
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const directory = useOwnerMemberDirectory();
  const removeMember = useRemoveTeamMember();
  const followUp = useTeamCommandFollowUp();
  const stepHeadingRef = useRef<HTMLParagraphElement>(null);

  // Each step change moves focus to the step's lead line.
  useEffect(() => {
    stepHeadingRef.current?.focus();
  }, [chosen]);

  const members =
    directory.status === "ready" ? directory.items.filter((member) => member.teamIds.includes(team.id)) : [];

  function choose(member: OwnerMemberDirectoryItem | null) {
    setNotice(null);
    setChosen(member);
  }

  async function confirmRemoval(member: OwnerMemberDirectoryItem) {
    setNotice(null);
    try {
      const result = await removeMember.mutateAsync({
        teamId: team.id,
        userId: member.id,
        expectedVersion: team.version,
        idempotencyKey,
      });
      await followUp.committed();
      toast.success(`Removed ${memberDisplayName(member)} from ${result.team.name}.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = teamCommandFailure(error, "userId");
      switch (failure.kind) {
        case "field":
          setNotice({
            tone: "refusal",
            title: failure.ownerRefusal ? "This member cannot be removed yet" : "Not removed",
            text: failure.message,
          });
          break;
        case "version-conflict": {
          const latest = await followUp.reloadTeam(team);
          if (latest !== null) setTeam(latest);
          setNotice(
            versionConflictNotice(
              latest,
              `It now has ${memberCountLabel(latest?.memberCount ?? 0)}. Remove again to update the latest version, or go back.`,
            ),
          );
          break;
        }
        case "message":
          setNotice(errorNotice(failure.message));
          break;
      }
    }
  }

  const refused = notice?.tone === "refusal";
  return (
    <TeamDialog
      title={`Remove a member from ${team.name}`}
      description="The member leaves this team only; their other teams stay unchanged."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {directory.status === "loading" ? <DataState state="loading" label="Loading members…" rows={2} /> : null}
      {directory.status === "error" ? (
        <DataState
          state="error"
          title="Members could not be loaded."
          onRetry={directory.retry}
          retrying={directory.retrying}
        />
      ) : null}
      {directory.status === "not-owner" ? (
        <DataState state="not-available" title="Only the workspace owner can manage teams." />
      ) : null}
      {directory.status === "ready" && chosen === null ? (
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <p ref={stepHeadingRef} tabIndex={-1} className="font-medium text-foreground outline-none">
              {members.length === 0 ? "This team has no members." : "Choose the member to remove."}
            </p>
            {members.length > 0 ? (
              <ul aria-label={`Members of ${team.name}`} className="divide-y divide-border rounded-lg border border-border">
                {members.map((member) => (
                  <li key={member.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="break-words text-foreground">{memberDisplayName(member)}</span>
                      <span className="text-sm text-text-secondary">{memberDetail(member)}</span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 md:h-8"
                      aria-label={`Remove ${memberDisplayName(member)}`}
                      onClick={() => choose(member)}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule={members.length > 0 ? "always" : "mobile"}>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  Close
                </Button>
              </DialogClose>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      ) : null}
      {directory.status === "ready" && chosen !== null ? (
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            {/* After a refusal the question is gone: the lead line states the outcome above the notice. */}
            <p ref={stepHeadingRef} tabIndex={-1} className="text-foreground outline-none">
              {refused ? (
                <>
                  <strong className="font-semibold">{memberDisplayName(chosen)}</strong> stays in{" "}
                  <strong className="font-semibold">{team.name}</strong>.
                </>
              ) : (
                <>
                  Remove <strong className="font-semibold">{memberDisplayName(chosen)}</strong> from{" "}
                  <strong className="font-semibold">{team.name}</strong>? They lose access to projects they see only
                  through this team.
                </>
              )}
            </p>
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {notice ? <TeamCommandNotice notice={notice} /> : null}
            <DialogFooter>
              <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={() => choose(null)}>
                Back
              </Button>
              {refused ? null : (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={removeMember.isPending}
                  className={DIALOG_BUTTON}
                  onClick={() => void confirmRemoval(chosen)}
                >
                  {removeMember.isPending ? "Removing…" : "Remove member"}
                </Button>
              )}
            </DialogFooter>
          </ResponsiveDialogPinned>
        </div>
      ) : null}
    </TeamDialog>
  );
}
