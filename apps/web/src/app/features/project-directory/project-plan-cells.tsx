import type { NextMilestone } from "@dotteam/shared/contracts/milestones";
import type { ProjectHealthView } from "@dotteam/shared/contracts/projects";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { cn } from "@/lib/utils";
import { formatCalendarDate } from "../../lib/format";

// Health and next milestone of one UI-02 row (`ui.project-directory`,
// TASK-092, DEC-022, `B03-L2-07`), from the live values of the project list.
// A row shows the kit `ProjectHealthBadge` with its computed reason clamped
// to two lines; under an active override the `Manual override by <Role>
// (computed: <Base>)` attribution stays, so the base health is never hidden,
// while the override reason and expiry move to the peek. The next milestone
// is a one-line truncated name over its WIB target date (the 1366 px
// escalation of the contract: compact date + truncated name).

/** Text of a row without an upcoming milestone (retainer, no baseline, all verified). */
export const NO_NEXT_MILESTONE = "None";

const ROW_HEALTH =
  "[&_[data-slot=health-override-expiry]]:hidden [&_[data-slot=health-override-reason]]:hidden [&_[data-slot=health-reason]]:line-clamp-2";

/** The kit badge for a table row or card: label, attribution and the computed reason. */
export function RowHealth({ health, className }: { health: ProjectHealthView; className?: string }) {
  return <ProjectHealthBadge health={health} className={cn(ROW_HEALTH, className)} />;
}

export function NextMilestoneText({
  milestone,
  layout,
}: {
  milestone: NextMilestone;
  /** `cell`: truncated name over the date; `inline`: wrapping `name · date` for cards and the peek. */
  layout: "cell" | "inline";
}) {
  if (milestone === null) {
    return (
      <span data-slot="next-milestone" data-next-milestone="none" className="text-text-muted">
        {NO_NEXT_MILESTONE}
      </span>
    );
  }
  const date = (
    <time dateTime={milestone.targetDate} className="tabular-nums">
      {formatCalendarDate(milestone.targetDate)}
    </time>
  );
  if (layout === "inline") {
    return (
      <span data-slot="next-milestone" className="[overflow-wrap:anywhere]">
        {milestone.name} · {date}
      </span>
    );
  }
  return (
    <span data-slot="next-milestone" className="flex min-w-0 flex-col">
      <span data-slot="next-milestone-name" title={milestone.name} className="block truncate">
        {milestone.name}
      </span>
      <span className="block text-text-secondary">{date}</span>
    </span>
  );
}
