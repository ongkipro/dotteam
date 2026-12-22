import type { Handover, HandoverAllowedActions, HandoverEventKind } from "@dotteam/shared/contracts/handovers";
import { HANDOVER_ID_MAX_LENGTH } from "@dotteam/shared/contracts/handovers";
import { z } from "zod";

// Display rules of the project Handovers tab (`ui.project-handovers`,
// TASK-090, AC-04, DEC-022, `B03-L2-08`, `B03-L2-09`). Custody always comes
// from the server's `custodyTeam` (through the kit's `CustodyBadge`); the
// actions a viewer sees are exactly the server's `allowedActions`.

/** `?handover=<id>` opens the detail drawer; an invalid value means "closed". */
export const handoverDetailSearchSchema = z.object({
  handover: z.string().min(1).max(HANDOVER_ID_MAX_LENGTH).optional().catch(undefined),
});
export type HandoverDetailSearch = z.infer<typeof handoverDetailSearchSchema>;

export const HANDOVER_EVENT_LABELS: Readonly<Record<HandoverEventKind, string>> = {
  created: "Created",
  updated: "Edited",
  offered: "Offered",
  changes_requested: "Changes requested",
  acknowledged: "Acknowledged",
  closed: "Closed",
  canceled: "Canceled",
  escalated: "Escalated to leadership",
};

/** The transitions a drawer can open, in button order (Edit is not part of this screen). */
export const HANDOVER_TRANSITIONS = ["offer", "request_changes", "acknowledge", "close", "cancel"] as const;
export type HandoverTransition = (typeof HANDOVER_TRANSITIONS)[number];

const ALLOWED_ACTION_FIELDS: Readonly<Record<HandoverTransition, keyof HandoverAllowedActions>> = {
  offer: "offer",
  request_changes: "requestChanges",
  acknowledge: "acknowledge",
  close: "close",
  cancel: "cancel",
};

/** The transitions the server allows this viewer now, in button order. */
export function allowedTransitions(allowed: HandoverAllowedActions): HandoverTransition[] {
  return HANDOVER_TRANSITIONS.filter((action) => allowed[ALLOWED_ACTION_FIELDS[action]]);
}

export interface HandoverTransitionCopy {
  /** Button and dialog submit label. */
  label: string;
  pendingLabel: string;
  title: string;
  description: string;
  destructive: boolean;
  /** `required`: Request changes; `optional`: Cancel; `none`: the rest. */
  reason: "required" | "optional" | "none";
  /** Page notice once the API confirmed it. */
  done: string;
}

export const HANDOVER_TRANSITION_COPY: Readonly<Record<HandoverTransition, HandoverTransitionCopy>> = {
  offer: {
    label: "Offer",
    pendingLabel: "Offering…",
    title: "Offer this handover",
    description:
      "The receiving team is asked to review it. Your team keeps custody until the receiving team acknowledges it.",
    destructive: false,
    reason: "none",
    done: "Handover offered.",
  },
  request_changes: {
    label: "Request changes",
    pendingLabel: "Sending…",
    title: "Request changes",
    description: "The sending team keeps custody and gets your reason. They can offer it again after the changes.",
    destructive: false,
    reason: "required",
    done: "Changes requested.",
  },
  acknowledge: {
    label: "Acknowledge",
    pendingLabel: "Acknowledging…",
    title: "Acknowledge this handover",
    description: "Custody moves to your team. Reading the handover does not acknowledge it; this does.",
    destructive: false,
    reason: "none",
    done: "Handover acknowledged. Custody moved to the receiving team.",
  },
  close: {
    label: "Close",
    pendingLabel: "Closing…",
    title: "Close this handover",
    description: "The handover is complete. It stays in the list and its history is kept.",
    destructive: false,
    reason: "none",
    done: "Handover closed.",
  },
  cancel: {
    label: "Cancel handover",
    pendingLabel: "Canceling…",
    title: "Cancel this handover",
    description: "The handover stops before it is acknowledged. Its history is kept.",
    destructive: true,
    reason: "optional",
    done: "Handover canceled.",
  },
};

/**
 * The escalation badge shows while the handover still waits for the
 * receiving team (`offered`) after the 24 working-hour WIB escalation
 * stamped it (`B03-L2-09`); the history keeps the event afterwards.
 */
export function showsEscalation(handover: Pick<Handover, "status" | "escalatedAt">): boolean {
  return handover.status === "offered" && handover.escalatedAt !== null;
}

/** `Delivery → Design`. */
export function handoverRouteText(handover: Pick<Handover, "sendingTeam" | "receivingTeam">): string {
  return `${handover.sendingTeam.name} → ${handover.receivingTeam.name}`;
}

/** Linked task count in words. */
export function taskCountText(count: number): string {
  return count === 1 ? "1 linked task" : `${count} linked tasks`;
}
