import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/tasks`: the project Tasks tab (list and board arrive with TASK-072). */
export const Route = createFileRoute("/app/projects/$projectId/tasks")({
  component: ShellNotAvailableYet,
});
