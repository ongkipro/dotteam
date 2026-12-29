import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/workflows/$workflowId`: one workflow template. Its page (TASK-145) takes the place of the child. */
export const Route = createFileRoute("/app/workflows/$workflowId")({
  component: () => (
    <ModulePage module="workflows">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
