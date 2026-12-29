import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/clients`: the client directory, for leaders. Its page (TASK-144) takes the place of the child. */
export const Route = createFileRoute("/app/clients/")({
  component: () => (
    <ModulePage module="clients">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
