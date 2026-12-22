import type { ProjectHealthView } from "@dotteam/shared/contracts/projects";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../app/lib/format";
import { healthDisplay, type HealthDisplayState } from "./logic/health";
import { StatusDot, type StatusDotTone } from "./status-dot";

// Live project health (`ui.coordination-kit`, TASK-086, DEC-022, `B03-L2-07`,
// AC-15): a dot plus the effective health in words and the computed reason.
// Under an active override it adds `Manual override by <Role> (computed:
// <Base>)`, the override reason and its WIB expiry, so the computed base
// health is never hidden.

const HEALTH_TONES: Readonly<Record<HealthDisplayState, StatusDotTone>> = {
  on_track: "success",
  at_risk: "warning",
  off_track: "danger",
  unknown: "unknown",
  closed: "neutral",
};

export function ProjectHealthBadge({ health, className }: { health: ProjectHealthView; className?: string }) {
  const { state, label, reason, override } = healthDisplay(health);
  const wrap = "break-words text-text-secondary [overflow-wrap:anywhere]";
  return (
    <div
      data-slot="project-health"
      data-health={state}
      data-override={override === null ? undefined : ""}
      className={cn("flex min-w-0 flex-col gap-0.5 text-sm", className)}
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <StatusDot tone={HEALTH_TONES[state]} />
        {label}
      </span>
      {override === null ? (
        <span data-slot="health-reason" className={wrap}>
          {reason}
        </span>
      ) : (
        <>
          <span data-slot="health-override" className="text-text-secondary">
            {override.attribution}
          </span>
          <span data-slot="health-override-reason" className={wrap}>
            Override reason: {override.reason}
          </span>
          <span data-slot="health-reason" className={wrap}>
            Computed reason: {reason}
          </span>
          <span data-slot="health-override-expiry" className="text-text-muted">
            Override expires{" "}
            <time dateTime={override.expiresAt} className="tabular-nums">
              {formatWibInstant(override.expiresAt)}
            </time>
          </span>
        </>
      )}
    </div>
  );
}
