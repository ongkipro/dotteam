import { AlarmClock } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatWibInstant } from "../../lib/format";

// Feature-local escalation badge (`ui.project-handovers`, TASK-090,
// `B03-L2-09`): the coordination kit has none. Icon plus the word
// "Escalated", so the state is never color-only; the time it was stamped is
// in WIB.

export function HandoverEscalationBadge({ escalatedAt, className }: { escalatedAt: string; className?: string }) {
  return (
    <span
      data-slot="handover-escalation"
      className={cn("inline-flex items-center gap-1.5 text-sm font-medium text-warning-text", className)}
    >
      <AlarmClock aria-hidden="true" className="size-4 shrink-0" />
      Escalated
      <span className="sr-only">
        {" "}
        to leadership on <time dateTime={escalatedAt}>{formatWibInstant(escalatedAt)}</time>
      </span>
    </span>
  );
}
