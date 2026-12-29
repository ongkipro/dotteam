import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/requests`: every request the reader sees. Its page (TASK-147) takes the place of the child. */
export const Route = createFileRoute("/app/requests")({
  component: () => (
    <ModulePage module="requests">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
