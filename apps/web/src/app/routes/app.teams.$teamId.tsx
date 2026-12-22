import { createFileRoute } from "@tanstack/react-router";
import { TeamWorkspacePage } from "../features/team-workspace/team-workspace-page";

/** `/app/teams/$teamId`: one Team Workspace (UI-07, TASK-088); a hidden or unknown team is the neutral not-found. */
export const Route = createFileRoute("/app/teams/$teamId")({
  component: TeamWorkspaceRoute,
});

function TeamWorkspaceRoute() {
  const { teamId } = Route.useParams();
  // Keyed by team: switching teams starts the new team's page fresh (no stale sections).
  return <TeamWorkspacePage key={teamId} teamId={teamId} />;
}
