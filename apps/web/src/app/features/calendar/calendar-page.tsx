import type { CalendarDate } from "@dotteam/shared";
import { useMatches } from "@tanstack/react-router";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { Button } from "@/components/ui/button";
import { useCalendar, useTeamWorkspaces } from "../../api/coordination";
import { useProjectList } from "../../api/projects";
import { useIsMobile } from "../../hooks/use-mobile";
import { BOUNDED_LOADING_PULSE } from "../project-directory/project-display";
import { useCompleteList } from "../project-directory/use-complete-list";
import { CalendarAgenda } from "./calendar-agenda";
import { CalendarGrid } from "./calendar-grid";
import {
  applyCalendarSearch,
  calendarPeriodOf,
  calendarRangeOf,
  CALENDAR_VIEWS,
  canShiftAnchor,
  daysOf,
  hasCalendarFilters,
  isInRange,
  itemsByDate,
  periodTitle,
  shiftAnchor,
  type CalendarSearch,
  type CalendarView,
} from "./calendar-search";
import { CalendarToolbar } from "./calendar-toolbar";

// `/app/calendar` (`ui.calendar`, TASK-088, `B03-L2-13`, DEC-013): a read-only
// WIB month or week agenda of the reader's visible task due dates and
// milestone target dates, read live from `GET /api/v1/calendar` (no calendar
// table, no writes). The view, the shown period and the team and project
// filters live in the URL search. From 768 px it is a Monday-first grid;
// below 768 px a seven-column grid would clip, so the same items render as a
// chronological agenda of the shown month or week. Entries deep-link to the
// task or to the milestone's project Timeline.

/** `data-calendar-state` of the page `main`. */
export type CalendarState = "loading" | "error" | "empty" | "ready";

export function CalendarPage({
  search,
  onSearchChange,
}: {
  search: CalendarSearch;
  /** Period and view changes push a history entry; filter changes replace it. */
  onSearchChange: (next: CalendarSearch, options: { replace: boolean }) => void;
}) {
  const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
  const mobile = useIsMobile();
  const view: CalendarView = search.view ?? CALENDAR_VIEWS[0];
  const anchor: CalendarDate = search.date ?? wibToday();
  const range = calendarRangeOf(view, anchor);
  const period = calendarPeriodOf(view, anchor);
  const query = useCalendar({ from: range.from, to: range.to, teamId: search.teamId, projectId: search.projectId });
  const teamsQuery = useTeamWorkspaces();
  const projects = useCompleteList(useProjectList(search.teamId ? { teamId: search.teamId } : {}));

  const calendar = query.data?.calendar;
  const today = calendar?.today ?? wibToday();
  const items = calendar?.items ?? [];
  const byDate = itemsByDate(items);
  const periodDays = daysOf(period)
    .map((date) => ({ date, items: byDate.get(date) ?? [] }))
    .filter((day) => day.items.length > 0);
  const filtered = hasCalendarFilters(search);

  let state: CalendarState;
  if (query.isPending) state = "loading";
  else if (calendar === undefined) state = "error";
  else state = items.some((item) => isInRange(item.date, period)) ? "ready" : "empty";

  function change(patch: Partial<CalendarSearch>, replace: boolean) {
    onSearchChange(applyCalendarSearch(search, patch), { replace });
  }
  const resetFilters = () => change({ teamId: undefined, projectId: undefined }, true);
  const previousDisabled = !canShiftAnchor(view, anchor, -1);
  const nextDisabled = !canShiftAnchor(view, anchor, 1);
  const periodName = view === "month" ? "month" : "week";

  let body;
  if (state === "loading") {
    body = <DataState state="loading" label="Loading calendar…" rows={6} className={`py-0 ${BOUNDED_LOADING_PULSE}`} />;
  } else if (calendar === undefined) {
    body = (
      <DataState
        state="error"
        title="The calendar could not be loaded."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
        className="py-0"
      />
    );
  } else {
    const empty =
      state === "empty" ? (
        <DataState
          state="empty"
          title={`Nothing is due this ${periodName}`}
          description={
            filtered
              ? "No task due date or milestone target date matches these filters in this period."
              : "Task due dates and milestone target dates of projects you can see appear here."
          }
          action={
            filtered ? (
              <Button type="button" variant="outline" className="h-11 md:h-9" onClick={resetFilters}>
                Reset filters
              </Button>
            ) : undefined
          }
          className="py-0"
        />
      ) : null;
    body = (
      <>
        {query.isError ? (
          <p role="status" data-slot="calendar-stale" className="text-sm text-warning-text">
            Could not refresh. This calendar may be out of date.
          </p>
        ) : null}
        {calendar.truncated ? (
          <p data-slot="calendar-truncated" className="text-sm text-text-secondary">
            Showing the first {items.length} entries. Filter by team or project to see the rest.
          </p>
        ) : null}
        {mobile ? (
          (empty ?? <CalendarAgenda days={periodDays} today={today} />)
        ) : (
          <>
            {empty}
            <CalendarGrid
              view={view}
              range={range}
              period={period}
              today={today}
              byDate={byDate}
              onOpenWeek={(date) => change({ view: "week", date }, false)}
            />
          </>
        )}
      </>
    );
  }

  return (
    <main
      data-route-id={routeId}
      data-calendar-state={state}
      data-calendar-layout={mobile ? "agenda" : "grid"}
      data-calendar-from={range.from}
      data-calendar-to={range.to}
      className="flex min-w-0 flex-col bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-7xl min-w-0 flex-col gap-6">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Calendar</h1>
        <CalendarToolbar
          view={view}
          periodTitle={periodTitle(view, anchor)}
          previousDisabled={previousDisabled}
          nextDisabled={nextDisabled}
          onPrevious={() => {
            if (!previousDisabled) change({ date: shiftAnchor(view, anchor, -1) }, false);
          }}
          onToday={() => change({ date: undefined }, false)}
          onNext={() => {
            if (!nextDisabled) change({ date: shiftAnchor(view, anchor, 1) }, false);
          }}
          onViewChange={(next) => change({ view: next }, false)}
          teamId={search.teamId}
          projectId={search.projectId}
          teams={teamsQuery.data?.items.map((team) => ({ value: team.id, label: team.name }))}
          teamsFailed={teamsQuery.isError}
          projects={projects.items?.map((project) => ({ value: project.id, label: project.name }))}
          projectsFailed={projects.isError}
          // A new team narrows the project choices, so the old project is cleared.
          onTeamChange={(teamId) => change({ teamId, projectId: undefined }, true)}
          onProjectChange={(projectId) => change({ projectId }, true)}
          showReset={state !== "empty"}
          onReset={resetFilters}
        />
        {body}
      </div>
    </main>
  );
}
