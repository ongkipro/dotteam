import type { DomainResult } from "../result/index";
import { authorizeLeaderApproval, type Actor } from "../roles/index";
import { isAmountIdr } from "./currency";

// Budget utilization and estimated project gross margin (DEC-025). Together
// with Net Cash Movement (ledger.ts) these are three strictly separate bases;
// none feeds another.

export const BUDGET_UTILIZATION_LABEL = "Budget Utilization";
export const GROSS_MARGIN_BASIS_LABEL = "Contract vs Direct Paid + Committed Costs";

function assertAmounts(values: Record<string, number>): void {
  for (const [name, value] of Object.entries(values)) {
    if (!isAmountIdr(value)) throw new RangeError(`${name} must be a non-negative whole-rupiah integer.`);
  }
}

function assertSafeTotal(name: string, total: number): number {
  if (!Number.isSafeInteger(total)) throw new RangeError(`${name} exceeds the safe integer range.`);
  return total;
}

export interface BudgetUtilization {
  readonly total_budget_idr: number;
  /** Actual paid cash. */
  readonly actual_paid_idr: number;
  /** Unpaid commitments; never mixed into cash balances. */
  readonly committed_unpaid_idr: number;
  readonly utilized_idr: number;
  readonly remaining_idr: number;
  readonly overage_idr: number;
  /** `Actual Paid + Committed Unpaid > Total Budget`. */
  readonly overage: boolean;
  readonly basis_label: typeof BUDGET_UTILIZATION_LABEL;
}

export function computeBudgetUtilization(input: {
  readonly total_budget_idr: number;
  readonly actual_paid_idr: number;
  readonly committed_unpaid_idr: number;
}): BudgetUtilization {
  assertAmounts(input);
  const utilized = assertSafeTotal("utilized_idr", input.actual_paid_idr + input.committed_unpaid_idr);
  return {
    total_budget_idr: input.total_budget_idr,
    actual_paid_idr: input.actual_paid_idr,
    committed_unpaid_idr: input.committed_unpaid_idr,
    utilized_idr: utilized,
    remaining_idr: Math.max(0, input.total_budget_idr - utilized),
    overage_idr: Math.max(0, utilized - input.total_budget_idr),
    overage: utilized > input.total_budget_idr,
    basis_label: BUDGET_UTILIZATION_LABEL,
  };
}

export interface GrossMarginEstimate {
  readonly contract_value_idr: number;
  readonly direct_paid_idr: number;
  readonly direct_committed_idr: number;
  /** `contract_value_idr - (direct_paid_idr + direct_committed_idr)`; may be negative. */
  readonly gross_margin_est_idr: number;
  readonly basis_label: typeof GROSS_MARGIN_BASIS_LABEL;
}

/** Direct costs only; company/division overhead and shared SaaS are excluded unless allocated to the project. */
export function computeGrossMarginEstimate(input: {
  readonly contract_value_idr: number;
  readonly direct_paid_idr: number;
  readonly direct_committed_idr: number;
}): GrossMarginEstimate {
  assertAmounts(input);
  const directCosts = assertSafeTotal("direct costs", input.direct_paid_idr + input.direct_committed_idr);
  return {
    ...input,
    gross_margin_est_idr: input.contract_value_idr - directCosts,
    basis_label: GROSS_MARGIN_BASIS_LABEL,
  };
}

/** Budget plan approval: Director/CTO on standard projects, owner only when `requiresOwnerApproval`. */
export function authorizeBudgetApproval(actor: Actor, requiresOwnerApproval: boolean): DomainResult<Actor> {
  return authorizeLeaderApproval(actor, requiresOwnerApproval, "approve a budget plan");
}
