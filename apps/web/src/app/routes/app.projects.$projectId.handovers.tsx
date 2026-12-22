import { createFileRoute } from "@tanstack/react-router";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/handovers`: the project Handovers tab (B03-L2-14); placeholder until TASK-090. */
export const Route = createFileRoute("/app/projects/$projectId/handovers")({
  component: ShellNotAvailableYet,
});
