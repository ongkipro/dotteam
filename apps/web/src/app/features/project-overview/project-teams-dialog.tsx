import { PROJECT_TEAMS_MAX, type ProjectDetail } from "@dotteam/shared/contracts/projects";
import type { TeamListItem } from "@dotteam/shared/contracts/teams";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useChangeProjectTeams } from "../../api/projects";
import { useTeamList } from "../../api/teams";
import { useCompleteList } from "../project-directory/use-complete-list";
import {
  DIALOG_BUTTON,
  DIALOG_FORM,
  FieldError,
  OverviewDialog,
  ResponsiveDialogBody,
  ResponsiveDialogPinned,
  useOverviewWrite,
  WriteErrorAlert,
  type ReloadProject,
} from "./overview-dialog";

// Leader Participating Teams dialog of UI-03 (`ui.project-overview`,
// TASK-092, `B03-L2-02`/`02a`): `PUT .../teams` with the full next list. The
// `owner` adds or removes any team (`toggleableTeamIds: null`); a Director or
// CTO toggles only the teams in `allowedActions.toggleableTeamIds` (their own),
// while every other participating team stays checked and locked. A next list
// that would leave the accountable owner outside every team is refused with
// an inline `422` at the team list. A leader who removes their own last team
// gets `project: null` (`B03-L2-02a`): the project is now hidden from them,
// so the screen says so and returns to the directory. The team list scrolls in
// a bounded body; its errors and the footer stay pinned below it, so a long
// list never pushes `Save teams` or a refusal out of view.

const FORBIDDEN_MESSAGE = "You can add or remove only the teams you belong to.";

export interface TeamChoice {
  id: string;
  name: string;
  participating: boolean;
  /** The caller may add or remove this team. */
  toggleable: boolean;
}

/**
 * The rows of the dialog: every participating team, plus the teams the caller
 * may add (`owner`: every team), ordered by name. Names come from the
 * project for its teams and from the team list for the others.
 */
