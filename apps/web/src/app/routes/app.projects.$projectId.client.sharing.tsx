import { createFileRoute } from "@tanstack/react-router";
import { ClientPlaceholderPage } from "../features/client-layout/client-placeholder-page";

/** `/app/projects/$projectId/client/sharing`: the Client Sharing page (UI-10; placeholder until TASK-104). */
export const Route = createFileRoute("/app/projects/$projectId/client/sharing")({
  component: ClientSharingRoute,
});

function ClientSharingRoute() {
  const { projectId } = Route.useParams();
  return <ClientPlaceholderPage projectId={projectId} routeId={Route.id} page="sharing" title="Sharing" />;
}
