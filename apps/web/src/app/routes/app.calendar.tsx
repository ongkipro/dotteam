import { createFileRoute } from "@tanstack/react-router";
import { CalendarPage } from "../features/calendar/calendar-page";
import { calendarSearchSchema, type CalendarSearch } from "../features/calendar/calendar-search";

/**
 * `/app/calendar`: the read-only WIB calendar (TASK-088, `B03-L2-13`). The
 * view, the shown period and the filters live in the validated URL search, so
 * they survive refresh and browser Back: a period or view change pushes a
 * history entry, a filter change replaces it.
 */
export const Route = createFileRoute("/app/calendar")({
  validateSearch: calendarSearchSchema,
  component: CalendarRoute,
});

function CalendarRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  function changeSearch(next: CalendarSearch, options: { replace: boolean }) {
    void navigate({ search: next, replace: options.replace });
  }
  return <CalendarPage search={search} onSearchChange={changeSearch} />;
}
