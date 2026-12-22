import type { Milestone, MilestoneStatus } from "@dotteam/shared/contracts/milestones";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatCalendarDate, formatWibInstant } from "../../app/lib/format";
import { personName } from "../execution/logic/task-labels";
import { milestoneStatusLabel, milestoneTaskSummary } from "./logic/milestone";
import { StatusDot, type StatusDotTone } from "./status-dot";

// One milestone of the current baseline (`ui.coordination-kit`, TASK-086,
// DEC-024, `B03-L2-05`): name, status in words, weight, WIB target date,
// linked required tasks and who verified it. `actions` holds the screen's
// controls, which follow `milestone.allowedActions`.

const MILESTONE_TONES: Readonly<Record<MilestoneStatus, StatusDotTone>> = {
  active: "info",
  verified: "success",
  excluded: "neutral",
};

export function MilestoneRow({
  milestone,
  actions,
  className,
}: {
  milestone: Pick<Milestone, "id" | "name" | "status" | "weight" | "targetDate" | "verifiedAt" | "verifiedBy" | "tasks">;
  /** Verify or edit controls the screen renders from `milestone.allowedActions`. */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="milestone-row"
      data-milestone-id={milestone.id}
      data-status={milestone.status}
      className={cn("flex min-w-0 flex-col gap-2 py-3 text-sm md:flex-row md:items-start md:justify-between", className)}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium break-words text-foreground [overflow-wrap:anywhere]">{milestone.name}</span>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-secondary">
          <span data-slot="milestone-status" className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <StatusDot tone={MILESTONE_TONES[milestone.status]} />
            {milestoneStatusLabel(milestone.status)}
          </span>
          <span className="tabular-nums">Weight {milestone.weight}</span>
          <span>
            Target{" "}
            <time dateTime={milestone.targetDate} className="tabular-nums">
              {formatCalendarDate(milestone.targetDate)}
            </time>
          </span>
          <span data-slot="milestone-tasks">{milestoneTaskSummary(milestone.tasks)}</span>
        </div>
        {milestone.status === "verified" && milestone.verifiedAt !== null ? (
          <span data-slot="milestone-verified" className="text-text-muted">
            Verified
            {milestone.verifiedBy === null ? null : ` by ${personName(milestone.verifiedBy.name)}`}{" "}
            <time dateTime={milestone.verifiedAt} className="tabular-nums">
              {formatWibInstant(milestone.verifiedAt)}
            </time>
          </span>
        ) : null}
      </div>
      {actions === undefined ? null : <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
