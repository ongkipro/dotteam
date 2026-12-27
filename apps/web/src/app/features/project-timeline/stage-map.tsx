import type { Milestone, MilestoneStatus } from "@dotteam/shared/contracts/milestones";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
import { milestoneStatusLabel } from "@/components/coordination/logic/milestone";
import { MilestoneRow } from "@/components/coordination/milestone-row";
import { StatusDot, type StatusDotTone } from "@/components/coordination/status-dot";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCalendarDate } from "../../lib/format";
import { isTaskStatus, stageGeometry, unfinishedRequiredTasks } from "./timeline-logic";

// Read-only stage map and milestone list of the UI-08 Timeline tab
// (`ui.project-timeline`, TASK-089, DEC-024, `docs/spec/04` UI-08). Both
// render the same ordered stages and share one selection: choosing a stage on
// the map selects (and reveals) the same milestone in the list, and the
// list's Details button selects the same stage on the map. Below 1024 px the
// map is a vertical stage list; from `lg` each stage gets a horizontal bar on
// one shared WIB date axis, drawn with CSS only and clamped inside an
// overflow-hidden track. Nothing is dragged: every action is a button.

const STAGE_TONES: Readonly<Record<MilestoneStatus, StatusDotTone>> = {
  active: "info",
  verified: "success",
  excluded: "neutral",
};

const BAR_FILLS: Readonly<Record<MilestoneStatus, string>> = {
  active: "bg-brand",
  verified: "bg-success-text",
  excluded: "bg-control-boundary",
};

/** The smallest drawn bar, so a one-day stage stays visible. */
const MIN_BAR = "4px";

