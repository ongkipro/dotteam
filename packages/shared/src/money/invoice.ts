import { isNonEmptyReason, ok, transitionRejected, validationFailed, type DomainResult } from "../result/index";
import type { Actor } from "../roles/index";
import { calendarDaysBetween, isCalendarDate, toWibCalendarDate, type CalendarDate, type Instant } from "../time/index";
import { isAmountIdr } from "./currency";
import { requireFinanceOperator } from "./ledger";

// Invoice lifecycle and partial payment (*termin*) allocation (DEC-021,
// DEC-025): `Draft → Issued → Void`, zero cash effect on issue, strict
// anti-over-allocation, WIB `Overdue`, and linked `Void` reversal.

export type InvoiceStatus = "draft" | "issued" | "void";
export type InvoicePaymentStatus = "unpaid" | "partial" | "paid";

export interface Invoice {
  readonly id: string;
  /** Invoice numbering is preserved, including after `Void`. */
  readonly number: string;
  readonly status: InvoiceStatus;
  readonly invoice_total_idr: number;
  readonly allocated_idr: number;
  readonly due_date: CalendarDate;
}

export function invoiceRemainingIdr(invoice: Invoice): number {
  return invoice.invoice_total_idr - invoice.allocated_idr;
}

export function invoicePaymentStatus(invoice: Invoice): InvoicePaymentStatus {
  if (invoice.allocated_idr === 0) return "unpaid";
  return invoiceRemainingIdr(invoice) === 0 ? "paid" : "partial";
}

/** Issuing creates zero cash movement: no ledger entry results from this call. */
export function issueInvoice(actor: Actor, invoice: Invoice): DomainResult<{ readonly invoice: Invoice; readonly cash_effect_idr: 0 }> {
  const operator = requireFinanceOperator(actor, "issue an invoice");
  if (!operator.ok) return operator;
  if (invoice.status !== "draft") {
    return transitionRejected(`A ${invoice.status} invoice cannot be issued.`);
  }
  if (!isAmountIdr(invoice.invoice_total_idr) || invoice.invoice_total_idr === 0) {
    return validationFailed("invoice_total_idr must be a positive whole-rupiah integer.");
  }
  if (invoice.allocated_idr !== 0) {
    return validationFailed("A draft invoice cannot carry allocated payments before it is issued.");
  }
  if (!isCalendarDate(invoice.due_date)) {
    return validationFailed("due_date must be a WIB calendar date (YYYY-MM-DD).");
  }
  return ok({ invoice: { ...invoice, status: "issued" }, cash_effect_idr: 0 });
}

export interface PaymentForAllocation {
  readonly id: string;
  /** The Recorded receipt amount. */
  readonly amount_idr: number;
  readonly allocated_idr: number;
}

export interface PaymentAllocation {
  readonly payment_id: string;
  readonly invoice_id: string;
  readonly allocated_idr: number;
}

/**
 * Allocates part of a Recorded payment to an issued invoice, enforcing
 * `allocated_idr <= min(payment_unallocated_idr, invoice_remaining_idr)`.
 */
export function allocatePayment(
  actor: Actor,
  payment: PaymentForAllocation,
  invoice: Invoice,
  allocated_idr: number,
): DomainResult<{ readonly allocation: PaymentAllocation; readonly payment: PaymentForAllocation; readonly invoice: Invoice }> {
  const operator = requireFinanceOperator(actor, "allocate a payment");
  if (!operator.ok) return operator;
  if (invoice.status !== "issued") {
    return transitionRejected(`Payments can only be allocated to an issued invoice, not a ${invoice.status} one.`);
  }
  if (!isAmountIdr(allocated_idr) || allocated_idr === 0) {
    return validationFailed("allocated_idr must be a positive whole-rupiah integer.");
  }
  if (
    !isAmountIdr(payment.amount_idr) ||
    !isAmountIdr(payment.allocated_idr) ||
    payment.allocated_idr > payment.amount_idr
  ) {
    return validationFailed("Payment amount_idr and allocated_idr must be whole rupiah with allocated_idr <= amount_idr.");
  }
  if (
    !isAmountIdr(invoice.invoice_total_idr) ||
    !isAmountIdr(invoice.allocated_idr) ||
    invoice.allocated_idr > invoice.invoice_total_idr
  ) {
    return validationFailed("Invoice total and allocated_idr must be whole rupiah with allocated_idr <= invoice_total_idr.");
  }
  const paymentUnallocated = payment.amount_idr - payment.allocated_idr;
  const invoiceRemaining = invoiceRemainingIdr(invoice);
  const limit = Math.min(paymentUnallocated, invoiceRemaining);
  // Fail closed: any non-comparable value is rejected, not allowed through.
  if (!(allocated_idr <= limit)) {
    return validationFailed(
      `Over-allocation: at most ${limit} can be allocated (payment unallocated ${paymentUnallocated}, invoice remaining ${invoiceRemaining}).`,
    );
  }
  return ok({
    allocation: { payment_id: payment.id, invoice_id: invoice.id, allocated_idr },
    payment: { ...payment, allocated_idr: payment.allocated_idr + allocated_idr },
    invoice: { ...invoice, allocated_idr: invoice.allocated_idr + allocated_idr },
  });
}

/** Overdue: issued, `remaining_idr > 0`, and the WIB date of `now` is after `due_date`. */
export function isInvoiceOverdue(invoice: Invoice, now: Instant): boolean {
  if (invoice.status !== "issued" || invoiceRemainingIdr(invoice) <= 0) return false;
  return calendarDaysBetween(invoice.due_date, toWibCalendarDate(now)) >= 1;
}

export interface InvoiceVoidRecord {
  readonly id: string;
  readonly kind: "invoice_void";
  readonly reverses_invoice_id: string;
  readonly invoice_number: string;
  readonly reversed_total_idr: number;
  readonly reason: string;
  readonly voided_by: string;
}

/**
 * Cancels an issued invoice through a linked `Void` reversing record with a
 * mandatory audit reason; the invoice row and number are kept. An invoice with
 * allocated payments must be unallocated or refunded first.
 */
export function voidInvoice(
  actor: Actor,
  invoice: Invoice,
  request: { readonly void_record_id: string; readonly reason: string },
): DomainResult<{ readonly invoice: Invoice; readonly reversal: InvoiceVoidRecord }> {
  const operator = requireFinanceOperator(actor, "void an invoice");
  if (!operator.ok) return operator;
  if (invoice.status !== "issued") {
    return transitionRejected(`Only an issued invoice can be voided, not a ${invoice.status} one.`);
  }
  if (!isNonEmptyReason(request.reason)) {
    return validationFailed("Voiding an invoice requires a non-empty audit reason.");
  }
  if (invoice.allocated_idr > 0) {
    return transitionRejected("An invoice with allocated payments cannot be voided until the allocation is reversed.");
  }
  return ok({
    invoice: { ...invoice, status: "void" },
    reversal: {
      id: request.void_record_id,
      kind: "invoice_void",
      reverses_invoice_id: invoice.id,
      invoice_number: invoice.number,
      reversed_total_idr: invoice.invoice_total_idr,
      reason: request.reason.trim(),
      voided_by: actor.id,
    },
  });
}
