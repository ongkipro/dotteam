import type { WeeklySummary } from "@dotteam/shared/contracts/coordination";
import type { CalendarDate } from "@dotteam/shared";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { Button } from "@/components/ui/button";
import { useWeeklySummary } from "../../api/coordination";
import { formatWibInstant } from "../../lib/format";
import { MissingCheckinsSection } from "./missing-checkins-section";
import { formatWeekRange, summaryGroups, weekNavigation } from "./weekly-summary-logic";

// Weekly summary tab of `/app/updates` (`ui.project-updates`, TASK-093,
// `B03-L2-11`, `B03-L2-14`, AC-15): the Monday–Sunday WIB week picker, one
// band of record counts (tasks, updates, blockers, handovers, milestones) over
// the projects the reader sees, the stale projects, and when the counts were
// computed on which basis. Every count is the server's: while loading or
// after a failure nothing is shown in place of a count (never an invented
// `0`). Leaders also get Missing check-ins below. At most four sections.

/** `data-summary-state` of the tab panel (the summary read). */
export type WeeklySummaryState = "loading" | "error" | "ready";

function SummaryBand({ summary }: { summary: WeeklySummary }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-summary-section="counts" className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Week at a glance
      </h2>
      <div className="grid grid-cols-1 divide-y divide-border rounded-lg border border-border md:grid-cols-5 md:divide-x md:divide-y-0">
        {summaryGroups(summary).map((group) => (
          <div key={group.key} data-summary-group={group.key} className="flex min-w-0 flex-col gap-2 px-4 py-3">
            <h3 className="text-sm font-medium text-text-secondary">{group.label}</h3>
            <dl className="flex flex-col gap-1">
              {group.counts.map((count) => (
                <div key={count.key} className="flex items-baseline justify-between gap-3">
                  <dt className="text-sm text-foreground">{count.label}</dt>
                  <dd data-summary-count={count.key} className="text-base font-semibold text-foreground tabular-nums">
                    {count.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}

function StaleProjects({ summary }: { summary: WeeklySummary }) {
  const headingId = useId();
  const { count, items } = summary.staleProjects;
  return (
    <section aria-labelledby={headingId} data-summary-section="stale" className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Stale projects <span className="font-normal text-text-secondary tabular-nums">({count})</span>
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-text-secondary">Every active project you can see has a posted update within its cadence.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {items.map((project) => (
            <li
              key={project.id}
              data-stale-project-id={project.id}
              className="flex flex-col gap-0.5 px-4 py-3 md:flex-row md:items-baseline md:justify-between md:gap-4"
            >
              <Link
                to="/app/projects/$projectId/updates"
                params={{ projectId: project.id }}
                className="inline-flex min-h-6 items-center self-start rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {project.name}
              </Link>
              <span className="text-sm text-text-secondary">
                Every {project.updateCadenceDays} {project.updateCadenceDays === 1 ? "day" : "days"} ·{" "}
                {project.lastPostedAt === null ? (
                  "No posted update"
                ) : (
                  <>
                    Last posted{" "}
                    <time dateTime={project.lastPostedAt} className="tabular-nums">
                      {formatWibInstant(project.lastPostedAt)}
                    </time>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {count > items.length ? (
        <p className="text-sm text-text-secondary">
          Showing {items.length} of {count} stale projects.
        </p>
      ) : null}
    </section>
  );
}

function SummaryBasis({ summary }: { summary: WeeklySummary }) {
  return (
    <div data-slot="summary-basis" className="flex min-w-0 flex-col gap-1 border-t border-border pt-3 text-sm text-text-secondary">
      <p>
        {summary.isCurrentWeek ? "Counts so far this week, computed " : "Computed "}
        <time data-slot="summary-computed-at" dateTime={summary.computedAt} className="tabular-nums">
          {formatWibInstant(summary.computedAt)}
        </time>{" "}
        over{" "}
        <span data-slot="summary-project-count" className="tabular-nums">
          {summary.projectCount} {summary.projectCount === 1 ? "project" : "projects"}
        </span>{" "}
        you can see.
      </p>
      <p>{summary.basis}</p>
    </div>
  );
}

export function WeeklySummaryPanel({ leader }: { leader: boolean }) {
  const today = wibToday();
  // `null`: the current WIB week, as the server computes it.
  const [weekStart, setWeekStart] = useState<CalendarDate | null>(null);
  const query = useWeeklySummary(weekStart);
  const summary = query.data?.summary;
  const navigation = weekNavigation(weekStart, today);
  const shownWeek = summary?.weekStart ?? navigation.shown;

  let state: WeeklySummaryState;
  if (summary === undefined) state = query.isError ? "error" : "loading";
  else state = "ready";

  let body;
  if (state === "loading") {
    body = <DataState state="loading" label="Loading the weekly summary…" rows={3} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (summary === undefined) {
    body = (
      <DataState
        state="error"
        title="The weekly summary could not be loaded."
        description="No counts are shown until it loads."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
        className="py-0"
      />
    );
  } else {
    body = (
      <>
        <SummaryBand summary={summary} />
        <StaleProjects summary={summary} />
        <SummaryBasis summary={summary} />
        {query.isError ? (
          <p role="alert" className="text-sm text-text-secondary">
            The summary could not be refreshed. These counts may be out of date.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <div data-summary-state={state} className="flex min-w-0 flex-col gap-8">
      <div className="flex min-w-0 flex-col gap-6">
        <div role="group" aria-label="Week" className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Previous week"
            onClick={() => setWeekStart(navigation.previous)}
            className="size-11 md:size-9"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={weekStart === null}
            onClick={() => setWeekStart(null)}
            className="h-11 md:h-9"
          >
            This week
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Next week"
            disabled={navigation.next === undefined}
            onClick={() => (navigation.next === undefined ? undefined : setWeekStart(navigation.next))}
            className="size-11 md:size-9"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 ps-1">
            <span data-slot="summary-week" aria-live="polite" className="text-base font-semibold text-foreground">
              {formatWeekRange(shownWeek)}
            </span>
            <span className="text-sm text-text-secondary">Monday–Sunday, WIB (Asia/Jakarta)</span>
          </p>
        </div>
        {body}
      </div>
      {leader ? <MissingCheckinsSection /> : null}
    </div>
  );
}