export function milestoneDomId(prefix: string, milestoneId: string): string {
  return `${prefix}-${milestoneId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

export function StageMap({
  stages,
  today,
  nextMilestoneId,
  selectedId,
  listPrefix,
  onSelect,
}: {
  stages: readonly Milestone[];
  today: string;
  nextMilestoneId: string | null;
  selectedId: string | null;
  /** Id prefix of the milestone list rows, so each stage controls its row. */
  listPrefix: string;
  onSelect: (milestoneId: string) => void;
}) {
  const headingId = useId();
  const geometry = stageGeometry(stages, today);
  return (
    <section aria-labelledby={headingId} data-timeline-section="stage-map" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
          Stage map
        </h2>
        <p className="text-sm text-text-secondary">Read-only. Dates are calendar days (WIB).</p>
      </div>
      <div data-slot="stage-map" className="min-w-0 overflow-hidden rounded-lg border border-border bg-background p-4">
        <div
          aria-hidden="true"
          data-slot="stage-axis"
          className="mb-2 hidden grid-cols-[minmax(0,16rem)_minmax(0,1fr)] gap-4 text-xs text-text-muted lg:grid"
        >
          <span />
          <span className="relative flex justify-between tabular-nums">
            <span>{formatCalendarDate(geometry.axisStart)}</span>
            <span>{formatCalendarDate(geometry.axisEnd)}</span>
          </span>
        </div>
        <ol aria-label="Stages" className="flex min-w-0 flex-col">
          {stages.map((stage, index) => {
            const bar = geometry.bars[index];
            const selected = stage.id === selectedId;
            const isNext = stage.id === nextMilestoneId;
            return (
              <li
                key={stage.id}
                data-stage-id={stage.id}
                data-status={stage.status}
                data-selected={selected}
                className={cn(
                  "relative grid min-w-0 gap-2 border-s-2 ps-4 pb-3 last:pb-0",
                  "lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] lg:items-center lg:gap-4 lg:border-s-0 lg:ps-0 lg:pb-2",
                  stage.status === "verified" ? "border-success-text" : "border-border",
                )}
              >
                <button
                  type="button"
                  aria-pressed={selected}
                  aria-controls={milestoneDomId(listPrefix, stage.id)}
                  onClick={() => onSelect(stage.id)}
                  className={cn(
                    "flex min-h-11 min-w-0 flex-col items-start gap-0.5 rounded-md border px-2 py-1.5 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9",
                    selected ? "border-brand" : "border-transparent hover:bg-surface",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="font-medium text-text-muted tabular-nums">{index + 1}.</span>
                    <span className="min-w-0 truncate font-medium text-foreground">{stage.name}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-text-secondary">
                    <span data-slot="stage-status" className="inline-flex items-center gap-1.5">
                      <StatusDot tone={STAGE_TONES[stage.status]} />
                      {milestoneStatusLabel(stage.status)}
                    </span>
                    <span className="tabular-nums">
                      <span className="sr-only">Target </span>
                      {formatCalendarDate(stage.targetDate)}
                    </span>
                    {isNext ? <span data-slot="stage-next" className="font-medium text-foreground">Next</span> : null}
                  </span>
                </button>
                <div
                  aria-hidden="true"
                  data-slot="stage-track"
                  className="relative hidden h-6 min-w-0 overflow-hidden rounded-sm bg-surface lg:block"
                >
                  <span
                    data-slot="stage-today"
                    className="absolute inset-y-0 w-px bg-control-boundary"
                    style={{ left: `${geometry.today}%` }}
                  />
                  {bar === undefined ? null : (
                    <span
                      data-slot="stage-bar"
                      data-left={bar.left.toFixed(2)}
                      data-width={bar.width.toFixed(2)}
                      className={cn(
                        "absolute inset-y-1 rounded-sm",
                        BAR_FILLS[stage.status],
                        selected && "ring-2 ring-ring ring-offset-1",
                      )}
                      style={{
                        left: `min(${bar.left}%, calc(100% - ${MIN_BAR}))`,
                        width: `max(${MIN_BAR}, ${bar.width}%)`,
                      }}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="mt-3 hidden text-xs text-text-muted lg:block">
          The vertical line marks today ({formatCalendarDate(today)}).
        </p>
      </div>
    </section>
  );
}

function MilestoneDetail({ milestone }: { milestone: Milestone }) {
  const unfinished = unfinishedRequiredTasks(milestone);
  return (
    <div data-slot="milestone-detail" className="flex flex-col gap-3 pb-3 text-sm">
      <div className="flex flex-col gap-1">
        <span className="font-medium text-foreground">Acceptance criteria</span>
        <p className="break-words whitespace-pre-line text-text-secondary [overflow-wrap:anywhere]">
          {milestone.criteria.trim() === "" ? "No criteria recorded." : milestone.criteria}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <span className="font-medium text-foreground">Linked tasks</span>
        {milestone.tasks.length === 0 ? (
          <p className="text-text-secondary">No linked tasks.</p>
        ) : (
          <ul data-slot="milestone-linked-tasks" className="flex flex-col divide-y divide-border border-y border-border">
            {milestone.tasks.map((task) => (
              <li
                key={task.taskId}
                data-task-id={task.taskId}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
              >
                <Link
                  to="/app/tasks/$taskId"
                  params={{ taskId: task.taskId }}
                  className="inline-flex min-h-6 min-w-0 items-center rounded-sm font-medium break-words text-foreground underline-offset-4 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {task.title}
                </Link>
                <span className="flex flex-wrap items-center gap-x-3 text-text-secondary">
                  {isTaskStatus(task.status) ? <TaskStatusLabel status={task.status} /> : <span>{task.status}</span>}
                  <span>{task.required ? "Required" : "Optional"}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {milestone.status === "active" && unfinished.length > 0 ? (
          <p data-slot="milestone-unfinished" className="text-text-secondary">
            {unfinished.length} required linked task{unfinished.length === 1 ? " is" : "s are"} not done yet.
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function MilestoneList({
  stages,
  selectedId,
  listPrefix,
  onSelect,
  renderActions,
}: {
  stages: readonly Milestone[];
  selectedId: string | null;
  listPrefix: string;
  onSelect: (milestoneId: string | null) => void;
  /** Verify and Edit tasks, from `milestone.allowedActions`. */
  renderActions: (milestone: Milestone) => ReactNode;
}) {
  const headingId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  return (
    <section aria-labelledby={headingId} data-timeline-section="milestones" className="flex min-w-0 flex-col gap-3">
      <h2 id={headingId} className="text-lg leading-6 font-semibold text-foreground">
        Milestones
      </h2>
      <ol ref={listRef} aria-label="Milestones" className="flex flex-col divide-y divide-border rounded-lg border border-border bg-background">
        {stages.map((milestone) => {
          const selected = milestone.id === selectedId;
          const actions = renderActions(milestone);
          return (
            <li
              key={milestone.id}
              id={milestoneDomId(listPrefix, milestone.id)}
              data-milestone-item={milestone.id}
              data-selected={selected}
              aria-current={selected ? "true" : undefined}
              className={cn("scroll-mt-4 border-s-2 px-4", selected ? "border-s-brand" : "border-s-transparent")}
            >
              <MilestoneRow
                milestone={milestone}
                actions={
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-11 md:h-9"
                      aria-expanded={selected}
                      onClick={() => onSelect(selected ? null : milestone.id)}
                    >
                      {selected ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                      Details<span className="sr-only"> of {milestone.name}</span>
                    </Button>
                    {actions}
                  </>
                }
              />
              {selected ? <MilestoneDetail milestone={milestone} /> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
