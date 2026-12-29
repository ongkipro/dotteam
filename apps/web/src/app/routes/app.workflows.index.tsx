import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/workflows`: the workflow library. Its page (TASK-145) takes the place of the child. */
export const Route = createFileRoute("/app/workflows/")({
  component: () => (
    <ModulePage module="workflows">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
