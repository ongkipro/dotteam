import { createFileRoute } from "@tanstack/react-router";
import { ProjectUpdatesPage } from "../features/project-updates/project-updates-page";

/** `/app/projects/$projectId/updates`: the UI-04 project Updates tab (TASK-069). */
export const Route = createFileRoute("/app/projects/$projectId/updates")({
  component: ProjectUpdatesRoute,
});

function ProjectUpdatesRoute() {
  const { projectId } = Route.useParams();
  return <ProjectUpdatesPage projectId={projectId} />;
}
