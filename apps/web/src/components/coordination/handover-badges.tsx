import type { HandoverStatus } from "@dotteam/shared";
import { cn } from "@/lib/utils";
import { custodySide, custodyText, handoverStatusLabel, type HandoverCustodyTeams } from "./logic/handover";
import { StatusDot, type StatusDotTone } from "./status-dot";

// Handover status and custody (`ui.coordination-kit`, TASK-086, DEC-022,
// `B03-L2-08`). Status is a dot plus its label; custody names the team that
// holds the work and whether it is the sending or receiving team.

const HANDOVER_TONES: Readonly<Record<HandoverStatus, StatusDotTone>> = {
  draft: "neutral",
  offered: "info",
  changes_requested: "warning",
  acknowledged: "success",
  closed: "neutral",
  canceled: "neutral",
};

export function HandoverStatusBadge({ status, className }: { status: HandoverStatus; className?: string }) {
  return (
    <span
      data-slot="handover-status"
      data-status={status}
      className={cn("inline-flex items-center gap-1.5 text-sm font-medium text-foreground", className)}
    >
      <StatusDot tone={HANDOVER_TONES[status]} />
      {handoverStatusLabel(status)}
    </span>
  );
}

export function CustodyBadge({ handover, className }: { handover: HandoverCustodyTeams; className?: string }) {
  return (
    <span
      data-slot="handover-custody"
      data-custody={custodySide(handover)}
      className={cn("inline-flex min-w-0 items-center text-sm text-text-secondary", className)}
    >
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{custodyText(handover)}</span>
    </span>
  );
}
