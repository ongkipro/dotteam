import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ProjectLayout } from "../features/project-tabs/project-layout";

export const Route = createFileRoute("/app/projects/$projectId")({
  component: ProjectRoute,
});

/**
 * `/app/projects/$projectId/*` layout (TASK-055): the Overview, Tasks and
 * Updates tabs above the routed tab page. Keyed by id, so no state carries
 * over between projects.
 */
function ProjectRoute() {
  const { projectId } = Route.useParams();
  return (
    <ProjectLayout key={projectId} projectId={projectId}>
      <Outlet />
    </ProjectLayout>
  );
}
