import type { ProjectListItem } from "@dotteam/shared/contracts/projects";
import { useMatches } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { ApiError } from "../../api/client";
import { useProjectList } from "../../api/projects";
import { useTeamList } from "../../api/teams";
import { useShellMe } from "../shell/use-shell-me";
import { useShellTier } from "../shell/use-shell-tier";
import { CreateProjectDialog } from "./create-project-dialog";
import { canCreateProject } from "./create-project-form";
import {
  applyFilterPatch,
  hasActiveFilters,
  type DirectoryFilterPatch,
  type DirectoryFilters,
} from "./directory-filters";
import { DirectoryToolbar } from "./directory-toolbar";
import { ProjectCards } from "./project-cards";
import { BOUNDED_LOADING_PULSE } from "./project-display";
import { ProjectPeek } from "./project-peek";
import { ProjectTable } from "./project-table";
import { useCompleteList } from "./use-complete-list";

// UI-02 Project Directory (`ui.project-directory`, TASK-044): title, search,
// filter chips, then the caller's visible projects as a table (>= 768 px) or
// cards, paged by cursor with "Load more". Data comes only from the
// `src/app/api/` hooks, so the Worker's visibility rule decides every row.
// A permission-denied list shows no search, filters or New project, and the
// filtered-empty state carries the only Reset filters.

/** Which non-data state the list shows (`data-directory-state`). */
type DirectoryState = "loading" | "error" | "denied" | "first-run-empty" | "filtered-empty" | "list";

function ListStatus({ count, more }: { count: number; more: boolean }) {
  return (
    <p role="status" className="sr-only">
      {count === 1 ? "1 project shown" : `${count} projects shown`}
      {more ? ", more available" : ""}
    </p>
  );
}

export function ProjectDirectoryPage({
  filters,
  onFiltersChange,
}: {
  filters: DirectoryFilters;
  onFiltersChange: (next: DirectoryFilters) => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const me = useShellMe();
  const tier = useShellTier();
  const mobile = tier === "tabs";
  const projects = useProjectList(filters);
  const teams = useCompleteList(useTeamList());
  const [peekProject, setPeekProject] = useState<ProjectListItem | null>(null);
  const [peekOpen, setPeekOpen] = useState(false);
  const peekTrigger = useRef<HTMLElement | null>(null);
  const canCreate = canCreateProject(me.membership.role);
  const filtered = hasActiveFilters(filters);

  function change(patch: DirectoryFilterPatch) {
    onFiltersChange(applyFilterPatch(filters, patch));
  }

  function reset() {
    onFiltersChange({});
  }

  function openPeek(project: ProjectListItem, trigger: HTMLElement | null) {
    peekTrigger.current = trigger;
    setPeekProject(project);
    setPeekOpen(true);
  }

  const items = projects.data?.pages.flatMap((page) => page.items) ?? [];
  // A refetched list carries the newest copy of the open project.
  const shownPeek = peekProject ? (items.find((item) => item.id === peekProject.id) ?? peekProject) : null;

  let state: DirectoryState;
  if (projects.isPending) state = "loading";
  else if (projects.isError && projects.data === undefined) {
    state = projects.error instanceof ApiError && projects.error.status === 403 ? "denied" : "error";
  } else if (items.length === 0) state = filtered ? "filtered-empty" : "first-run-empty";
  else state = "list";

  let content;
  switch (state) {
    case "loading":
      content = <DataState state="loading" label="Loading projects…" rows={6} className={BOUNDED_LOADING_PULSE} />;
      break;
    case "denied":
      content = (
        <DataState
          state="not-available"
          title="You do not have access to projects."
          description="If you need access, ask the workspace owner."
        />
      );
      break;
    case "error":
      content = (
        <DataState
          state="error"
          title="Projects could not be loaded."
          onRetry={() => void projects.refetch()}
          retrying={projects.isFetching}
        />
      );
      break;
    case "first-run-empty":
      content = (
        <DataState
          state="empty"
          title="No projects yet"
          description={
            canCreate
              ? "Use New project to create the first project for one of your teams."
              : "Projects of your teams appear here once the owner, a Director or a CTO creates them."
          }
        />
      );
      break;
    case "filtered-empty":
      content = (
        <DataState
          state="empty"
          title="No projects match these filters"
          description="Change the search or filters, or reset them to see every project you can access."
          action={
            <Button type="button" variant="outline" className="h-11 md:h-9" onClick={reset}>
              Reset filters
            </Button>
          }
        />
      );
      break;
    case "list":
      content = (
        <>
          <ListStatus count={items.length} more={projects.hasNextPage} />
          {mobile ? (
            <ProjectCards projects={items} onOpen={openPeek} />
          ) : (
            <ProjectTable
              projects={items}
              compact={tier === "rail"}
              selectedId={peekOpen ? (shownPeek?.id ?? null) : null}
              onOpen={openPeek}
            />
          )}
          {projects.isFetchNextPageError ? (
            <DataState
              state="error"
              title="More projects could not be loaded."
              onRetry={() => void projects.fetchNextPage()}
              retrying={projects.isFetchingNextPage}
            />
          ) : projects.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                className="h-11 w-full md:h-9 md:w-auto"
                disabled={projects.isFetchingNextPage}
                onClick={() => void projects.fetchNextPage()}
              >
                {projects.isFetchingNextPage ? "Loading more…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      );
      break;
  }

  const denied = state === "denied";
  return (
    <main data-route-id={routeId} className="flex min-w-0 flex-col gap-4 bg-background p-4 md:p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Projects</h1>
        {canCreate && !denied ? <CreateProjectDialog me={me} /> : null}
      </div>
      {denied ? null : (
        <DirectoryToolbar
          filters={filters}
          onChange={change}
          onReset={reset}
          showReset={state !== "filtered-empty"}
          teams={teams.items}
          teamsFailed={teams.isError}
          mobile={mobile}
        />
      )}
      <section aria-label="Project list" data-directory-state={state} className="flex min-w-0 flex-col gap-4">
        {content}
      </section>
      <ProjectPeek
        project={shownPeek}
        open={peekOpen}
        onClose={() => setPeekOpen(false)}
        onCloseAutoFocus={(event) => {
          // The row's or card's own control takes focus back, also after a pointer open.
          event.preventDefault();
          peekTrigger.current?.focus();
        }}
      />
    </main>
  );
}
