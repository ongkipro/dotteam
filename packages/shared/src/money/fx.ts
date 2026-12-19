import { ok, transitionRejected, validationFailed, type DomainResult } from "../result/index";
import { isCalendarDate, isInstant, type CalendarDate, type Instant } from "../time/index";
import { CURRENCY_EXPONENTS, isAmountIdr, type ForeignCurrencyCode } from "./currency";

// Foreign-currency entries (DEC-014, DEC-021): Wise reference rate locked to
// the receipt/invoice `transaction_date` (WIB), optional bank/card-settled IDR
// override with a >10 % variance warning, and `pending_fx_sync` during a Wise
// outage. Rates are decimal strings; arithmetic is exact BigInt.

export const FX_RATE_SCALE_DIGITS = 8;
export const FX_VARIANCE_WARNING_PERCENT = 10;

const RATE_PATTERN = /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,8})?$/;
const RATE_SCALE = 10n ** BigInt(FX_RATE_SCALE_DIGITS);

/** Immutable Wise reference metadata persisted as the audit benchmark. */
export interface WiseReference {
  /** IDR per one major unit of the original currency, e.g. `"16250.5"`. */
  readonly rate: string;
  /** The transaction date the rate is locked to (not the creation time). */
  readonly rate_date: CalendarDate;
  readonly fetched_at: Instant;
  readonly source: "wise";
  readonly pair: `${ForeignCurrencyCode}/IDR`;
}

export type AmountIdrBasis = "wise_reference" | "bank_settled" | "provisional";

export interface ForeignAmount {
  readonly amount_idr: number;
  readonly amount_idr_basis: AmountIdrBasis;
  readonly original_currency: ForeignCurrencyCode;
  /** Minor units of `original_currency` (USD cents). */
  readonly original_amount: number;
  readonly transaction_date: CalendarDate;
  readonly wise_reference: WiseReference | null;
  /** IDR implied by the Wise reference; `null` until the reference exists. */
  readonly wise_amount_idr: number | null;
  /** IDR per major unit actually settled; `null` unless bank-settled. */
  readonly effective_rate: string | null;
  /** Settled IDR diverges from Wise by more than 10 %. */
  readonly variance_warning: boolean;
  readonly pending_fx_sync: boolean;
}

export interface ForeignAmountInput {
  readonly original_currency: ForeignCurrencyCode;
  readonly original_amount: number;
  readonly transaction_date: CalendarDate;
  /** `null` while the Wise API is unavailable. */
  readonly wise_reference: WiseReference | null;
  /** Actual bank/card-settled IDR, when known. */
  readonly settled_amount_idr: number | null;
  /** Provisional IDR, only during a Wise outage before settlement. */
  readonly provisional_amount_idr?: number | null;
}

function parseRateScaled(rate: string): bigint | null {
  if (!RATE_PATTERN.test(rate)) return null;
  const [whole = "0", fraction = ""] = rate.split(".");
  const scaled = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(FX_RATE_SCALE_DIGITS, "0"));
  return scaled > 0n ? scaled : null;
}

/** Rounds a non-negative rational half up. */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function formatScaled(scaled: bigint): string {
  const whole = scaled / RATE_SCALE;
  const fraction = (scaled % RATE_SCALE).toString().padStart(FX_RATE_SCALE_DIGITS, "0").replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : `${whole}`;
}

