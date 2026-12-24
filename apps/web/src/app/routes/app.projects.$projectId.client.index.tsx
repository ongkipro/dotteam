import { createFileRoute } from "@tanstack/react-router";
import { ClientPublicationPage } from "../features/client-editor/client-publication-page";

/** `/app/projects/$projectId/client`: the client publication editor, preview and history (UI-10, TASK-103). */
export const Route = createFileRoute("/app/projects/$projectId/client/")({
  component: ClientPublicationRoute,
});

function ClientPublicationRoute() {
  const { projectId } = Route.useParams();
  return <ClientPublicationPage projectId={projectId} />;
}
