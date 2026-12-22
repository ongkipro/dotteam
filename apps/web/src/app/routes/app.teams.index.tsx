import { createFileRoute } from "@tanstack/react-router";
import { TeamWorkspacesPage } from "../features/team-workspace/team-workspaces-page";

/** `/app/teams`: the Team Workspaces the reader may open (UI-07, TASK-088, `B03-L2-01`). */
export const Route = createFileRoute("/app/teams/")({
  component: TeamWorkspacesPage,
});
