import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { toast } from "sonner";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { useAddTeamMember, useRemoveTeamMember } from "../../api/teams";
import {
  memberDisplayName,
  useMemberCommandFollowUp,
  useWholeOwnerDirectory,
  useWholeTeamList,
} from "./member-admin-queries";
import { memberCommandFailure } from "./member-command-failure";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  STILL_LOADING_STATE,
  MemberCommandNotice,
  MemberDialog,
  refusalNotice,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  type MemberNotice,
} from "./member-dialog";

type TeamChange = { kind: "add" | "remove"; team: OwnerTeamListItem };

export interface EditTeamsDialogProps {
  member: OwnerMemberDirectoryItem;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/**
 * Edits the teams of an active member through the TASK-040 team-membership
 * commands: one add or remove per changed team, each at the team version the
 * list loaded and under its own idempotency key, kept for this open dialog so
 * a retry of the same change reuses it. Teams are separate records, so the
 * changes are applied one by one; a refused change (for example a removal
 * that would leave a project's accountable owner outside its teams) is named
 * inline and the rest stay applied.
 */
export function EditTeamsDialog({ member: openedMember, returnFocusRef, onClose }: EditTeamsDialogProps) {
  const directory = useWholeOwnerDirectory();
  const teams = useWholeTeamList();
  const addMember = useAddTeamMember();
  const removeMember = useRemoveTeamMember();
  const followUp = useMemberCommandFollowUp();
  const keys = useRef(new Map<string, string>());
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(openedMember.teamIds));
  const [notice, setNotice] = useState<MemberNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const legendId = useId();

  // The member's current teams, as the directory holds them now.
  const member =
    directory.status === "ready" ? (directory.items.find((row) => row.id === openedMember.id) ?? openedMember) : openedMember;
  const name = memberDisplayName(member);

  function keyFor(change: TeamChange): string {
    const id = `${change.kind}:${change.team.id}`;
    let key = keys.current.get(id);
    if (key === undefined) {
      key = crypto.randomUUID();
      keys.current.set(id, key);
    }
    return key;
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (teams.status !== "ready") return;
    setNotice(null);
    const current = new Set(member.teamIds);
    const changes: TeamChange[] = teams.items.flatMap((team): TeamChange[] => {
      if (selected.has(team.id) && !current.has(team.id)) return [{ kind: "add", team }];
      if (!selected.has(team.id) && current.has(team.id)) return [{ kind: "remove", team }];
      return [];
    });
    if (changes.length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    const refusals: string[] = [];
    let applied = 0;
    for (const change of changes) {
      const variables = {
        teamId: change.team.id,
        userId: member.id,
        expectedVersion: change.team.version,
        idempotencyKey: keyFor(change),
      };
      try {
        await (change.kind === "add" ? addMember.mutateAsync(variables) : removeMember.mutateAsync(variables));
        applied += 1;
      } catch (error) {
        await followUp.refused(error);
        const failure = memberCommandFailure(error, ["userId"]);
        const message =
          failure.kind === "version-conflict"
            ? "This team changed meanwhile. Save again to apply your choice to its latest version."
            : failure.message;
        refusals.push(`${change.team.name}: ${message}`);
      }
    }
    if (applied > 0) await followUp.teamsChanged();
    if (refusals.length > 0) await followUp.teamsRefused();
    setSaving(false);
    if (refusals.length === 0) {
      toast.success(`Teams of ${name} updated.`);
      onClose();
      return;
    }
    setNotice(
      refusalNotice(
        applied > 0 ? "Some team changes were not saved" : "Team changes not saved",
        refusals.join(" "),
      ),
    );
  }

  function toggle(teamId: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(teamId);
      else next.delete(teamId);
      return next;
    });
  }

  const loading = directory.status === "loading" || teams.status === "loading";
  const loadError = directory.status === "error" || teams.status === "error";
  return (
    <MemberDialog
      title={`Edit teams of ${name}`}
      description="Members see the projects their teams take part in."
      returnFocusRef={returnFocusRef}
      onClose={onClose}
    >
      {loadError ? (
        <DataState
          state="error"
          title="Teams could not be loaded."
          onRetry={() => {
            if (directory.status === "error") directory.retry();
            if (teams.status === "error") teams.retry();
          }}
        />
      ) : null}
      {!loadError && loading ? <DataState state="loading" className={STILL_LOADING_STATE} label="Loading teams…" rows={3} /> : null}
      {teams.status === "ready" && directory.status === "ready" && teams.items.length === 0 ? (
        <>
          <DataState state="empty" title="No teams yet" description="Create a team on the Teams tab first." />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                Close
              </Button>
            </DialogClose>
          </DialogFooter>
        </>
      ) : null}
      {teams.status === "ready" && directory.status === "ready" && teams.items.length > 0 ? (
        <form noValidate onSubmit={(event) => void save(event)} className={`${DIALOG_FORM} gap-4`}>
          <ResponsiveDialogBody className="gap-4">
            <fieldset aria-labelledby={legendId} className="flex min-w-0 flex-col gap-2">
              <legend id={legendId} className="mb-1 font-medium text-foreground">
                Teams
              </legend>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {teams.items.map((team) => {
                  const checkboxId = `${legendId}-${team.id}`;
                  return (
                    <li key={team.id}>
                      <label
                        htmlFor={checkboxId}
                        className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 md:min-h-9"
                      >
                        <Checkbox
                          id={checkboxId}
                          checked={selected.has(team.id)}
                          disabled={saving}
                          onCheckedChange={(checked) => toggle(team.id, checked === true)}
                        />
                        <span className="break-words text-foreground">{team.name}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          </ResponsiveDialogBody>
          <ResponsiveDialogPinned rule="always">
            {notice ? <MemberCommandNotice notice={notice} /> : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className={DIALOG_BUTTON}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={saving} className={DIALOG_BUTTON}>
                {saving ? "Saving…" : "Save teams"}
              </Button>
            </DialogFooter>
          </ResponsiveDialogPinned>
        </form>
      ) : null}
    </MemberDialog>
  );
}
