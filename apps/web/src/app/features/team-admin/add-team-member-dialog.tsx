import { formatRoleLabel } from "../../lib/format";
import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { useId, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAddTeamMember } from "../../api/teams";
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

const CHOOSE_MEMBER_MESSAGE = "Choose a member.";

export interface AddTeamMemberDialogProps {
  team: OwnerTeamListItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Adds one active member who is not yet in the team, at the team version the
 * dialog opened with, under one idempotency key per open dialog.
 */
export function AddTeamMemberDialog({ team: openedTeam, returnFocusRef, onClose }: AddTeamMemberDialogProps) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [team, setTeam] = useState(openedTeam);
  const [userId, setUserId] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const directory = useOwnerMemberDirectory();
  const addMember = useAddTeamMember();
  const followUp = useTeamCommandFollowUp();
  const selectId = useId();
  const errorId = useId();

  const candidates =
    directory.status === "ready"
      ? directory.items.filter((member) => member.status === "active" && !member.teamIds.includes(team.id))
      : [];
  const chosen = candidates.find((member) => member.id === userId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    if (chosen === undefined) {
      setFieldError(CHOOSE_MEMBER_MESSAGE);
      return;
    }
    setFieldError(null);
    try {
      const result = await addMember.mutateAsync({
        teamId: team.id,
        userId: chosen.id,
        expectedVersion: team.version,
        idempotencyKey,
      });
      await followUp.committed();
      toast.success(`Added ${memberDisplayName(chosen)} to ${result.team.name}.`);
      onClose();
    } catch (error) {
      await followUp.refused(error);
      const failure = teamCommandFailure(error, "userId");
      switch (failure.kind) {
        case "field":
          setFieldError(failure.message);
          break;
        case "version-conflict": {
          const latest = await followUp.reloadTeam(team);
          if (latest !== null) setTeam(latest);
          setNotice(
            versionConflictNotice(
              latest,
              `It now has ${memberCountLabel(latest?.memberCount ?? 0)}. Add again to update the latest version, or cancel.`,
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

  return (
    <TeamDialog
      title={`Add a member to ${team.name}`}
      description="The member sees the projects this team takes part in."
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
      {directory.status === "ready" && candidates.length === 0 ? (
        <div className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <DataState
              state="empty"
              title="No one to add"
              description="Every active member is already in this team."
            />
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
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
      {directory.status === "ready" && candidates.length > 0 ? (
        <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <div className="grid gap-2">
              <Label htmlFor={selectId} className={fieldError ? "text-destructive" : undefined}>
                Member
              </Label>
              <Select
                value={userId}
                onValueChange={(value) => {
                  setUserId(value);
                  setFieldError(null);
                }}
              >
                <SelectTrigger
                  id={selectId}
                  aria-invalid={fieldError !== null}
                  aria-describedby={fieldError ? errorId : undefined}
                  className="w-full"
                >
                  <SelectValue placeholder="Choose a member" />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((member) => (
                    <SelectItem key={member.id} value={member.id}>
                      {memberDisplayName(member)} · {formatRoleLabel(member.role)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldError ? (
                <p id={errorId} role="alert" className="text-sm text-destructive">
                  {fieldError}
                </p>
              ) : null}
            </div>
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="mobile">
            {notice ? <TeamCommandNotice notice={notice} /> : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={addMember.isPending} className={DIALOG_BUTTON}>
                {addMember.isPending ? "Adding…" : "Add member"}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      ) : null}
    </TeamDialog>
  );
}