export function teamChoices(project: ProjectDetail, teams: readonly TeamListItem[]): TeamChoice[] {
  const toggleable = project.allowedActions.toggleableTeamIds;
  const mayToggle = (teamId: string) => toggleable === null || toggleable.includes(teamId);
  const participating = new Set(project.teams.map((team) => team.id));
  const rows = new Map<string, TeamChoice>();
  for (const team of project.teams) {
    rows.set(team.id, { id: team.id, name: team.name, participating: true, toggleable: mayToggle(team.id) });
  }
  for (const team of teams) {
    if (!participating.has(team.id) && mayToggle(team.id)) {
      rows.set(team.id, { id: team.id, name: team.name, participating: false, toggleable: true });
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function ProjectTeamsDialog({
  project,
  open,
  onOpenChange,
  reloadProject,
  returnFocus,
  callerOwnsProject,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reloadProject: ReloadProject;
  returnFocus: () => void;
  /** The caller is the workspace `owner` or this project's accountable owner (never loses sight of it). */
  callerOwnsProject: boolean;
}) {
  const ownerScope = project.allowedActions.toggleableTeamIds === null;
  return (
    <OverviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Participating teams"
      description={
        ownerScope
          ? "Add or remove any team. The accountable owner must stay in at least one participating team."
          : "You can add or remove only the teams you belong to; other teams stay as they are. The accountable owner must stay in at least one participating team."
      }
      slot="project-teams"
      returnFocus={returnFocus}
    >
      <ProjectTeamsForm
        project={project}
        reloadProject={reloadProject}
        callerOwnsProject={callerOwnsProject}
        onDone={() => onOpenChange(false)}
      />
    </OverviewDialog>
  );
}

function ProjectTeamsForm({
  project,
  reloadProject,
  callerOwnsProject,
  onDone,
}: {
  project: ProjectDetail;
  reloadProject: ReloadProject;
  callerOwnsProject: boolean;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const teams = useCompleteList(useTeamList());
  const change = useChangeProjectTeams();
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(project.teams.map((team) => team.id)));
  // A 409 reload shows the reloaded participating teams, so a re-submit never overwrites a concurrent edit unseen.
  const write = useOverviewWrite("teams", project, reloadProject, (fresh) =>
    setSelected(new Set(fresh.teams.map((team) => team.id))),
  );
  const [missing, setMissing] = useState<string | undefined>(undefined);
  const legendId = useId();
  const errorId = useId();
  const warningId = useId();

  const current = new Set(project.teams.map((team) => team.id));
  const toggleable = project.allowedActions.toggleableTeamIds;
  // The server may withdraw team editing (for example after a 409 reload of a now closed project).
  const stillAllowed = project.allowedActions.editTeams;
  // Locked (non-toggleable) teams always reflect the latest project detail (e.g. after a 409 reload).
  const effectiveSelected = new Set(selected);
  if (toggleable !== null) {
    for (const teamId of current) {
      if (!toggleable.includes(teamId)) effectiveSelected.add(teamId);
    }
    for (const teamId of effectiveSelected) {
      if (!toggleable.includes(teamId) && !current.has(teamId)) effectiveSelected.delete(teamId);
    }
  }
  const changed =
    effectiveSelected.size !== current.size || [...effectiveSelected].some((teamId) => !current.has(teamId));
  // A Director/CTO who is not the accountable owner keeps sight of the project only through their own teams.
  const losesAccess =
    !callerOwnsProject && toggleable !== null && ![...effectiveSelected].some((teamId) => toggleable.includes(teamId));
  const teamsError = missing ?? write.fieldError("teamIds");

  function toggle(teamId: string, checked: boolean) {
    setMissing(undefined);
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(teamId);
      else next.delete(teamId);
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending || !stillAllowed) return;
    if (effectiveSelected.size === 0) {
      setMissing("Choose at least one team.");
      return;
    }
    if (effectiveSelected.size > PROJECT_TEAMS_MAX) {
      setMissing(`Choose at most ${PROJECT_TEAMS_MAX} teams.`);
      return;
    }
    const outcome = await write.run(
      (session) =>
        change.mutateAsync({
          projectId: project.id,
          input: { teamIds: [...effectiveSelected].sort(), expectedVersion: session.expectedVersion },
          idempotencyKey: session.idempotencyKey,
        }),
      FORBIDDEN_MESSAGE,
    );
    if (!outcome.ok) return;
    if (outcome.result.project === null) {
      toast.success("Teams saved. You no longer take part in this project, so it is hidden from you.");
      onDone();
      void navigate({ to: "/app/projects" });
      return;
    }
    toast.success("Participating teams saved.");
    onDone();
  }

  let choices;
  if (teams.items === undefined && !teams.isError) {
    choices = (
      <div data-slot="data-state" data-status="loading" aria-busy="true" className="flex flex-col gap-2">
        <span role="status" className="sr-only">
          Loading teams…
        </span>
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} aria-hidden="true" className="h-11 w-full animate-none" />
        ))}
      </div>
    );
  } else if (teams.items === undefined) {
    choices = (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="font-medium text-foreground">Teams could not be loaded.</p>
        <Button type="button" variant="outline" className={DIALOG_BUTTON} onClick={teams.retry}>
          Retry
        </Button>
      </div>
    );
  } else {
    choices = (
      <fieldset
        aria-labelledby={legendId}
        aria-describedby={[teamsError ? errorId : null, losesAccess ? warningId : null].filter(Boolean).join(" ") || undefined}
        aria-invalid={teamsError ? true : undefined}
        className="flex min-w-0 flex-col gap-2"
      >
        <legend id={legendId} className="mb-2 font-medium text-foreground">
          Teams
        </legend>
        {teamChoices(project, teams.items).map((choice) => (
          <label
            key={choice.id}
            data-team-choice={choice.id}
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-md border border-border px-3 py-2",
              choice.toggleable
                ? "cursor-pointer hover:bg-surface has-[:checked]:border-brand has-[:checked]:bg-soft-indigo has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                : "cursor-not-allowed bg-muted",
            )}
          >
            <input
              type="checkbox"
              checked={effectiveSelected.has(choice.id)}
              disabled={!choice.toggleable || change.isPending}
              onChange={(event) => toggle(choice.id, event.target.checked)}
              className="size-4 shrink-0 accent-brand outline-none"
            />
            <span className="flex min-w-0 flex-col">
              <span className={cn("font-medium break-words", choice.toggleable ? "text-foreground" : "text-muted-foreground")}>
                {choice.name}
              </span>
              {choice.toggleable ? null : (
                <span className="text-sm text-muted-foreground">Not your team: only its leaders or the owner can remove it</span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
    );
  }

  return (
    <form noValidate onSubmit={(event) => void submit(event)} className={`${DIALOG_FORM} gap-4`}>
      <ResponsiveDialogBody data-slot="project-teams-body">
        {choices}
      </ResponsiveDialogBody>
      <ResponsiveDialogPinned rule="always">
        <FieldError id={errorId} message={teamsError} />
        {losesAccess ? (
          <p id={warningId} data-slot="teams-lose-access" className="text-sm text-warning-text">
            None of your teams would take part, so this project would be hidden from you after saving.
          </p>
        ) : null}
        {stillAllowed ? null : (
          <p role="status" className="text-sm text-text-secondary">
            Team changes are no longer available for this project.
          </p>
        )}
        <WriteErrorAlert error={write.error} reloaded={write.reloaded} shownFields={["teamIds"]} />
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" className={DIALOG_BUTTON}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" className={DIALOG_BUTTON} disabled={change.isPending || !stillAllowed || !changed || teams.items === undefined}>
            {change.isPending ? "Saving…" : "Save teams"}
          </Button>
        </DialogFooter>
      </ResponsiveDialogPinned>
    </form>
  );
}
