import { createFileRoute } from "@tanstack/react-router";
import { PROJECT_ROUTE_ID } from "../features/project-tabs/project-layout";
import { ProjectOverviewPage } from "../features/project-overview/project-overview-page";

/** `/app/projects/$projectId`: the Overview tab, UI-03 Project Overview (TASK-046). */
export const Route = createFileRoute("/app/projects/$projectId/")({
  component: ProjectOverviewRoute,
});

function ProjectOverviewRoute() {
  const { projectId } = Route.useParams();
  return <ProjectOverviewPage projectId={projectId} routeId={PROJECT_ROUTE_ID} />;
}
