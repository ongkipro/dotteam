import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/workflows/runs/$runId`: one workflow run. Its page (TASK-146) takes the place of the child. */
export const Route = createFileRoute("/app/workflows/runs/$runId")({
  component: () => (
    <ModulePage module="workflows">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
