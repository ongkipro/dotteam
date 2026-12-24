import { createFileRoute } from "@tanstack/react-router";
import { ClientPlaceholderPage } from "../features/client-layout/client-placeholder-page";

/** `/app/projects/$projectId/client`: the Client Publication page (UI-10; placeholder until TASK-103). */
export const Route = createFileRoute("/app/projects/$projectId/client/")({
  component: ClientPublicationRoute,
});

function ClientPublicationRoute() {
  const { projectId } = Route.useParams();
  return <ClientPlaceholderPage projectId={projectId} routeId={Route.id} page="publication" title="Publication" />;
}
