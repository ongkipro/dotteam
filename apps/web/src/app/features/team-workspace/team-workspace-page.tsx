import type { TeamWorkspaceListItem } from "@dotteam/shared/contracts/coordination";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { useId, useRef } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { conversationQueryKeys } from "../../api/conversations";
import { useTeamWorkspace, useTeamWorkspaces } from "../../api/coordination";
import { formatWibInstant } from "../../lib/format";
import { BOUNDED_LOADING_PULSE } from "../project-directory/project-display";
import { useShellNotFound } from "../shell/shell-not-found";
import { neverRead, readFailed, useFeaturesPending, useMessagesFeature } from "../workspace-overview/attention-state";
import { useKeptPlace } from "../workspace-overview/use-kept-place";
import { TeamChannelsSection } from "./team-channels";
import { isTeamNotFound, type TeamWorkspaceState } from "./team-workspace-display";
import {
  TeamHandoversSection,
  TeamMembersWorkloadSection,
  TeamProjectsSection,
  TeamUpdatesSection,
} from "./team-workspace-sections";

// `/app/teams/$teamId` (`ui.team-workspace`, TASK-088, UI-07, `B03-L2-01`,
// `B03-L2-01a`): one team's coordination view. A team switcher lists the
// teams the reader may open (the same list as `/app/teams`); selecting one
// changes scope, never identity or authorization. A team outside the
// reader's scope and an unknown id are the same server `404`, rendered as
// one neutral not-found that names no team and shows no team data. Read
// only: team CRUD stays in Settings and capacity is never editable here.
// TASK-118: a member opens to the tasks behind the counts, and the channels of
// the team show while `rooms` is on.

/** `data-route-id` of the page and of its not-found (the URL `/app/teams/$teamId`). */
export const TEAM_WORKSPACE_ROUTE_ID = "/app/teams/$teamId";

function BackToTeams() {
  return (
    <Link
      to="/app/teams"
      activeOptions={{ exact: true }}
      activeProps={{}}
      className="-ms-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md px-1 text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      Teams
    </Link>
  );
}

/** The neutral not-found: never the id, never a team name. */
function TeamNotFound() {
  useShellNotFound();
  return (
    <main
      data-route-id={TEAM_WORKSPACE_ROUTE_ID}
      data-team-workspace-state="not-found"
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <BackToTeams />
        <h1 className="sr-only">Team</h1>
        <DataState
          state="not-available"
          title="This team is not available."
          description="It may not exist, or you may not have access to it."
          className="py-0"
        />
      </div>
    </main>
  );
}

/** Team switcher: the reader's visible teams; hidden until the list loaded, or when it failed. */
function TeamSwitcher({ teamId, teams }: { teamId: string; teams: readonly TeamWorkspaceListItem[] | undefined }) {
  const navigate = useNavigate();
  const labelId = useId();
  if (teams === undefined || !teams.some((team) => team.id === teamId)) {
    return null;
  }
  return (
    <div data-slot="team-switcher" className="flex min-w-0 flex-col gap-1">
      <span id={labelId} className="text-sm font-medium text-text-secondary">
        Team
      </span>
      <Select
        value={teamId}
        onValueChange={(next) => {
          if (next !== teamId) void navigate({ to: "/app/teams/$teamId", params: { teamId: next } });
        }}
      >
        <SelectTrigger
          aria-labelledby={labelId}
          // The trigger's own `data-[size=default]:h-9` outranks a plain height class.
          className="w-full min-w-0 data-[size=default]:h-11 sm:w-64 md:data-[size=default]:h-9"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {teams.map((team) => (
            <SelectItem key={team.id} value={team.id}>
              {team.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function TeamWorkspacePage({ teamId }: { teamId: string }) {
  const query = useTeamWorkspace(teamId);
  const teamsQuery = useTeamWorkspaces();
  const workspace = query.data?.workspace;
  const queryClient = useQueryClient();
  const roomsOn = useMessagesFeature("rooms");
  const featuresPending = useFeaturesPending();
  const mainRef = useRef<HTMLElement>(null);
  useKeptPlace(mainRef);

  if (isTeamNotFound(query.error)) {
    return <TeamNotFound />;
  }

  let state: TeamWorkspaceState;
  if (workspace === undefined) state = neverRead(query) ? "error" : "loading";
  else state = "ready";

  function refresh() {
    void query.refetch();
    void queryClient.refetchQueries({ queryKey: conversationQueryKeys.list(), type: "active" });
  }

  let body;
  if (state === "loading") {
    body = <DataState state="loading" label="Loading team…" rows={6} className={`py-0 ${BOUNDED_LOADING_PULSE}`} />;
  } else if (workspace === undefined) {
    body = (
      <DataState
        state="error"
        title="This team could not be loaded."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
        className="py-0"
      />
    );
  } else {
    body = (
      <>
        {readFailed(query) ? (
          <p role="status" data-slot="team-stale" className="text-sm text-warning-text">
            Could not refresh. This is as of {formatWibInstant(workspace.computedAt)}.
          </p>
        ) : null}
        <TeamProjectsSection workspace={workspace} />
        <TeamHandoversSection workspace={workspace} />
        <TeamMembersWorkloadSection workspace={workspace} isFresh={!query.isFetching && !readFailed(query)} />
        <TeamUpdatesSection workspace={workspace} />
        {roomsOn ? <TeamChannelsSection teamId={workspace.team.id} /> : null}
      </>
    );
  }

  return (
    <main
      ref={mainRef}
      data-route-id={TEAM_WORKSPACE_ROUTE_ID}
      data-team-workspace-state={state}
      data-sections-pending={featuresPending || undefined}
      className="flex min-w-0 flex-col bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-6xl min-w-0 flex-col gap-8">
        <div className="flex min-w-0 flex-col gap-2">
          <BackToTeams />
          <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h1
                data-slot="team-title"
                className="text-2xl leading-8 font-semibold break-words text-foreground [overflow-wrap:anywhere]"
              >
                {workspace?.team.name ?? "Team"}
              </h1>
              {workspace === undefined ? null : (
                <p data-slot="team-scope" className="text-sm text-text-secondary">
                  {workspace.isMember ? "You are a member" : "You are not a member of this team"}
                  {" · as of "}
                  <time dateTime={workspace.computedAt} className="tabular-nums">
                    {formatWibInstant(workspace.computedAt)}
                  </time>
                </p>
              )}
            </div>
            <div className="flex w-full min-w-0 flex-wrap items-end gap-2 sm:w-auto">
              <TeamSwitcher teamId={teamId} teams={teamsQuery.data?.items} />
              {state === "ready" ? (
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 md:h-9"
                  aria-disabled={query.isFetching}
                  onClick={() => {
                    if (!query.isFetching) refresh();
                  }}
                >
                  <RefreshCw aria-hidden="true" />
                  {query.isFetching ? "Refreshing…" : "Refresh"}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
        {body}
      </div>
    </main>
  );
}
