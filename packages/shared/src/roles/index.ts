import { forbidden, ok, type DomainResult } from "../result/index";

// Organization roles from DEC-020: `owner` (Paduka), `Director`, `CTO`, `Staff`.
// Stored as lowercase codes; `ROLE_LABELS` holds the display spelling.
export type OrgRole = "owner" | "director" | "cto" | "staff";

export const ROLE_LABELS: Readonly<Record<OrgRole, string>> = {
  owner: "owner",
  director: "Director",
  cto: "CTO",
  staff: "Staff",
};

// Explicit grants independent of role (DEC-025: recording finance entries
// requires the `Finance` operator capability).
export type Capability = "finance_operator";

export interface Actor {
  readonly id: string;
  readonly role: OrgRole;
  readonly capabilities: readonly Capability[];
}

/** `Director`, `CTO` and `owner` hold operational authority within assigned scope (DEC-020). */
export function isLeader(actor: Actor): boolean {
  return actor.role === "owner" || actor.role === "director" || actor.role === "cto";
}

export function hasCapability(actor: Actor, capability: Capability): boolean {
  return actor.capabilities.includes(capability);
}

export function requireLeader(actor: Actor, action: string): DomainResult<Actor> {
  if (!isLeader(actor)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot ${action}; Director, CTO or owner required.`);
  }
  return ok(actor);
}

/**
 * Strategic approval gate (DEC-020): on a project with `requiresOwnerApproval = true`
 * only the `owner` may approve; otherwise `Director`, `CTO` or `owner` may.
 * `Staff` is always denied. Used for scope/baseline, publication, budget,
 * procurement and final-handover retention approvals.
 */
export function authorizeLeaderApproval(
  actor: Actor,
  requiresOwnerApproval: boolean,
  action: string,
): DomainResult<Actor> {
  if (actor.role === "owner") return ok(actor);
  if (!isLeader(actor)) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot ${action}.`);
  }
  if (requiresOwnerApproval) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot ${action} unilaterally; this project requires owner approval.`);
  }
  return ok(actor);
}
