import type { NextMilestone } from "@dotteam/shared/contracts/milestones";
import type { ProjectHealthView } from "@dotteam/shared/contracts/projects";
import { useEffect, useRef, useState } from "react";
import { healthDisplay } from "@/components/coordination/logic/health";
import { ProjectHealthBadge } from "@/components/coordination/project-health-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatCalendarDate } from "../../lib/format";

// Health and next milestone of one UI-02 row (`ui.project-directory`,
// TASK-092, DEC-022, `B03-L2-07`), from the live values of the project list.
// A row shows the kit `ProjectHealthBadge` with its computed reason clamped
// to two lines from `lg`, hidden in the narrow 768–1023 px rail table so it
// never cuts to "Computed reason:…", with the full text reachable on hover and
// focus via tooltip ONLY while hidden or clipped (REPAIR-UI-LOWS 3). Under an
// active override the `Manual override by <Role> (computed: <Base>)`
// attribution stays, so the base health is never hidden, while the override
// reason and expiry move to the peek. The next milestone is a one-line
// truncated name over its WIB target date (the 1366 px escalation of the
// contract: compact date + truncated name).

/** Text of a row without an upcoming milestone (retainer, no baseline, all verified). */
export const NO_NEXT_MILESTONE = "None";

const ROW_HEALTH =
  "[&_[data-slot=health-override-expiry]]:hidden [&_[data-slot=health-override-reason]]:hidden md:max-lg:[&_[data-slot=health-reason]]:hidden lg:[&_[data-slot=health-reason]]:line-clamp-2";

function isReasonHiddenOrClipped(root: HTMLElement | null): boolean {
  const reasonEl = root?.querySelector<HTMLElement>("[data-slot=health-reason]");
  if (!reasonEl) return false;
  const hidden = reasonEl.getClientRects().length === 0;
  const clipped = reasonEl.scrollHeight > reasonEl.clientHeight + 1 || reasonEl.scrollWidth > reasonEl.clientWidth + 1;
  return hidden || clipped;
}

/** The kit badge for a table row or card: label, attribution and the computed reason (with tooltip only when hidden or clipped). */
export function RowHealth({
  health,
  className,
  withTooltip = true,
}: {
  health: ProjectHealthView;
  className?: string;
  /** Disabled on cards where the full reason is always visible. */
  withTooltip?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [needsTooltip, setNeedsTooltip] = useState(false);
  const { label, reason, override } = healthDisplay(health);
  const tooltipText = override === null ? reason : `${override.attribution}. Computed reason: ${reason}`;

  useEffect(() => {
    if (!withTooltip) return;
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const needed = isReasonHiddenOrClipped(node);
      setNeedsTooltip(needed);
      if (!needed) setOpen(false);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(node);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [withTooltip, health]);

  if (!withTooltip) {
    return <ProjectHealthBadge health={health} className={cn(ROW_HEALTH, className)} />;
  }

  function changeOpen(next: boolean) {
    if (!next) {
      setOpen(false);
      return;
    }
    const needed = isReasonHiddenOrClipped(ref.current);
    setNeedsTooltip(needed);
    setOpen(needed);
  }

  return (
    <Tooltip open={open} onOpenChange={changeOpen}>
      <TooltipTrigger asChild>
        <span
          ref={ref}
          tabIndex={needsTooltip ? 0 : undefined}
          role={needsTooltip ? "note" : undefined}
          aria-label={needsTooltip ? `Health: ${label}. ${tooltipText}` : undefined}
          data-slot="health-tooltip-trigger"
          className="block min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ProjectHealthBadge health={health} className={cn(ROW_HEALTH, className)} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="max-w-sm text-sm">
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  );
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
