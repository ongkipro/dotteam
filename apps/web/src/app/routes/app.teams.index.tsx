import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/teams`: the visible Team Workspaces (UI-07); placeholder until TASK-088. */
export const Route = createFileRoute("/app/teams/")({
  component: ShellNotAvailableYet,
});
