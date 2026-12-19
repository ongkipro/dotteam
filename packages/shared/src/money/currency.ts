import { ok, validationFailed, type DomainResult } from "../result/index";

// Currency/minor-unit contract (DEC-032): `amount_idr` is whole rupiah
// (DotTeam `IDR` exponent 0, deliberately not ISO 4217's 2); `USD` keeps
// exponent 2 (cents). All stored amounts are safe integers.

export const CURRENCY_EXPONENTS = { IDR: 0, USD: 2 } as const;

export type CurrencyCode = keyof typeof CURRENCY_EXPONENTS;
export type ForeignCurrencyCode = Exclude<CurrencyCode, "IDR">;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.hasOwn(CURRENCY_EXPONENTS, value);
}

/** A stored IDR amount: a non-negative safe integer of whole rupiah. */
export function isAmountIdr(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** A stored amount in a currency's minor units: a non-negative safe integer. */
export function isMinorUnitAmount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

// DEC-029: digits only, or 1–3 digits followed by `.`-separated groups of 3.
export const RUPIAH_INPUT_PATTERN = /^(?:[0-9]+|[0-9]{1,3}(?:\.[0-9]{3})+)$/;

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/**
 * Strict Indonesian Rupiah parser (DEC-029). Accepts `5000000` or `5.000.000`
 * and returns whole rupiah. Rejects decimals (`1.5`), exponents (`1e5`), hex
 * (`0x10`), signs, whitespace, empty input and values above
 * `Number.MAX_SAFE_INTEGER`. Never coerces the raw input with `Number()`:
 * digits are accumulated one by one after the pattern check.
 */
export function parseRupiah(input: unknown): DomainResult<number> {
  if (typeof input !== "string" || !RUPIAH_INPUT_PATTERN.test(input)) {
    return validationFailed("Enter a whole rupiah amount, e.g. 5000000 or 5.000.000.");
  }
  let value = 0;
  for (const char of input) {
    if (char === ".") continue;
    const digit = char.charCodeAt(0) - 48;
    if (value > Math.floor((MAX_SAFE - digit) / 10)) {
      return validationFailed("The rupiah amount is too large.");
    }
    value = value * 10 + digit;
  }
  return ok(value);
}

/** Formats whole rupiah as `Rp 5.000.000` without rounding; throws on a non-integer. */
export function formatRupiah(amount_idr: number): string {
  if (!Number.isSafeInteger(amount_idr)) {
    throw new RangeError("amount_idr must be a safe integer of whole rupiah.");
  }
  const sign = amount_idr < 0 ? "-" : "";
  const digits = String(Math.abs(amount_idr));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}Rp ${grouped}`;
}
