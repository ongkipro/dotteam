import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { sessionQueryKeys } from "../session/session-query";
import { AddTeamMemberDialog } from "./add-team-member-dialog";
import { RemoveTeamMemberDialog } from "./remove-team-member-dialog";
import { useOwnerTeamList } from "./team-admin-queries";
import { TeamNameDialog } from "./team-name-dialog";
import { TeamTable, type TeamRowAction } from "./team-table";

type OpenDialog =
  | { kind: "create" }
  | { kind: TeamRowAction; team: OwnerTeamListItem };

/** Shown when the API no longer treats the caller as `owner`: the neutral shell wording, no data. */
const NOT_AVAILABLE_TITLE = "This page is not available.";

/**
 * Teams settings (`ui.team-admin`, TASK-052, AC-01): the `owner` lists teams
 * with their active member counts and creates, renames, adds and removes
 * members through one dialog at a time. The route renders it for `owner`
 * only; a `403` or non-owner list answer still shows nothing of the data.
 */
export function TeamAdmin() {
  const teams = useOwnerTeamList();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const notOwner = teams.state.status === "not-owner";

  // The list says the role changed: re-check `/api/v1/me` so the shell follows.
  useEffect(() => {
    if (notOwner) {
      void queryClient.invalidateQueries({ queryKey: sessionQueryKeys.me });
    }
  }, [notOwner, queryClient]);

  if (notOwner) {
    return <DataState state="not-available" title={NOT_AVAILABLE_TITLE} />;
  }

  function openCreate() {
    returnFocusRef.current = createButtonRef.current;
    setDialog({ kind: "create" });
  }

  function openRowAction(action: TeamRowAction, team: OwnerTeamListItem, trigger: HTMLElement | null) {
    returnFocusRef.current = trigger;
    setDialog({ kind: action, team });
  }

  const closeDialog = () => setDialog(null);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-foreground md:text-2xl">Teams</h1>
        <Button ref={createButtonRef} type="button" className="h-11 md:h-9" onClick={openCreate}>
          <Plus aria-hidden="true" />
          Create team
        </Button>
      </div>

      {teams.state.status === "loading" ? <DataState state="loading" label="Loading teams…" rows={4} /> : null}
      {teams.state.status === "error" ? (
        <DataState
          state="error"
          title="Teams could not be loaded."
          onRetry={teams.state.retry}
          retrying={teams.state.retrying}
        />
      ) : null}
      {teams.state.status === "ready" && teams.state.items.length === 0 ? (
        <DataState
          state="empty"
          title="No teams yet"
          description="Create a team to group members. Projects are shared with the members of their teams."
        />
      ) : null}
      {teams.state.status === "ready" && teams.state.items.length > 0 ? (
        <div className="flex flex-col gap-3">
          <TeamTable teams={teams.state.items} onAction={openRowAction} />
          {teams.nextPageFailed ? (
            <p role="alert" className="text-sm text-destructive">
              More teams could not be loaded. Try again.
            </p>
          ) : null}
          {teams.hasNextPage ? (
            <div>
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                disabled={teams.isFetchingNextPage}
                onClick={teams.fetchNextPage}
              >
                {teams.isFetchingNextPage ? "Loading…" : "Load more teams"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {dialog?.kind === "create" ? (
        <TeamNameDialog mode="create" returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "rename" ? (
        <TeamNameDialog mode="rename" team={dialog.team} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "add-member" ? (
        <AddTeamMemberDialog team={dialog.team} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
      {dialog?.kind === "remove-member" ? (
        <RemoveTeamMemberDialog team={dialog.team} returnFocusRef={returnFocusRef} onClose={closeDialog} />
      ) : null}
    </>
  );
}
