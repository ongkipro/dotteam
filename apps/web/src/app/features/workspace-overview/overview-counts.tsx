import type { ProjectHealthState } from "@dotteam/shared/contracts/projects";
import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { StatusDot, type StatusDotTone } from "@/components/coordination/status-dot";
import { Skeleton } from "@/components/ui/skeleton";
import { FAILED_STATE_CLASS } from "./attention-state";
import { StaleNotice } from "./overview-section";
import { formatWibInstant } from "../../lib/format";
import {
  OVERVIEW_COUNTS,
  PORTFOLIO_HEALTH_BASIS,
  PORTFOLIO_HEALTH_COUNTS,
  type OverviewCount,
  type ProjectSummary,
} from "./overview-definitions";

// The UI-01 count grids over the one TASK-039 summary: the four project
// counts and (TASK-092) the portfolio health distribution, as plain labelled
// numbers, each a link to UI-02 filtered to the rows it counts; the
// underlined brand label marks the link at rest, not only on hover. A number
// appears only from a loaded summary: loading shows a still skeleton and a
// failed first load an error, never a `0`. After a failed refresh the last
// counts stay, labelled stale. Health counts carry a status dot beside their
// label, never color alone.

export type OverviewCountsState = "loading" | "error" | "ready" | "stale";

interface SummaryState {
  summary: ProjectSummary | undefined;
  state: OverviewCountsState;
  onRetry: () => void;
  retrying: boolean;
}

/** Still skeleton shaped like four counts; no digits. */
function CountsSkeleton({ label }: { label: string }) {
  return (
    <div data-slot="data-state" data-status="loading" aria-busy="true">
      <span role="status" aria-live="polite" className="sr-only">
        {label}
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

function SummaryCountGrid<Count extends OverviewCount>({
  section,
  title,
  description,
  counts,
  marker,
  loadingLabel,
  errorTitle,
  staleText,
  summary,
  state,
  onRetry,
  retrying,
}: SummaryState & {
  /** `data-overview-section` hook for tests and the UI gate. */
  section: string;
  title: string;
  /** Basis line under the heading, once the summary loaded. */
  description?: (summary: ProjectSummary) => ReactNode;
  counts: readonly Count[];
  /** Shown before a count's label (the health status dot). */
  marker?: (count: Count) => ReactNode;
  loadingLabel: string;
  errorTitle: string;
  staleText: (asOf: string) => string;
}) {
  const headingId = useId();
  let content;
  if (state === "loading") {
    content = <CountsSkeleton label={loadingLabel} />;
  } else if (state === "error" || summary === undefined) {
    content = <DataState state="error" title={errorTitle} onRetry={onRetry} retrying={retrying} className={FAILED_STATE_CLASS} />;
  } else {
    content = (
      <>
        {description ? (
          <p data-slot="overview-count-basis" className="text-sm text-text-secondary">
            {description(summary)}
          </p>
        ) : null}
        <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {counts.map((count) => {
            const value = count.value(summary);
            return (
              <li key={count.id}>
                <Link
                  to="/app/projects"
                  search={count.search}
                  data-overview-count={count.id}
                  className="group flex min-h-11 flex-col gap-1 rounded-md px-3 py-2 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {marker?.(count)}
                    <span
                      data-slot="overview-count-label"
                      className="text-sm text-brand underline decoration-1 underline-offset-4 group-hover:text-brand-hover"
                    >
                      {count.label}
                    </span>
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
            {staleText(formatWibInstant(summary.computedAt))}
          </StaleNotice>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} data-overview-section={section} data-section-state={state} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        {title}
      </h2>
      {content}
    </section>
  );
}

/** The four Batch 01 project counts (Active, Draft, On hold, Needs owner). */
export function OverviewCounts(props: SummaryState) {
  return (
    <SummaryCountGrid
      {...props}
      section="counts"
      title="Project counts"
      counts={OVERVIEW_COUNTS}
      loadingLabel="Loading project counts…"
      errorTitle="Project counts could not be loaded."
      staleText={(asOf) => `Could not refresh. These counts are as of ${asOf}.`}
    />
  );
}

const HEALTH_TONES: Readonly<Record<ProjectHealthState, StatusDotTone>> = {
  on_track: "success",
  at_risk: "warning",
  off_track: "danger",
  unknown: "unknown",
};

/** Portfolio health distribution with its WIB `computedAt` (TASK-092). */
export function PortfolioHealth(props: SummaryState) {
  return (
    <SummaryCountGrid
      {...props}
      section="portfolio-health"
      title="Portfolio health"
      description={(summary) => (
        <>
          {PORTFOLIO_HEALTH_BASIS} · computed{" "}
          <time data-slot="portfolio-health-computed-at" dateTime={summary.computedAt} className="tabular-nums">
            {formatWibInstant(summary.computedAt)}
          </time>
        </>
      )}
      counts={PORTFOLIO_HEALTH_COUNTS}
      marker={(count) => <StatusDot tone={HEALTH_TONES[count.id]} />}
      loadingLabel="Loading portfolio health…"
      errorTitle="Portfolio health could not be loaded."
      staleText={(asOf) => `Could not refresh. This health is as of ${asOf}.`}
    />
  );
}
