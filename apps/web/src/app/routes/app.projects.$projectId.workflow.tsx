import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/projects/$projectId/workflow`: the project's workflow runs. Its page (TASK-214) takes the place of the child. */
export const Route = createFileRoute("/app/projects/$projectId/workflow")({
  component: () => (
    <ModulePage module="workflows">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
