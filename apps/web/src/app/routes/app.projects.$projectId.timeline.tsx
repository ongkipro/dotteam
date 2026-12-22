import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/timeline`: the UI-08 Timeline tab (B03-L2-14); placeholder until TASK-089. */
export const Route = createFileRoute("/app/projects/$projectId/timeline")({
  component: ShellNotAvailableYet,
});
