import {
  CURRENCY_EXPONENTS,
  GROSS_MARGIN_BASIS_LABEL,
  NET_CASH_MOVEMENT_LABEL,
  allocatePayment,
  approveLedgerCorrection,
  authorizeBudgetApproval,
  authorizeFinanceRead,
  backfillWiseReference,
  computeBudgetUtilization,
  computeGrossMarginEstimate,
  computeNetCashMovement,
  computeWiseAmountIdr,
  effectiveAmountIdr,
  formatRupiah,
  hasSettledVarianceWarning,
  invoicePaymentStatus,
  invoiceRemainingIdr,
  isInvoiceOverdue,
  issueInvoice,
  parseRupiah,
  recordLedgerEntry,
  rejectLedgerCorrection,
  requestLedgerCorrection,
  resolveForeignAmount,
  sumDirectProjectPaidIdr,
  voidInvoice,
  type Invoice,
  type LedgerEntry,
  type WiseReference,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";
import { fixtureActors, fixtureFinance, fixtureLedgerInputs, fixtureProjects } from "../../helpers/domain-fixture";

const { owner, director, cto, teamAMember, financeOperator } = fixtureActors;

function recordFixtureLedger(): LedgerEntry[] {
  return fixtureLedgerInputs.map((input) => {
    const result = recordLedgerEntry(financeOperator, input);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  });
}

describe("domain.money currency contract (DEC-032)", () => {
  it("stores IDR as whole rupiah (exponent 0) and USD in cents (exponent 2)", () => {
    expect(CURRENCY_EXPONENTS).toEqual({ IDR: 0, USD: 2 });
    expect(parseRupiah("5.000.000")).toEqual({ ok: true, value: 5_000_000 });
  });
});

describe("parseRupiah (DEC-029)", () => {
  it("accepts plain digits and dot-grouped thousands", () => {
    for (const [input, value] of [
      ["0", 0],
      ["5000000", 5_000_000],
      ["5.000.000", 5_000_000],
      ["100.000", 100_000],
      ["20.000.000", 20_000_000],
      ["999", 999],
      ["1.000", 1000],
      ["007", 7],
      ["9007199254740991", Number.MAX_SAFE_INTEGER],
      ["9.007.199.254.740.991", Number.MAX_SAFE_INTEGER],
    ] as const) {
      expect(parseRupiah(input)).toEqual({ ok: true, value });
    }
  });

  it("parses '100.000' as one hundred thousand, never 100", () => {
    expect(parseRupiah("100.000")).toEqual({ ok: true, value: 100_000 });
  });

  it("rejects decimals, exponents, hex, signs, whitespace, bad grouping, empty and unsafe values", () => {
    for (const input of [
      "1.5",
      "1e5",
      "0x10",
      "",
      "-5",
      "+5",
      " 5",
      "5 ",
      "5 000",
      "1,000",
      "1.00",
      "1.0000",
      "1000.000",
      ".000",
      "1.",
      "Rp 5.000",
      "Infinity",
      "NaN",
      "9007199254740992",
      "99999999999999999999",
      "１２３",
    ]) {
      expect(parseRupiah(input)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
  });

  it("rejects non-string input instead of coercing it", () => {
    for (const input of [5000, 1e5, null, undefined, {}, ["5"]]) {
      expect(parseRupiah(input)).toMatchObject({ ok: false });
    }
  });

  it("formats without rounding and round-trips", () => {
    expect(formatRupiah(5_000_000)).toBe("Rp 5.000.000");
    expect(formatRupiah(999)).toBe("Rp 999");
    expect(formatRupiah(-3_000_000)).toBe("-Rp 3.000.000");
    expect(formatRupiah(1_234_567)).toBe("Rp 1.234.567");
    expect(() => formatRupiah(1.5)).toThrow(RangeError);
    const roundTrip = parseRupiah(formatRupiah(20_000_000).replace("Rp ", ""));
    expect(roundTrip).toEqual({ ok: true, value: 20_000_000 });
  });
});

describe("Recorded ledger and spec 12 finance fixture", () => {
  it("receipts IDR 8,000,000 minus payments IDR 3,000,000 = net cash IDR 5,000,000, never labeled profit", () => {
    const entries = recordFixtureLedger();
    expect(entries.every((e) => e.status === "recorded")).toBe(true);
    const net = computeNetCashMovement(entries);
    expect(net).toEqual({
      inflow_idr: fixtureFinance.receipts_idr,
      outflow_idr: fixtureFinance.payments_idr,
      net_cash_idr: fixtureFinance.net_cash_idr,
      basis_label: NET_CASH_MOVEMENT_LABEL,
    });
    expect(net.net_cash_idr).toBe(5_000_000);
    expect(net.basis_label).not.toMatch(/profit|revenue/i);
  });

  it("requires the Finance operator grant to record; Staff and leaders without it get 403", () => {
    const input = fixtureLedgerInputs[0]!;
    for (const actor of [teamAMember, director, cto, owner]) {
      expect(recordLedgerEntry(actor, input)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    expect(recordLedgerEntry(financeOperator, input)).toMatchObject({ ok: true, value: { status: "recorded" } });
  });

  it("Staff cannot read finance; leaders and Finance operators can", () => {
    expect(authorizeFinanceRead(teamAMember)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    for (const actor of [director, cto, owner, financeOperator]) {
      expect(authorizeFinanceRead(actor)).toMatchObject({ ok: true });
    }
  });

  it("requires a positive whole-rupiah amount_idr and paired original currency/amount", () => {
    const base = fixtureLedgerInputs[1]!;
    for (const amount_idr of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(recordLedgerEntry(financeOperator, { ...base, amount_idr })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    expect(recordLedgerEntry(financeOperator, { ...base, original_currency: "USD" })).toMatchObject({ ok: false });
    expect(recordLedgerEntry(financeOperator, { ...base, original_currency: "IDR", original_amount: 3_000_000 })).toMatchObject({ ok: false });
    expect(recordLedgerEntry(financeOperator, { ...base, original_currency: "EUR", original_amount: 100 })).toMatchObject({ ok: false });
    expect(recordLedgerEntry(financeOperator, { ...base, original_currency: "USD", original_amount: 18_500 })).toMatchObject({
      ok: true,
      value: { original_currency: "USD", original_amount: 18_500, amount_idr: 3_000_000 },
    });
  });

  it("a refund links to its original entry", () => {
    const refund = { id: "led_refund", kind: "refund" as const, direction: "outflow" as const, amount_idr: 500_000, transaction_date: "2026-12-10", scope: { kind: "company" as const } };
    expect(recordLedgerEntry(financeOperator, refund)).toMatchObject({ ok: false });
    expect(recordLedgerEntry(financeOperator, { ...refund, refund_of_entry_id: "led_receipt_termin_1" })).toMatchObject({ ok: true });
  });
});

describe("owner-only append-only corrections (DEC-016, DEC-021, DEC-025)", () => {
  it("a pending or rejected correction leaves the Recorded entry unchanged", () => {
    const [receipt] = recordFixtureLedger() as [LedgerEntry, LedgerEntry];
    const pending = requestLedgerCorrection(financeOperator, receipt, { id: "cor_1", corrected_amount_idr: 7_500_000, reason: "Bank fee" });
    if (!pending.ok) throw new Error(pending.error.message);
    expect(pending.value.status).toBe("pending");
    expect(effectiveAmountIdr(receipt, [pending.value])).toBe(8_000_000);

    const rejected = rejectLedgerCorrection(owner, pending.value);
    expect(rejected.ok && effectiveAmountIdr(receipt, [rejected.value])).toBe(8_000_000);
  });

  it("only the owner approves; Director/CTO/Staff/Finance operator get 403", () => {
    const [receipt] = recordFixtureLedger() as [LedgerEntry, LedgerEntry];
    const pending = requestLedgerCorrection(financeOperator, receipt, { id: "cor_1", corrected_amount_idr: 7_500_000, reason: "Bank fee" });
    if (!pending.ok) throw new Error(pending.error.message);
    for (const actor of [director, cto, teamAMember, financeOperator]) {
      expect(approveLedgerCorrection(actor, pending.value)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
    const approved = approveLedgerCorrection(owner, pending.value);
    if (!approved.ok) throw new Error(approved.error.message);
    expect(effectiveAmountIdr(receipt, [approved.value])).toBe(7_500_000);
    expect(receipt.amount_idr).toBe(8_000_000);
    expect(approveLedgerCorrection(owner, approved.value)).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
  });

  it("owner self-correction applies immediately but needs a non-empty audit reason", () => {
    const [receipt] = recordFixtureLedger() as [LedgerEntry, LedgerEntry];
    const ownerEntry: LedgerEntry = { ...receipt, recorded_by: owner.id };
    expect(requestLedgerCorrection(owner, ownerEntry, { id: "cor_2", corrected_amount_idr: 8_100_000, reason: "" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const applied = requestLedgerCorrection(owner, ownerEntry, { id: "cor_2", corrected_amount_idr: 8_100_000, reason: "Typo" });
    expect(applied).toMatchObject({ ok: true, value: { status: "approved", decided_by: owner.id } });
  });

  it("Director/CTO and Staff cannot request corrections", () => {
    const [receipt] = recordFixtureLedger() as [LedgerEntry, LedgerEntry];
    for (const actor of [director, cto, teamAMember]) {
      expect(requestLedgerCorrection(actor, receipt, { id: "c", corrected_amount_idr: 1, reason: "x" })).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }
  });

  it("net cash uses approved corrections only", () => {
    const entries = recordFixtureLedger();
    const pending = requestLedgerCorrection(financeOperator, entries[0]!, { id: "c", corrected_amount_idr: 1, reason: "x" });
    expect(pending.ok && computeNetCashMovement(entries, [pending.value]).net_cash_idr).toBe(5_000_000);
  });
});

describe("Invoice Draft → Issued → Void and termin allocation (DEC-025)", () => {
  const draft: Invoice = { id: "inv_1", number: "INV-0001", status: "draft", invoice_total_idr: 20_000_000, allocated_idr: 0, due_date: "2026-12-18" };

  function issued(): Invoice {
    const result = issueInvoice(financeOperator, draft);
    if (!result.ok) throw new Error(result.error.message);
    return result.value.invoice;
  }

  it("issuing creates zero cash effect", () => {
    const entries = recordFixtureLedger();
    const before = computeNetCashMovement(entries).net_cash_idr;
    const result = issueInvoice(financeOperator, draft);
    expect(result).toMatchObject({ ok: true, value: { cash_effect_idr: 0, invoice: { status: "issued" } } });
    expect(computeNetCashMovement(entries).net_cash_idr).toBe(before);
    expect(issueInvoice(teamAMember, draft)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(issueInvoice(financeOperator, issued())).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
  });

  it("partial payments advance Unpaid → Partial → Paid", () => {
    let invoice = issued();
    expect(invoicePaymentStatus(invoice)).toBe("unpaid");
    const payment = { id: "led_receipt_termin_1", amount_idr: 8_000_000, allocated_idr: 0 };
    const first = allocatePayment(financeOperator, payment, invoice, 8_000_000);
    if (!first.ok) throw new Error(first.error.message);
    invoice = first.value.invoice;
    expect(invoicePaymentStatus(invoice)).toBe("partial");
    expect(invoiceRemainingIdr(invoice)).toBe(12_000_000);
    const second = allocatePayment(financeOperator, { id: "led_receipt_termin_2", amount_idr: 12_000_000, allocated_idr: 0 }, invoice, 12_000_000);
    expect(second.ok && invoicePaymentStatus(second.value.invoice)).toBe("paid");
    expect(second.ok && invoiceRemainingIdr(second.value.invoice)).toBe(0);
  });

  it("anti-over-allocation: allocated_idr <= min(payment_unallocated_idr, invoice_remaining_idr)", () => {
    const invoice = { ...issued(), allocated_idr: 15_000_000 };
    const payment = { id: "pay", amount_idr: 8_000_000, allocated_idr: 2_000_000 };
    // Invoice remaining 5,000,000 is the limit (payment unallocated is 6,000,000).
    expect(allocatePayment(financeOperator, payment, invoice, 5_000_001)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(allocatePayment(financeOperator, payment, invoice, 5_000_000)).toMatchObject({ ok: true });
    // Payment unallocated is the limit.
    const roomy = { ...invoice, allocated_idr: 0 };
    expect(allocatePayment(financeOperator, payment, roomy, 6_000_001)).toMatchObject({ ok: false });
    expect(allocatePayment(financeOperator, payment, roomy, 6_000_000)).toMatchObject({
      ok: true,
      value: { payment: { allocated_idr: 8_000_000 } },
    });
    for (const amount of [0, -1, 1.5]) {
      expect(allocatePayment(financeOperator, payment, roomy, amount)).toMatchObject({ ok: false });
    }
    expect(allocatePayment(financeOperator, payment, draft, 1)).toMatchObject({ ok: false, error: { code: "TRANSITION_REJECTED" } });
  });

  it("issuing requires a valid WIB due_date and no prior allocation (review R3 finding 6)", () => {
    for (const due_date of ["2026-02-30", "2026-12-18T00:00:00Z", ""]) {
      expect(issueInvoice(financeOperator, { ...draft, due_date })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    for (const allocated_idr of [1, -1, Number.NaN]) {
      expect(issueInvoice(financeOperator, { ...draft, allocated_idr })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
  });

  it("allocation fails closed on malformed payment or invoice balances (review R3 finding 6)", () => {
    const invoice = issued();
    const payment = { id: "pay", amount_idr: 8_000_000, allocated_idr: 0 };
    for (const bad of [
      { ...payment, amount_idr: Number.NaN },
      { ...payment, amount_idr: 1.5 },
      { ...payment, amount_idr: -8_000_000 },
      { ...payment, allocated_idr: Number.NaN },
      { ...payment, allocated_idr: 9_000_000 },
    ]) {
      expect(allocatePayment(financeOperator, bad, invoice, 1)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    for (const bad of [
      { ...invoice, invoice_total_idr: Number.NaN },
      { ...invoice, invoice_total_idr: Number.POSITIVE_INFINITY },
      { ...invoice, allocated_idr: Number.NaN },
      { ...invoice, allocated_idr: -1 },
      { ...invoice, allocated_idr: 20_000_001 },
    ]) {
      expect(allocatePayment(financeOperator, payment, bad, 1)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    expect(allocatePayment(financeOperator, payment, invoice, 1)).toMatchObject({ ok: true });
  });

  it("derives WIB Overdue past due_date only while remaining_idr > 0", () => {
    const invoice = issued();
    // due 2026-12-18; 2026-12-18 23:59:59 WIB is not overdue, 2026-12-19 00:00 WIB is.
    expect(isInvoiceOverdue(invoice, "2026-12-18T16:59:59Z")).toBe(false);
    expect(isInvoiceOverdue(invoice, "2026-12-18T17:00:00Z")).toBe(true);
    expect(isInvoiceOverdue({ ...invoice, allocated_idr: 20_000_000 }, "2026-12-25T00:00:00Z")).toBe(false);
    expect(isInvoiceOverdue(draft, "2026-12-25T00:00:00Z")).toBe(false);
  });

  it("void uses a linked reversing record with a mandatory reason and keeps the number", () => {
    const invoice = issued();
    expect(voidInvoice(financeOperator, invoice, { void_record_id: "void_1", reason: " " })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const voided = voidInvoice(financeOperator, invoice, { void_record_id: "void_1", reason: "Issued to wrong client" });
    expect(voided).toMatchObject({
      ok: true,
      value: {
        invoice: { id: "inv_1", number: "INV-0001", status: "void" },
        reversal: { kind: "invoice_void", reverses_invoice_id: "inv_1", invoice_number: "INV-0001", reason: "Issued to wrong client" },
      },
    });
    expect(voidInvoice(financeOperator, draft, { void_record_id: "v", reason: "x" })).toMatchObject({ ok: false });
    expect(voidInvoice(financeOperator, { ...invoice, allocated_idr: 1 }, { void_record_id: "v", reason: "x" })).toMatchObject({ ok: false });
  });
});

describe("three separate financial bases (DEC-025)", () => {
  it("budget utilization flags Overage when actual paid + committed unpaid > total budget", () => {
    expect(computeBudgetUtilization({ total_budget_idr: 10_000_000, actual_paid_idr: 3_000_000, committed_unpaid_idr: 4_000_000 })).toMatchObject({
      utilized_idr: 7_000_000,
      remaining_idr: 3_000_000,
      overage: false,
      overage_idr: 0,
    });
    expect(computeBudgetUtilization({ total_budget_idr: 10_000_000, actual_paid_idr: 3_000_000, committed_unpaid_idr: 7_000_000 }).overage).toBe(false);
    expect(computeBudgetUtilization({ total_budget_idr: 10_000_000, actual_paid_idr: 3_000_000, committed_unpaid_idr: 7_000_001 })).toMatchObject({
      overage: true,
      overage_idr: 1,
      remaining_idr: 0,
    });
  });

  it("committed unpaid amounts never change net cash", () => {
    const entries = recordFixtureLedger();
    computeBudgetUtilization({ total_budget_idr: 1, actual_paid_idr: 3_000_000, committed_unpaid_idr: 9_000_000 });
    expect(computeNetCashMovement(entries).net_cash_idr).toBe(5_000_000);
  });

  it("gross margin = contract - (direct paid + direct committed), with overhead excluded", () => {
    const entries = recordFixtureLedger();
    const overhead = recordLedgerEntry(financeOperator, {
      id: "led_saas",
      kind: "expense",
      direction: "outflow",
      amount_idr: 750_000,
      transaction_date: "2026-12-06",
      scope: { kind: "company" },
    });
    if (!overhead.ok) throw new Error(overhead.error.message);
    const directPaid = sumDirectProjectPaidIdr([...entries, overhead.value], fixtureProjects.sharedAB.id);
    expect(directPaid).toBe(fixtureFinance.payments_idr);
    const margin = computeGrossMarginEstimate({
      contract_value_idr: fixtureFinance.contract_value_idr,
      direct_paid_idr: directPaid,
      direct_committed_idr: 2_000_000,
    });
    expect(margin).toEqual({
      contract_value_idr: 20_000_000,
      direct_paid_idr: 3_000_000,
      direct_committed_idr: 2_000_000,
      gross_margin_est_idr: 15_000_000,
      basis_label: GROSS_MARGIN_BASIS_LABEL,
    });
    expect(GROSS_MARGIN_BASIS_LABEL).toBe("Contract vs Direct Paid + Committed Costs");
  });

  it("summed totals beyond the safe integer range throw instead of losing precision (review R3 finding 6)", () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(() => computeBudgetUtilization({ total_budget_idr: 1, actual_paid_idr: max, committed_unpaid_idr: 1 })).toThrow(RangeError);
    expect(() => computeGrossMarginEstimate({ contract_value_idr: 1, direct_paid_idr: max, direct_committed_idr: 1 })).toThrow(RangeError);
    const big = { kind: "expense", direction: "outflow", amount_idr: max, transaction_date: "2026-12-06", scope: { kind: "project", project_id: fixtureProjects.sharedAB.id } } as const;
    const first = recordLedgerEntry(financeOperator, { ...big, id: "led_big_1" });
    const second = recordLedgerEntry(financeOperator, { ...big, id: "led_big_2" });
    if (!first.ok || !second.ok) throw new Error("synthetic large entries should record");
    expect(() => sumDirectProjectPaidIdr([first.value, second.value], fixtureProjects.sharedAB.id)).toThrow(RangeError);
    expect(sumDirectProjectPaidIdr([first.value], fixtureProjects.sharedAB.id)).toBe(max);
  });

  it("strategic budget approval is owner-only; Staff never approves", () => {
    expect(authorizeBudgetApproval(director, false)).toMatchObject({ ok: true });
    expect(authorizeBudgetApproval(cto, true)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(authorizeBudgetApproval(owner, true)).toMatchObject({ ok: true });
    expect(authorizeBudgetApproval(teamAMember, false)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  });
});

describe("Wise transaction-date FX and settled IDR override (DEC-014, DEC-021)", () => {
  const reference: WiseReference = {
    rate: "16250.5",
    rate_date: "2026-12-03",
    fetched_at: "2026-12-03T02:00:00Z",
    source: "wise",
    pair: "USD/IDR",
  };

  it("converts USD cents at the transaction-date rate, rounding half up to whole rupiah", () => {
    // USD 185.00 × 16,250.5 = 3,006,342.5 → 3,006,343.
    expect(computeWiseAmountIdr("USD", 18_500, "2026-12-03", reference)).toEqual({ ok: true, value: 3_006_343 });
    expect(computeWiseAmountIdr("USD", 1, "2026-12-03", reference)).toEqual({ ok: true, value: 163 });
  });

  it("rejects a rate not locked to the transaction date or a mismatched pair", () => {
    expect(computeWiseAmountIdr("USD", 18_500, "2026-12-04", reference)).toMatchObject({ ok: false });
    expect(computeWiseAmountIdr("USD", 18_500, "2026-12-03", { ...reference, rate: "1e4" })).toMatchObject({ ok: false });
    expect(computeWiseAmountIdr("USD", 18_500, "2026-12-03", { ...reference, rate: "0" })).toMatchObject({ ok: false });
  });

  it("validates computeWiseAmountIdr inputs and never returns zero or negative IDR (review R3 finding 2)", () => {
    for (const amount of [1.5, -100, 0, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      let result: ReturnType<typeof computeWiseAmountIdr> | undefined;
      expect(() => {
        result = computeWiseAmountIdr("USD", amount, "2026-12-03", reference);
      }).not.toThrow();
      expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    expect(computeWiseAmountIdr("USD", 18_500, "2026-02-30", { ...reference, rate_date: "2026-02-30" })).toMatchObject({ ok: false });
    for (const fetched_at of ["2026-12-03 02:00:00", "2026-02-30T02:00:00Z", ""]) {
      expect(computeWiseAmountIdr("USD", 18_500, "2026-12-03", { ...reference, fetched_at })).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    }
    // USD 0.01 at 0.00000001 IDR/USD rounds to 0 IDR: rejected, never recorded as amount_idr 0.
    const tiny = { ...reference, rate: "0.00000001" };
    expect(computeWiseAmountIdr("USD", 1, "2026-12-03", tiny)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      resolveForeignAmount({ original_currency: "USD", original_amount: 1, transaction_date: "2026-12-03", wise_reference: tiny, settled_amount_idr: null }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("variance warning compares exactly in BigInt above MAX_SAFE_INTEGER / 100 (review R3 finding 2)", () => {
    // |8,106,479,329,266,881 - 9,007,199,254,740,979| × 100 exceeds 10 % × wise by 10;
    // float multiplication rounds both sides to the same double and misses it.
    expect(hasSettledVarianceWarning(9_007_199_254_740_979, 8_106_479_329_266_881)).toBe(true);
    expect(hasSettledVarianceWarning(1_000, 1_100)).toBe(false);
    expect(hasSettledVarianceWarning(1_000, 1_101)).toBe(true);
    expect(hasSettledVarianceWarning(1_000, 899)).toBe(true);
    expect(() => hasSettledVarianceWarning(1.5, 1_000)).toThrow(RangeError);
  });

  it("uses the bank-settled IDR when given and warns above a 10% variance", () => {
    const base = { original_currency: "USD" as const, original_amount: 18_500, transaction_date: "2026-12-03", wise_reference: reference };
    expect(resolveForeignAmount({ ...base, settled_amount_idr: null })).toMatchObject({
      ok: true,
      value: { amount_idr: 3_006_343, amount_idr_basis: "wise_reference", pending_fx_sync: false },
    });
    expect(resolveForeignAmount({ ...base, settled_amount_idr: 3_050_000 })).toMatchObject({
      ok: true,
      value: { amount_idr: 3_050_000, amount_idr_basis: "bank_settled", wise_amount_idr: 3_006_343, effective_rate: "16486.48648649", variance_warning: false },
    });
    // Extra-zero typo.
    expect(resolveForeignAmount({ ...base, settled_amount_idr: 30_500_000 })).toMatchObject({ ok: true, value: { variance_warning: true } });
  });

  it("never blocks during a Wise outage and backfills without rewriting amount_idr", () => {
    const outage = { original_currency: "USD" as const, original_amount: 18_500, transaction_date: "2026-12-03", wise_reference: null };
    const settled = resolveForeignAmount({ ...outage, settled_amount_idr: 3_050_000 });
    expect(settled).toMatchObject({ ok: true, value: { amount_idr: 3_050_000, pending_fx_sync: true } });
    const provisional = resolveForeignAmount({ ...outage, settled_amount_idr: null, provisional_amount_idr: 3_000_000 });
    expect(provisional).toMatchObject({ ok: true, value: { amount_idr: 3_000_000, amount_idr_basis: "provisional", pending_fx_sync: true } });
    expect(resolveForeignAmount({ ...outage, settled_amount_idr: null })).toMatchObject({ ok: false });
    if (!settled.ok) throw new Error("settled outage entry should record");
    const backfilled = backfillWiseReference(settled.value, reference);
    expect(backfilled).toMatchObject({ ok: true, value: { amount_idr: 3_050_000, wise_amount_idr: 3_006_343, pending_fx_sync: false } });
    expect(backfilled.ok && backfillWiseReference(backfilled.value, reference)).toMatchObject({ ok: false });
  });
});
