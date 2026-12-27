import { MISSING_CHECKINS_DISCLAIMER, type MissingCheckins } from "@dotteam/shared/contracts/coordination";
import type { CalendarDate } from "@dotteam/shared";
import { ChevronLeft, ChevronRight, Info } from "lucide-react";
import { useId, useState } from "react";
import { DataState } from "@/components/data-state/data-state";
import { wibToday } from "@/components/execution/logic/due-date";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { ApiError } from "../../api/client";
import { useMissingCheckins } from "../../api/coordination";
import { formatRoleLabel, formatWibInstant } from "../../lib/format";
import { formatWeekdayDate, nextWorkday, previousWorkday } from "./weekly-summary-logic";

// Missing check-ins (`ui.project-updates`, TASK-093, `B03-L2-11`, AC-15):
// leaders only (`owner` all active non-owners, a Director or CTO their own
// teams; the page never renders it for Staff, and a `FORBIDDEN` answer
// hides it). The members of the reader's scope without a check-in on one WIB
// workday, ordered by name as the server sends them: a coordination check,
// labelled as such, with no ranking, score or per-person history.

/** `data-missing-checkins-state` of the section. */
export type MissingCheckinsState = "loading" | "error" | "empty" | "ready";

function summaryText(missing: MissingCheckins): string {
  const absent = missing.scopedMemberCount - missing.submittedCount;
  if (missing.scopedMemberCount === 0) return "No members were in your scope on this day.";
  if (absent <= 0) return "Every member in your scope checked in on this day.";
  return `${absent} of ${missing.scopedMemberCount} members in your scope have no check-in for this day.`;
}

export function MissingCheckinsSection() {
  const headingId = useId();
  const today = wibToday();
  // `null`: the server's default (today, or the Friday before on a weekend).
  const [date, setDate] = useState<CalendarDate | null>(null);
  const query = useMissingCheckins(date);
  const missing = query.data?.missingCheckins;

  // A role change after the page loaded: the server's answer hides the section.
  if (query.error instanceof ApiError && query.error.code === "FORBIDDEN") return null;

  let state: MissingCheckinsState;
  if (missing === undefined) state = query.isError ? "error" : "loading";
  else state = missing.items.length === 0 ? "empty" : "ready";

  const shown = missing?.date ?? date;
  const previous = shown === null ? undefined : previousWorkday(shown);
  const next = shown === null ? undefined : nextWorkday(shown, today);

  let body;
  if (state === "loading") {
    body = <DataState state="loading" label="Loading missing check-ins…" rows={2} className="py-0 [&_[data-slot=skeleton]]:animate-none" />;
  } else if (state === "error" || missing === undefined) {
    body = (
      <DataState
        state="error"
        title="Missing check-ins could not be loaded."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
        className="py-0"
      />
    );
  } else {
    body = (
      <>
        <p data-slot="missing-checkins-count" className="text-sm text-foreground">
          {summaryText(missing)}
        </p>
        {missing.items.length > 0 ? (
          <ul aria-label="Members without a check-in" className="divide-y divide-border rounded-lg border border-border">
            {missing.items.map((item) => (
              <li
                key={item.user.id}
                data-missing-checkin-user={item.user.id}
                className="flex flex-col gap-0.5 px-4 py-3 md:flex-row md:items-baseline md:justify-between md:gap-4"
              >
                <span className="font-medium break-words text-foreground [overflow-wrap:anywhere]">
                  {personName(item.user.name)}
                </span>
                <span className="text-sm break-words text-text-secondary [overflow-wrap:anywhere]">
                  {formatRoleLabel(item.role)}
                  {item.teams.length > 0 ? ` · ${item.teams.map((team) => team.name).join(", ")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {missing.truncated ? (
          <p className="text-sm text-text-secondary">Showing the first {missing.items.length} members by name.</p>
        ) : null}
        <p data-slot="missing-checkins-computed" className="text-sm text-text-secondary">
          Computed{" "}
          <time dateTime={missing.computedAt} className="tabular-nums">
            {formatWibInstant(missing.computedAt)}
          </time>
        </p>
      </>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-summary-section="missing-checkins"
      data-missing-checkins-state={state}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
          Missing check-ins
        </h2>
        <div role="group" aria-label="Workday" className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Previous workday"
            disabled={previous === undefined}
            onClick={() => (previous === undefined ? undefined : setDate(previous))}
            className="size-11 md:size-9"
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            // Already on the latest workday (also after stepping back and forward again).
            disabled={date === null || next === undefined}
            onClick={() => setDate(null)}
            className="h-11 md:h-9"
          >
            Latest workday
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label="Next workday"
            disabled={next === undefined}
            onClick={() => (next === undefined ? undefined : setDate(next))}
            className="size-11 md:size-9"
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          <span data-slot="missing-checkins-date" aria-live="polite" className="ps-1 text-sm font-medium text-foreground">
            {shown === null ? "\u00a0" : `${formatWeekdayDate(shown)} · WIB`}
          </span>
        </div>
      </div>
      <p data-slot="missing-checkins-disclaimer" className="flex min-w-0 items-start gap-2 text-sm text-text-secondary">
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-muted" />
        <span className="min-w-0">{missing?.disclaimer ?? MISSING_CHECKINS_DISCLAIMER}</span>
      </p>
      {body}
    </section>
  );
}