function bigintToSafeNumber(value: bigint): number | null {
  return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

/** Validates a Wise reference against the entry's currency and transaction date. */
function checkReference(
  currency: ForeignCurrencyCode,
  transaction_date: CalendarDate,
  reference: WiseReference,
): DomainResult<bigint> {
  if (reference.pair !== `${currency}/IDR`) {
    return validationFailed(`Wise reference pair ${reference.pair} does not match ${currency}/IDR.`);
  }
  if (reference.rate_date !== transaction_date) {
    return validationFailed("The Wise rate must be locked to the receipt/invoice transaction date.");
  }
  const scaled = parseRateScaled(reference.rate);
  if (scaled === null) {
    return validationFailed("The Wise rate must be a positive decimal with at most 8 fractional digits.");
  }
  return ok(scaled);
}

/**
 * IDR implied by `original_amount` (minor units) at a Wise rate, rounded half
 * up to whole rupiah. The result is always a positive safe integer.
 */
export function computeWiseAmountIdr(
  original_currency: ForeignCurrencyCode,
  original_amount: number,
  transaction_date: CalendarDate,
  reference: WiseReference,
): DomainResult<number> {
  if (!Number.isSafeInteger(original_amount) || original_amount <= 0) {
    return validationFailed("original_amount must be a positive integer in minor units.");
  }
  if (!isCalendarDate(transaction_date)) {
    return validationFailed("transaction_date must be a WIB calendar date (YYYY-MM-DD).");
  }
  if (!isInstant(reference.fetched_at)) {
    return validationFailed("The Wise reference fetched_at must be a UTC instant (YYYY-MM-DDTHH:MM:SSZ).");
  }
  const rate = checkReference(original_currency, transaction_date, reference);
  if (!rate.ok) return rate;
  const minorPerMajor = 10n ** BigInt(CURRENCY_EXPONENTS[original_currency]);
  const idr = divideHalfUp(BigInt(original_amount) * rate.value, minorPerMajor * RATE_SCALE);
  if (idr < 1n) {
    return validationFailed("The converted IDR amount rounds to zero; amount_idr must be positive.");
  }
  const safe = bigintToSafeNumber(idr);
  return safe === null ? validationFailed("The converted IDR amount is too large.") : ok(safe);
}

function effectiveRate(currency: ForeignCurrencyCode, original_amount: number, settled_idr: number): string {
  const minorPerMajor = 10n ** BigInt(CURRENCY_EXPONENTS[currency]);
  return formatScaled(divideHalfUp(BigInt(settled_idr) * minorPerMajor * RATE_SCALE, BigInt(original_amount)));
}

/**
 * True when `|settled - wise| > 10 % × wise`, compared exactly in BigInt.
 * Both amounts must be safe integers (validated whole rupiah); throws otherwise.
 */
export function hasSettledVarianceWarning(wise_amount_idr: number, settled_amount_idr: number): boolean {
  if (!Number.isSafeInteger(wise_amount_idr) || !Number.isSafeInteger(settled_amount_idr)) {
    throw new RangeError("Variance check requires whole-rupiah safe integer amounts.");
  }
  const wise = BigInt(wise_amount_idr);
  const difference = BigInt(settled_amount_idr) - wise;
  const absoluteDifference = difference < 0n ? -difference : difference;
  return absoluteDifference * 100n > wise * BigInt(FX_VARIANCE_WARNING_PERCENT);
}

export function resolveForeignAmount(input: ForeignAmountInput): DomainResult<ForeignAmount> {
  if (!Number.isSafeInteger(input.original_amount) || input.original_amount <= 0) {
    return validationFailed("original_amount must be a positive integer in minor units.");
  }
  if (!isCalendarDate(input.transaction_date)) {
    return validationFailed("transaction_date must be a WIB calendar date (YYYY-MM-DD).");
  }
  const settled = input.settled_amount_idr;
  if (settled !== null && (!isAmountIdr(settled) || settled === 0)) {
    return validationFailed("Settled amount_idr must be a positive whole-rupiah integer.");
  }
  const base = {
    original_currency: input.original_currency,
    original_amount: input.original_amount,
    transaction_date: input.transaction_date,
  };

  if (input.wise_reference === null) {
    // Wise outage: never block recording.
    const provisional = input.provisional_amount_idr ?? null;
    if (settled !== null) {
      return ok({
        ...base,
        amount_idr: settled,
        amount_idr_basis: "bank_settled",
        wise_reference: null,
        wise_amount_idr: null,
        effective_rate: effectiveRate(input.original_currency, input.original_amount, settled),
        variance_warning: false,
        pending_fx_sync: true,
      });
    }
    if (provisional === null || !isAmountIdr(provisional) || provisional === 0) {
      return validationFailed("During a Wise outage, record the settled or a provisional positive amount_idr.");
    }
    return ok({
      ...base,
      amount_idr: provisional,
      amount_idr_basis: "provisional",
      wise_reference: null,
      wise_amount_idr: null,
      effective_rate: null,
      variance_warning: false,
      pending_fx_sync: true,
    });
  }

  const wise = computeWiseAmountIdr(input.original_currency, input.original_amount, input.transaction_date, input.wise_reference);
  if (!wise.ok) return wise;
  if (settled === null) {
    return ok({
      ...base,
      amount_idr: wise.value,
      amount_idr_basis: "wise_reference",
      wise_reference: input.wise_reference,
      wise_amount_idr: wise.value,
      effective_rate: null,
      variance_warning: false,
      pending_fx_sync: false,
    });
  }
  return ok({
    ...base,
    amount_idr: settled,
    amount_idr_basis: "bank_settled",
    wise_reference: input.wise_reference,
    wise_amount_idr: wise.value,
    effective_rate: effectiveRate(input.original_currency, input.original_amount, settled),
    variance_warning: hasSettledVarianceWarning(wise.value, settled),
    pending_fx_sync: false,
  });
}

/**
 * Background backfill after a Wise outage: attaches the reference and clears
 * `pending_fx_sync` without altering `amount_idr` (no retroactive rewrite).
 */
export function backfillWiseReference(amount: ForeignAmount, reference: WiseReference): DomainResult<ForeignAmount> {
  if (!amount.pending_fx_sync) {
    return transitionRejected("Only an entry with pending_fx_sync can receive a backfilled Wise reference.");
  }
  const wise = computeWiseAmountIdr(amount.original_currency, amount.original_amount, amount.transaction_date, reference);
  if (!wise.ok) return wise;
  return ok({
    ...amount,
    wise_reference: reference,
    wise_amount_idr: wise.value,
    variance_warning: amount.amount_idr_basis === "bank_settled" && hasSettledVarianceWarning(wise.value, amount.amount_idr),
    pending_fx_sync: false,
  });
}
