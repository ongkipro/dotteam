import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ClientLayout } from "../features/client-layout/client-layout";

/**
 * `/app/projects/$projectId/client/*` layout (TASK-099, B04-L2-12): the
 * Client tab's Publication and Sharing sub-navigation above the routed page,
 * for leaders only (Staff get the neutral not-found).
 */
export const Route = createFileRoute("/app/projects/$projectId/client")({
  component: ClientRoute,
});

function ClientRoute() {
  const { projectId } = Route.useParams();
  return (
    <ClientLayout projectId={projectId}>
      <Outlet />
    </ClientLayout>
  );
}
