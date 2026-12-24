import { createFileRoute } from "@tanstack/react-router";
import { ClientSharingPage } from "../features/client-sharing/client-sharing-page";

/** `/app/projects/$projectId/client/sharing`: the Client Sharing page (UI-10, TASK-104). */
export const Route = createFileRoute("/app/projects/$projectId/client/sharing")({
  component: ClientSharingRoute,
});

function ClientSharingRoute() {
  const { projectId } = Route.useParams();
  // Keyed by project, so an open dialog never carries over to another project.
  return <ClientSharingPage key={projectId} projectId={projectId} routeId={Route.id} />;
}
