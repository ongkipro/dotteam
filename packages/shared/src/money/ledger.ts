import {
  forbidden,
  isNonEmptyReason,
  ok,
  transitionRejected,
  validationFailed,
  type DomainResult,
} from "../result/index";
import { hasCapability, isLeader, ROLE_LABELS, type Actor } from "../roles/index";
import { isCalendarDate, type CalendarDate } from "../time/index";
import { isAmountIdr, isCurrencyCode, isMinorUnitAmount, type ForeignCurrencyCode } from "./currency";

// Direct-post `Recorded` cash ledger (DEC-016, DEC-021, DEC-025): expense,
// receipt and refund entries post with mandatory `amount_idr` and no pre-post
// approval. Changes are append-only corrections approved by the owner only.

export type LedgerEntryKind = "expense" | "receipt" | "refund";
export type CashDirection = "inflow" | "outflow";

/** Overhead and shared SaaS stay at company/division scope unless explicitly allocated to a project. */
export type LedgerScope =
  | { readonly kind: "project"; readonly project_id: string }
  | { readonly kind: "division"; readonly division_id: string }
  | { readonly kind: "company" };

export interface LedgerEntry {
  readonly id: string;
  readonly kind: LedgerEntryKind;
  readonly direction: CashDirection;
  readonly status: "recorded";
  readonly amount_idr: number;
  readonly original_currency: ForeignCurrencyCode | null;
  readonly original_amount: number | null;
  readonly transaction_date: CalendarDate;
  readonly scope: LedgerScope;
  readonly refund_of_entry_id: string | null;
  readonly recorded_by: string;
}

export interface LedgerEntryInput {
  readonly id: string;
  readonly kind: LedgerEntryKind;
  readonly direction: CashDirection;
  readonly amount_idr: number;
  readonly original_currency?: string | null;
  readonly original_amount?: number | null;
  readonly transaction_date: CalendarDate;
  readonly scope: LedgerScope;
  readonly refund_of_entry_id?: string | null;
}

/** Recording ledger entries and invoice/budget drafts requires the `Finance` operator grant. */
export function requireFinanceOperator(actor: Actor, action: string): DomainResult<Actor> {
  if (!hasCapability(actor, "finance_operator")) {
    return forbidden(`${ROLE_LABELS[actor.role]} without the Finance operator grant cannot ${action}.`);
  }
  return ok(actor);
}

/**
 * Finance reads (ledger, invoices, budgets, margins): `Director`/`CTO` within
 * scope, `owner`, or a Finance operator. Execution `Staff` is denied.
 */
export function authorizeFinanceRead(actor: Actor): DomainResult<Actor> {
  if (isLeader(actor) || hasCapability(actor, "finance_operator")) return ok(actor);
  return forbidden(`${ROLE_LABELS[actor.role]} cannot read finance records.`);
}

export function recordLedgerEntry(actor: Actor, input: LedgerEntryInput): DomainResult<LedgerEntry> {
  const operator = requireFinanceOperator(actor, "record a ledger entry");
  if (!operator.ok) return operator;
  if (!isAmountIdr(input.amount_idr) || input.amount_idr === 0) {
    return validationFailed("amount_idr is mandatory and must be a positive whole-rupiah integer.");
  }
  if (!isCalendarDate(input.transaction_date)) {
    return validationFailed("transaction_date must be a WIB calendar date (YYYY-MM-DD).");
  }
  const currency = input.original_currency ?? null;
  const originalAmount = input.original_amount ?? null;
  if ((currency === null) !== (originalAmount === null)) {
    return validationFailed("original_currency and original_amount are recorded together.");
  }
  if (currency !== null) {
    if (!isCurrencyCode(currency) || currency === "IDR") {
      return validationFailed("original_currency must be a supported foreign currency; pure IDR entries use amount_idr only.");
    }
    if (originalAmount === null || !isMinorUnitAmount(originalAmount) || originalAmount === 0) {
      return validationFailed("original_amount must be a positive integer in minor units.");
    }
  }
  const refundOf = input.refund_of_entry_id ?? null;
  if ((input.kind === "refund") !== (refundOf !== null)) {
    return validationFailed("A refund links to the original entry; other kinds do not.");
  }
  return ok({
    id: input.id,
    kind: input.kind,
    direction: input.direction,
    status: "recorded",
    amount_idr: input.amount_idr,
    original_currency: currency as ForeignCurrencyCode | null,
    original_amount: originalAmount,
    transaction_date: input.transaction_date,
    scope: input.scope,
    refund_of_entry_id: refundOf,
    recorded_by: actor.id,
  });
}

