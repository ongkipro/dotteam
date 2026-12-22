import { HANDOVER_STATUS_LABELS, type HandoverStatus } from "@dotteam/shared";
import type { Handover } from "@dotteam/shared/contracts/handovers";

// Display text of a cross-team handover (`ui.coordination-kit`, TASK-086,
// DEC-022, `B03-L2-08`). Custody is the server's `custodyTeam`: the sending
// team through `Draft`, `Offered` and `Changes requested`, the receiving team
// once `Acknowledged`. The badge names the team and its side in words.

export type HandoverCustodyTeams = Pick<Handover, "sendingTeam" | "receivingTeam" | "custodyTeam">;

export type CustodySide = "sending" | "receiving";

export function handoverStatusLabel(status: HandoverStatus): string {
  return HANDOVER_STATUS_LABELS[status];
}

/** Which side holds custody: the receiving team only when the server says so. */
export function custodySide(handover: HandoverCustodyTeams): CustodySide {
  return handover.custodyTeam.id === handover.receivingTeam.id ? "receiving" : "sending";
}

/** `Custody: Delivery (sending team)`. */
export function custodyText(handover: HandoverCustodyTeams): string {
  return `Custody: ${handover.custodyTeam.name} (${custodySide(handover)} team)`;
}
