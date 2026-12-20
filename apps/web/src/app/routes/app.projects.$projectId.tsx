import { createFileRoute } from "@tanstack/react-router";
import { ProjectOverviewPage } from "../features/project-overview/project-overview-page";

export const Route = createFileRoute("/app/projects/$projectId")({
  component: ProjectOverviewRoute,
});

/** UI-03 Project Overview (TASK-046); keyed by id, so no state carries over between projects. */
function ProjectOverviewRoute() {
  const { projectId } = Route.useParams();
  return <ProjectOverviewPage key={projectId} projectId={projectId} routeId={Route.id} />;
}