export type LedgerCorrectionStatus = "pending" | "approved" | "rejected";

export interface LedgerCorrection {
  readonly id: string;
  readonly entry_id: string;
  readonly corrected_amount_idr: number;
  readonly reason: string;
  readonly requested_by: string;
  readonly status: LedgerCorrectionStatus;
  readonly decided_by: string | null;
}

/**
 * Requests an append-only correction. A Finance operator's request stays
 * `pending` until the owner approves; an owner-initiated correction applies
 * immediately with its mandatory audit reason. The original entry is never changed.
 */
export function requestLedgerCorrection(
  actor: Actor,
  entry: LedgerEntry,
  request: { readonly id: string; readonly corrected_amount_idr: number; readonly reason: string },
): DomainResult<LedgerCorrection> {
  if (actor.role !== "owner" && !hasCapability(actor, "finance_operator")) {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot request a ledger correction.`);
  }
  if (!isNonEmptyReason(request.reason)) {
    return validationFailed("A ledger correction requires a non-empty audit reason.");
  }
  if (!isAmountIdr(request.corrected_amount_idr)) {
    return validationFailed("corrected_amount_idr must be a whole-rupiah integer.");
  }
  const ownerApplied = actor.role === "owner";
  return ok({
    id: request.id,
    entry_id: entry.id,
    corrected_amount_idr: request.corrected_amount_idr,
    reason: request.reason.trim(),
    requested_by: actor.id,
    status: ownerApplied ? "approved" : "pending",
    decided_by: ownerApplied ? actor.id : null,
  });
}

function decideCorrection(
  actor: Actor,
  correction: LedgerCorrection,
  status: "approved" | "rejected",
): DomainResult<LedgerCorrection> {
  if (actor.role !== "owner") {
    return forbidden(`${ROLE_LABELS[actor.role]} cannot decide a Recorded ledger correction; owner only.`);
  }
  if (correction.status !== "pending") {
    return transitionRejected(`A ${correction.status} correction cannot be decided again.`);
  }
  return ok({ ...correction, status, decided_by: actor.id });
}

export function approveLedgerCorrection(actor: Actor, correction: LedgerCorrection): DomainResult<LedgerCorrection> {
  return decideCorrection(actor, correction, "approved");
}

export function rejectLedgerCorrection(actor: Actor, correction: LedgerCorrection): DomainResult<LedgerCorrection> {
  return decideCorrection(actor, correction, "rejected");
}

/** The latest approved correction wins; pending/rejected ones leave the posted amount unchanged. */
export function effectiveAmountIdr(entry: LedgerEntry, corrections: readonly LedgerCorrection[]): number {
  let amount = entry.amount_idr;
  for (const correction of corrections) {
    if (correction.entry_id === entry.id && correction.status === "approved") {
      amount = correction.corrected_amount_idr;
    }
  }
  return amount;
}

export const NET_CASH_MOVEMENT_LABEL = "Net Cash Movement";

export interface NetCashMovement {
  readonly inflow_idr: number;
  readonly outflow_idr: number;
  /** Actual IDR inflows minus actual IDR outflows; never profit or revenue. */
  readonly net_cash_idr: number;
  readonly basis_label: typeof NET_CASH_MOVEMENT_LABEL;
}

export function computeNetCashMovement(
  entries: readonly LedgerEntry[],
  corrections: readonly LedgerCorrection[] = [],
): NetCashMovement {
  let inflow = 0;
  let outflow = 0;
  for (const entry of entries) {
    const amount = effectiveAmountIdr(entry, corrections);
    if (entry.direction === "inflow") inflow += amount;
    else outflow += amount;
  }
  if (!Number.isSafeInteger(inflow) || !Number.isSafeInteger(outflow)) {
    throw new RangeError("Ledger totals exceed the safe integer range.");
  }
  return { inflow_idr: inflow, outflow_idr: outflow, net_cash_idr: inflow - outflow, basis_label: NET_CASH_MOVEMENT_LABEL };
}

/** Direct project paid costs: outflows explicitly scoped to the project (overhead excluded). */
export function sumDirectProjectPaidIdr(
  entries: readonly LedgerEntry[],
  project_id: string,
  corrections: readonly LedgerCorrection[] = [],
): number {
  const total = entries
    .filter((e) => e.direction === "outflow" && e.scope.kind === "project" && e.scope.project_id === project_id)
    .reduce((sum, e) => sum + effectiveAmountIdr(e, corrections), 0);
  if (!Number.isSafeInteger(total)) {
    throw new RangeError("Direct project paid total exceeds the safe integer range.");
  }
  return total;
}
