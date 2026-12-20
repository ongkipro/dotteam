import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/updates`: the project Updates tab (the feed arrives with TASK-069). */
export const Route = createFileRoute("/app/projects/$projectId/updates")({
  component: ShellNotAvailableYet,
});
