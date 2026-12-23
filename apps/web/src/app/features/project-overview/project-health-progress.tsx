import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { useId, type Ref } from "react";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { ProjectProgressDisplay } from "@/components/coordination/project-progress-display";
import { Button } from "@/components/ui/button";
import { useProjectMilestones } from "../../api/milestones";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";

// Health and progress of UI-03 (`ui.project-overview`, TASK-092, DEC-022,
// DEC-024, `B03-L2-05`/`07`, AC-15): the live WIB health from the project
// detail as the kit `ProjectHealthBadge` (under an override the computed base
// health and its reason stay visible) with its `computedAt`, the leader-only
// Override health action when `allowedActions.overrideHealth` allows it, the
// next milestone, and the kit `ProjectProgressDisplay`: weighted milestone
// progress for a finite project, the period KPI table for a retainer (never a
// percentage or bar; a missing actual reads `Unknown`).

/** Why a project shows no next milestone. */
function noNextMilestoneReason(project: ProjectDetail): string {
  const progress = project.progress;
  if (progress.reportingMode === "retainer") return "A retainer reports period KPIs instead of milestones.";
  if (progress.progress.kind === "unknown" && progress.progress.reason === "no_baseline") return "No baseline yet.";
  return "No active milestone in the current baseline.";
}

/** A retainer's period KPIs come from the plan read; until it answers, the list summary stands in. */
function RetainerProgress({ project }: { project: ProjectDetail }) {
  const milestones = useProjectMilestones(project.id);
  return <ProjectProgressDisplay progress={milestones.data?.progress ?? project.progress} />;
}

export function HealthAndProgress({
  project,
  onOverride,
  overrideOpen,
  overrideButtonRef,
}: {
  project: ProjectDetail;
  /** Present when the caller may override health (`allowedActions.overrideHealth`). */
  onOverride?: () => void;
  overrideOpen: boolean;
  overrideButtonRef: Ref<HTMLButtonElement>;
}) {
  const headingId = useId();
  const next = project.nextMilestone;
  return (
    <section aria-labelledby={headingId} data-slot="health-and-progress" className="flex flex-col gap-4">
      <h2 id={headingId} className="text-base font-semibold text-foreground">
        Health and progress
      </h2>
      <div className="grid grid-cols-1 gap-x-6 gap-y-5 md:grid-cols-2">
        <div data-property="health" className="flex min-w-0 flex-col gap-1.5">
          <span className="text-sm text-text-secondary">Health</span>
          <ProjectHealthBadge health={project.health} />
          <span data-slot="health-computed-at" className="text-sm text-text-muted">
            Computed{" "}
            <time dateTime={project.health.computedAt} className="tabular-nums">
              {formatWibInstant(project.health.computedAt)}
            </time>
          </span>
          {onOverride ? (
            <Button
              ref={overrideButtonRef}
              type="button"
              variant="outline"
              onClick={onOverride}
              aria-haspopup="dialog"
              aria-expanded={overrideOpen}
              className="mt-1 h-11 self-start md:h-9"
            >
              Override health
            </Button>
          ) : null}
        </div>
        <div data-property="next-milestone" className="flex min-w-0 flex-col gap-1.5">
          <span className="text-sm text-text-secondary">Next milestone</span>
          {next === null ? (
            <span className="text-sm text-foreground">
              None
              <span className="block text-text-secondary">
                {noNextMilestoneReason(project)}
              </span>
            </span>
          ) : (
            <span className="text-sm">
              <span className="block font-medium break-words text-foreground [overflow-wrap:anywhere]">{next.name}</span>
              <span className="block text-text-secondary">
                Target{" "}
                <time dateTime={next.targetDate} className="tabular-nums">
                  {formatCalendarDate(next.targetDate)}
                </time>
              </span>
            </span>
          )}
        </div>
        <div data-property="progress" className="flex min-w-0 flex-col gap-1.5 md:col-span-2">
          {project.reportingMode === "retainer" ? (
            <RetainerProgress project={project} />
          ) : (
            <ProjectProgressDisplay progress={project.progress} />
          )}
        </div>
      </div>
    </section>
  );
}
