import { createFileRoute } from "@tanstack/react-router";
import { decisionSearchOf } from "../features/messages/messages-search";
import { ProjectUpdatesPage } from "../features/project-updates/project-updates-page";

/**
 * `/app/projects/$projectId/updates`: the UI-04 project Updates tab (TASK-069).
 * Record decision in the project discussion opens it with a blank composer and
 * the message to return to (TASK-190).
 */
export const Route = createFileRoute("/app/projects/$projectId/updates")({
  validateSearch: decisionSearchOf,
  component: ProjectUpdatesRoute,
});

function ProjectUpdatesRoute() {
  const { projectId } = Route.useParams();
  return <ProjectUpdatesPage projectId={projectId} decision={decisionSearchOf(Route.useSearch())} />;
}
