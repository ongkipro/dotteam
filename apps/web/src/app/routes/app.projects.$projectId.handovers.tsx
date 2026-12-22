import { createFileRoute } from "@tanstack/react-router";
import { handoverDetailSearchSchema } from "../features/project-handovers/handover-display";
import { ProjectHandoversPage } from "../features/project-handovers/project-handovers-page";

/**
 * `/app/projects/$projectId/handovers`: the project Handovers tab
 * (TASK-090, B03-L2-14). `?handover=<id>` opens the detail drawer, so a
 * handover has a deep link (Search, Inbox) and Back closes it.
 */
export const Route = createFileRoute("/app/projects/$projectId/handovers")({
  validateSearch: handoverDetailSearchSchema,
  component: ProjectHandoversRoute,
});

function ProjectHandoversRoute() {
  const { projectId } = Route.useParams();
  const { handover } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ProjectHandoversPage
      projectId={projectId}
      handoverId={handover}
      onOpenHandover={(handoverId) => void navigate({ search: { handover: handoverId } })}
      onCloseHandover={() => void navigate({ search: {}, replace: true })}
    />
  );
}
