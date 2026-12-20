import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StaleNotice } from "./overview-section";
import { formatWibInstant } from "../../lib/format";
import { OVERVIEW_COUNTS, type ProjectSummary } from "./overview-definitions";

// The four project counts of UI-01 as plain labelled numbers, each a link to
// UI-02 filtered to the rows it counts; the underlined brand label marks the
// link at rest, not only on hover. A number appears only from a loaded
// summary: loading shows a still skeleton and a failed first load an error,
// never a `0`. After a failed refresh the last counts stay, labelled stale.

export type OverviewCountsState = "loading" | "error" | "ready" | "stale";

/** Still skeleton shaped like the four counts; no digits. */
function CountsSkeleton() {
  return (
    <div data-slot="data-state" data-status="loading" aria-busy="true">
      <span role="status" aria-live="polite" className="sr-only">
        Loading project counts…
      </span>
      <div aria-hidden="true" className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {OVERVIEW_COUNTS.map((count) => (
          <div key={count.id} className="flex flex-col gap-2 px-3 py-2">
            <Skeleton className="h-4 w-20 animate-none" />
            <Skeleton className="h-8 w-12 animate-none" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function OverviewCounts({
  summary,
  state,
  onRetry,
  retrying,
}: {
  summary: ProjectSummary | undefined;
  state: OverviewCountsState;
  onRetry: () => void;
  retrying: boolean;
}) {
  const headingId = useId();
  let content;
  if (state === "loading") {
    content = <CountsSkeleton />;
  } else if (state === "error" || summary === undefined) {
    content = (
      <DataState
        state="error"
        title="Project counts could not be loaded."
        onRetry={onRetry}
        retrying={retrying}
        className="py-0"
      />
    );
  } else {
    content = (
      <>
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {OVERVIEW_COUNTS.map((count) => {
            const value = count.value(summary);
            return (
              <li key={count.id}>
                <Link
                  to="/app/projects"
                  search={count.search}
                  data-overview-count={count.id}
                  className="group flex min-h-11 flex-col gap-1 rounded-md px-3 py-2 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    data-slot="overview-count-label"
                    className="text-sm text-brand underline decoration-1 underline-offset-4 group-hover:text-brand-hover"
                  >
                    {count.label}
                  </span>
                  <span
                    data-slot="overview-count-value"
                    className="text-[28px] leading-9 font-semibold text-foreground tabular-nums"
                  >
                    {value}
                    <span className="sr-only"> {value === 1 ? "project" : "projects"}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {state === "stale" ? (
          <StaleNotice onRetry={onRetry} retrying={retrying}>
            Could not refresh. These counts are as of {formatWibInstant(summary.computedAt)}.
          </StaleNotice>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} data-overview-section="counts" data-section-state={state} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Project counts
      </h2>
      {content}
    </section>
  );
}
