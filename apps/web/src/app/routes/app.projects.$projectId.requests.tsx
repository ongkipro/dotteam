import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/requests`: the project's requests. Its page (TASK-147) takes the place of the child. */
export const Route = createFileRoute("/app/projects/$projectId/requests")({
  component: () => (
    <ModulePage module="requests">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
