import type { ProjectDirectorySearch, ProjectListItem } from "@dotteam/shared/contracts/projects";
import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { BOUNDED_LOADING_PULSE, OVERVIEW_LIST_LIMIT } from "./overview-definitions";

// Building blocks of the UI-01 sections: the stale line shown after a failed
// refresh, and a compact project list (Needs attention, Recently updated,
// Your projects) over one TASK-039 list query, with its own loading, empty,
// error and stale states, so one failing section never hides the others.

export type OverviewListState = "loading" | "error" | "empty" | "ready" | "stale";

/** Plain text (no tinted banner) naming a failed refresh, with a user-started retry. */
export function StaleNotice({
  children,
  onRetry,
  retrying,
}: {
  children: ReactNode;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div data-slot="overview-stale" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p role="status" className="text-sm text-warning-text">
        {children}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-11 md:h-8"
        onClick={onRetry}
        disabled={retrying}
      >
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

/** What the list query holds, as the section's state. */
export function overviewListState(query: {
  isPending: boolean;
  isError: boolean;
  data: unknown;
}, items: readonly ProjectListItem[]): OverviewListState {
  if (query.isPending) return "loading";
  if (query.isError) return query.data === undefined ? "error" : "stale";
  return items.length === 0 ? "empty" : "ready";
}

export function OverviewProjectList({
  section,
  title,
  state,
  projects,
  describe,
  empty,
  errorTitle,
  viewAll,
  onRetry,
  retrying,
}: {
  /** `data-overview-section` hook for tests and the UI gate. */
  section: string;
  title: string;
  state: OverviewListState;
  /** Every row the query loaded; the list shows the first {@link OVERVIEW_LIST_LIMIT}. */
  projects: readonly ProjectListItem[];
  /** Secondary line of one row. */
  describe: (project: ProjectListItem) => ReactNode;
  empty: { title: string; description?: string };
  errorTitle: string;
  /** "View all" link to UI-02; omitted when it would add nothing. */
  viewAll: { label: string; search: ProjectDirectorySearch } | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  const headingId = useId();
  let content;
  switch (state) {
    case "loading":
      content = (
        <DataState
          state="loading"
          label={`Loading ${title.toLowerCase()}…`}
          rows={3}
          className={`py-0 ${BOUNDED_LOADING_PULSE}`}
        />
      );
      break;
    case "error":
      content = <DataState state="error" title={errorTitle} onRetry={onRetry} retrying={retrying} className="py-0" />;
      break;
    case "empty":
      content = <DataState state="empty" title={empty.title} description={empty.description} className="py-0" />;
      break;
    case "ready":
    case "stale":
      content = (
        <>
          <ul aria-labelledby={headingId} className="divide-y divide-border rounded-lg border border-border bg-background">
            {projects.slice(0, OVERVIEW_LIST_LIMIT).map((project) => (
              <li key={project.id} data-row-id={project.id}>
                <Link
                  to="/app/projects/$projectId"
                  params={{ projectId: project.id }}
                  className="flex min-h-13 flex-col gap-0.5 rounded-lg px-4 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:min-h-11"
                >
                  <span
                    data-slot="overview-project-name"
                    className="text-base font-medium break-words text-foreground [overflow-wrap:anywhere] md:text-sm"
                  >
                    {project.name}
                  </span>
                  <span className="text-sm text-text-secondary [overflow-wrap:anywhere]">{describe(project)}</span>
                </Link>
              </li>
            ))}
          </ul>
          {state === "stale" ? (
            <StaleNotice onRetry={onRetry} retrying={retrying}>
              Could not refresh. This list may be out of date.
            </StaleNotice>
          ) : null}
          {viewAll ? (
            <Link
              to="/app/projects"
              search={viewAll.search}
              data-slot="overview-view-all"
              className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
            >
              {viewAll.label}
            </Link>
          ) : null}
        </>
      );
      break;
  }

  return (
    <section
      aria-labelledby={headingId}
      data-overview-section={section}
      data-section-state={state}
      className="flex flex-col gap-3"
    >
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        {title}
      </h2>
      {content}
    </section>
  );
}
