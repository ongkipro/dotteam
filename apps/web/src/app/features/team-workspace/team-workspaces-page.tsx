import { Link, useMatches } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { DataState } from "@/components/data-state/data-state";
import { useTeamWorkspaces } from "../../api/coordination";
import { neverRead, readFailed } from "../workspace-overview/attention-state";
import { BOUNDED_LOADING_PULSE } from "../project-directory/project-display";
import { useShellMe } from "../shell/use-shell-me";
import { memberCountText, openProjectCountText, teamScopeText } from "./team-workspace-display";

// `/app/teams` (`ui.team-workspace`, TASK-088, UI-07, `B03-L2-01`): the Team
// Workspaces the reader may open, in the API's name order. `owner` sees every
// team; everyone else sees only the teams they belong to, so a team the
// reader does not belong to is never listed (the server decides; this page
// renders what it returns). Each row links to `/app/teams/$teamId`.

/** `data-teams-state` of the page `main`. */
export type TeamWorkspacesState = "loading" | "error" | "empty" | "ready";

export function TeamWorkspacesPage() {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const me = useShellMe();
  const owner = me.membership.role === "owner";
  const query = useTeamWorkspaces();
  const items = query.data?.items ?? [];

  let state: TeamWorkspacesState;
  if (query.data === undefined) state = neverRead(query) ? "error" : "loading";
  else state = items.length === 0 ? "empty" : "ready";

  let content;
  switch (state) {
    case "loading":
      content = (
        <DataState state="loading" label="Loading teams…" rows={4} className={`py-0 ${BOUNDED_LOADING_PULSE}`} />
      );
      break;
    case "error":
      content = (
        <DataState
          state="error"
          title="Teams could not be loaded."
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
          className="py-0"
        />
      );
      break;
    case "empty":
      content = (
        <DataState
          state="empty"
          title="No teams yet"
          description={
            owner
              ? "Teams you create in Settings appear here."
              : "You are not in a team yet. The owner adds members to teams."
          }
          action={
            owner ? (
              <Link
                to="/app/settings/teams"
                className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
              >
                Open team settings
              </Link>
            ) : undefined
          }
          className="py-0"
        />
      );
      break;
    case "ready":
      content = (
        <ul
          aria-label="Teams"
          className="divide-y divide-border rounded-lg border border-border bg-background"
        >
          {items.map((team) => (
            <li key={team.id} data-team-id={team.id} data-slot="team-workspace-row">
              <Link
                to="/app/teams/$teamId"
                params={{ teamId: team.id }}
                className="flex min-h-13 items-center gap-3 rounded-lg px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:min-h-11"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    data-slot="team-name"
                    className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere] md:text-sm"
                  >
                    {team.name}
                  </span>
                  <span data-slot="team-counts" className="text-sm text-text-secondary tabular-nums">
                    {memberCountText(team.memberCount)} · {openProjectCountText(team.openProjectCount)}
                    {team.isMember ? " · You are a member" : null}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      );
      break;
  }

  return (
    <main
      data-route-id={routeId}
      data-teams-state={state}
      className="flex min-w-0 flex-col gap-6 bg-background p-4 md:p-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Teams</h1>
          <p data-slot="teams-scope" className="text-sm text-text-secondary">
            {teamScopeText(me.membership.role)}
          </p>
        </div>
        {query.data !== undefined && readFailed(query) ? (
          <p role="status" className="text-sm text-warning-text">
            Could not refresh. This list may be out of date.
          </p>
        ) : null}
        {content}
      </div>
    </main>
  );
}
