import { createFileRoute } from "@tanstack/react-router";
import { ModulePage } from "../features/shell/module-page";
import { ShellNotAvailableYet } from "../features/shell/shell-pages";

/** `/app/knowledge/$documentId`: one document. Its page (TASK-143) takes the place of the child. */
export const Route = createFileRoute("/app/knowledge/$documentId")({
  component: () => (
    <ModulePage module="knowledge">
      <ShellNotAvailableYet />
    </ModulePage>
  ),
});
