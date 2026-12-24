import { useProject } from "../../api/projects";

// Placeholder page of a Client sub-page (`ui.client-layout`, TASK-099):
// `TASK-103` replaces the Publication page and `TASK-104` the Sharing page.
// It owns the page's `<main>` under the client sub-navigation, with the
// project name and the page title like the other project tab pages.

export function ClientPlaceholderPage({
  projectId,
  routeId,
  page,
  title,
}: {
  projectId: string;
  routeId: string;
  page: "publication" | "sharing";
  title: string;
}) {
  const project = useProject(projectId);
  return (
    <main data-route-id={routeId} data-client-page={page} className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6">
      <div className="flex w-full max-w-5xl flex-col gap-1">
        <p data-slot="client-project-name" className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
          {project.data?.name ?? "\u00a0"}
        </p>
        <h1 className="text-2xl leading-8 font-semibold text-foreground">{title}</h1>
        <p className="pt-2 text-text-secondary">Not available yet</p>
      </div>
    </main>
  );
}
