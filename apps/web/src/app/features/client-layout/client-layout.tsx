import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { useProject } from "../../api/projects";
import { ShellNotFound } from "../shell/shell-pages";

// Client tab layout (`ui.client-layout`, TASK-099, B04-L2-12) around the
// `/app/projects/$projectId/client/*` pages, inside the project layout: the
// sub-navigation `Publication` (`…/client`) and `Sharing`
// (`…/client/sharing`) above the routed page, which owns the page's
// `<main>`. Only a reader whose project detail carries
// `allowedActions.clientJourney.view` gets it; anyone else (Staff) gets the
// shell's neutral not-found, the same as an unknown page, and the routed page
// never mounts, so it asks the API for nothing. The layout reads the same
// cached project detail query as the tabs; a hidden project never gets here
// (the project layout shows its own not-found first).

export interface ClientSection {
  id: "publication" | "sharing";
  label: string;
  to: "/app/projects/$projectId/client" | "/app/projects/$projectId/client/sharing";
}

export const CLIENT_SECTIONS: readonly ClientSection[] = [
  { id: "publication", label: "Publication", to: "/app/projects/$projectId/client" },
  { id: "sharing", label: "Sharing", to: "/app/projects/$projectId/client/sharing" },
];

/**
 * The Publication | Sharing row: route links, not ARIA tabs; the current one
 * carries `aria-current="page"` (the `Client` project tab stays current on both).
 */
function ClientNav({ projectId }: { projectId: string }) {
  return (
    <nav aria-label="Client" data-slot="client-nav" className="bg-background px-4 pt-4 md:px-6">
      <div className="w-full max-w-5xl border-b border-border">
        <ul className="-mb-px flex gap-4">
          {CLIENT_SECTIONS.map((section) => (
            <li key={section.id}>
              <Link
                to={section.to}
                params={{ projectId }}
                activeOptions={{ exact: true, includeSearch: false }}
                activeProps={{}}
                className="flex h-11 items-center border-b-2 border-transparent px-1 text-base font-medium whitespace-nowrap text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[status=active]:border-brand data-[status=active]:text-foreground md:h-10 md:text-sm"
              >
                {section.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

export function ClientLayout({ projectId, children }: { projectId: string; children: ReactNode }) {
  const project = useProject(projectId);
  if (project.data === undefined) {
    return (
      <main data-client-layout-state={project.isError ? "error" : "loading"} className="bg-background px-4 py-6 md:px-6">
        <div className="w-full max-w-5xl">
          {project.isError ? (
            <DataState
              state="error"
              title="This page could not be loaded."
              onRetry={() => void project.refetch()}
              retrying={project.isFetching}
              className="py-0"
            />
          ) : (
            <DataState state="loading" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />
          )}
        </div>
      </main>
    );
  }
  if (!project.data.allowedActions.clientJourney.view) {
    return <ShellNotFound />;
  }
  return (
    <>
      <ClientNav projectId={projectId} />
      {children}
    </>
  );
}
