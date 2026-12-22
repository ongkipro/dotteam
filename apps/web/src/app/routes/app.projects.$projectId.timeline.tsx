import { createFileRoute } from "@tanstack/react-router";
import { ProjectTimelinePage } from "../features/project-timeline/project-timeline-page";

/** `/app/projects/$projectId/timeline`: the UI-08 Timeline tab (TASK-089, B03-L2-14). */
export const Route = createFileRoute("/app/projects/$projectId/timeline")({
  component: ProjectTimelineRoute,
});

function ProjectTimelineRoute() {
  const { projectId } = Route.useParams();
  return <ProjectTimelinePage projectId={projectId} />;
}
