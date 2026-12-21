import { createFileRoute } from "@tanstack/react-router";
import { UpdatesRollupPage } from "../features/project-updates/updates-rollup-page";

/** `/app/updates`: posted updates across visible projects and My check-ins (TASK-069). */
export const Route = createFileRoute("/app/updates")({
  component: UpdatesRollupPage,
});
