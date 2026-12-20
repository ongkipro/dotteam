import { createFileRoute } from "@tanstack/react-router";
import { WorkspaceOverviewPage } from "../features/workspace-overview/workspace-overview-page";

/** `/app`: UI-01 Workspace Overview (TASK-045). */
export const Route = createFileRoute("/app/")({
  component: WorkspaceOverviewPage,
});
