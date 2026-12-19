// Shared synthetic fixture (docs/spec/12 §Shared synthetic fixture).
// Synthetic names only: no real email, token, key, bank detail or account ID.
import type { Actor, BaselineMilestone, LedgerEntryInput } from "@dotteam/shared";

function actor(id: string, role: Actor["role"], capabilities: Actor["capabilities"] = []): Actor {
  return Object.freeze({ id, role, capabilities: Object.freeze([...capabilities]) });
}

export const fixtureActors = Object.freeze({
  /** Owner/manager (`Paduka`). */
  owner: actor("usr_owner", "owner"),
  director: actor("usr_director", "director"),
  cto: actor("usr_cto", "cto"),
  teamAMember: actor("usr_team_a_member", "staff"),
  teamBMember: actor("usr_team_b_member", "staff"),
  unrelatedUser: actor("usr_unrelated", "staff"),
  /** Finance-only operator: execution role plus the explicit finance grant. */
  financeOperator: actor("usr_finance_operator", "staff", ["finance_operator"]),
});

export const fixtureTeams = Object.freeze({
  teamA: { id: "team_a", name: "Team A", member_ids: [fixtureActors.teamAMember.id] },
  teamB: { id: "team_b", name: "Team B", member_ids: [fixtureActors.teamBMember.id] },
});

export const fixtureClients = Object.freeze([
  { id: "cli_alpha", name: "Synthetic Client Alpha" },
  { id: "cli_beta", name: "Synthetic Client Beta" },
]);

/** Scoped agent: proposal-only, project-scoped (no secret material in the fixture). */
export const fixtureAgent = Object.freeze({
  id: "agt_scoped_reader",
  name: "Synthetic Scoped Agent",
  scopes: ["project:prj_shared_ab:read"],
});

export const fixtureProjects = Object.freeze({
  /** Shared by Team A and Team B; finite reporting. */
  sharedAB: {
    id: "prj_shared_ab",
    client_id: "cli_alpha",
    team_ids: [fixtureTeams.teamA.id, fixtureTeams.teamB.id],
    reporting_mode: "finite" as const,
    requiresOwnerApproval: false,
  },
  /** Private to Team B; retainer reporting. */
  privateB: {
    id: "prj_private_b",
    client_id: "cli_beta",
    team_ids: [fixtureTeams.teamB.id],
    reporting_mode: "retainer" as const,
    requiresOwnerApproval: true,
  },
});

/** Approved baseline v1: weights 20, 30, 50; the first two verified complete. */
export const fixtureBaselineV1Milestones: readonly BaselineMilestone[] = Object.freeze([
  { id: "ms_discovery", name: "Discovery", weight: 20, verified_fraction: 1 },
  { id: "ms_build", name: "Build", weight: 30, verified_fraction: 1 },
  { id: "ms_launch", name: "Launch", weight: 50, verified_fraction: 0 },
]);

/** Approved fourth milestone (weight 25) that creates baseline v2. */
export const fixtureV2AddedMilestone: BaselineMilestone = Object.freeze({
  id: "ms_extra_integration",
  name: "Extra integration",
  weight: 25,
  verified_fraction: 0,
});

export const fixtureV2Reason = "Client requested an additional integration milestone.";

/** Single-currency IDR finance fixture (whole rupiah, exponent 0). */
export const fixtureFinance = Object.freeze({
  contract_value_idr: 20_000_000,
  receipts_idr: 8_000_000,
  payments_idr: 3_000_000,
  net_cash_idr: 5_000_000,
});

export const fixtureLedgerInputs: readonly LedgerEntryInput[] = Object.freeze([
  {
    id: "led_receipt_termin_1",
    kind: "receipt",
    direction: "inflow",
    amount_idr: fixtureFinance.receipts_idr,
    transaction_date: "2026-12-01",
    scope: { kind: "project", project_id: fixtureProjects.sharedAB.id },
  },
  {
    id: "led_payment_vendor",
    kind: "expense",
    direction: "outflow",
    amount_idr: fixtureFinance.payments_idr,
    transaction_date: "2026-12-05",
    scope: { kind: "project", project_id: fixtureProjects.sharedAB.id },
  },
]);

/** Asset fixture: one active custodian; reassignment only after an acknowledged return. */
export const fixtureAsset = Object.freeze({
  id: "ast_laptop_01",
  first_custodian_id: fixtureActors.teamAMember.id,
  next_custodian_id: fixtureActors.teamBMember.id,
});
