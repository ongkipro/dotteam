import { projectDirectorySearchSchema } from "@dotteam/shared/contracts/projects";
import { createFileRoute } from "@tanstack/react-router";
import type { DirectoryFilters } from "../features/project-directory/directory-filters";
import { ProjectDirectoryPage } from "../features/project-directory/project-directory-page";

/**
 * `/app/projects`: UI-02 Project Directory (TASK-044). Search and filters
 * live in the URL, validated by the shared TASK-039 schema (an invalid value
 * falls back to "no filter"), so they survive refresh and browser Back.
 */
export const Route = createFileRoute("/app/projects/")({
  validateSearch: projectDirectorySearchSchema,
  component: ProjectDirectoryRoute,
});

function ProjectDirectoryRoute() {
  const filters = Route.useSearch();
  const navigate = Route.useNavigate();
  // Filter changes replace the entry: Back leaves the directory instead of
  // stepping through every keystroke and chip change.
  function changeFilters(next: DirectoryFilters) {
    void navigate({ search: next, replace: true });
  }
  return <ProjectDirectoryPage filters={filters} onFiltersChange={changeFilters} />;
}
