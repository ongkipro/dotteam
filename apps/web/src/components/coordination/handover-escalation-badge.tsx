import { AlarmClock } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../app/lib/format";

// Handover escalation badge (`ui.coordination-kit`, TASK-090, `B03-L2-09`;
// one copy since TASK-099): an icon plus the word "Escalated", so the state
// is never color-only, and the WIB time it was stamped. By default the time
// is for screen readers only ("to leadership on …"), as on the project
// Handovers tab, its drawer, the Inbox and the workspace Overview; with
// `timeVisible` it is printed after the word, as in the Team Workspace's
// handover rows.

export function HandoverEscalationBadge({
  escalatedAt,
  timeVisible = false,
  className,
}: {
  escalatedAt: string;
  timeVisible?: boolean;
  className?: string;
}) {
  return (
    <span
      data-slot="handover-escalation"
      className={cn("inline-flex items-center gap-1.5 text-sm font-medium text-warning-text", className)}
    >
      <AlarmClock aria-hidden="true" className="size-4 shrink-0" />
      {timeVisible ? (
        <>
          Escalated{" "}
          <time dateTime={escalatedAt} className="font-normal tabular-nums">
            {formatWibInstant(escalatedAt)}
          </time>
        </>
      ) : (
        <>
          Escalated
          <span className="sr-only">
            {" "}
            to leadership on <time dateTime={escalatedAt}>{formatWibInstant(escalatedAt)}</time>
          </span>
        </>
      )}
    </span>
  );
}
