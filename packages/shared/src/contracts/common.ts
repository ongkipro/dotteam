// Shared API contract (`api.envelope`, `api.pagination`): the error envelope,
// the list page shapes and name normalization used by Web, CLI and MCP
// (docs/spec/07 §Shared service and data contract).
import { z } from "zod";

/** Stable domain error codes from the docs/spec/07 error table. */
export const API_ERROR_CODES = [
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "VALIDATION_FAILED",
  "TRANSITION_REJECTED",
  "RATE_LIMITED",
  "TEMPORARILY_UNAVAILABLE",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** The one HTTP status each error code is sent with (docs/spec/07). */
export const API_ERROR_STATUS = {
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  VALIDATION_FAILED: 422,
  TRANSITION_REJECTED: 422,
  RATE_LIMITED: 429,
  TEMPORARILY_UNAVAILABLE: 503,
} as const satisfies Record<ApiErrorCode, number>;

/**
 * Largest JSON body of an `/api/v1` command in bytes (6 MiB); a larger one is
 * `413 PAYLOAD_TOO_LARGE` before it is parsed. The largest valid body is the
 * draft of a workflow with 30 steps, about 3.9 MiB when a client escapes every
 * character (`\uXXXX`); `body-limit.test.ts` computes it for every command.
 */
export const API_BODY_MAX_BYTES = 6_291_456;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);

/** Non-empty field name → one or more non-empty safe messages for that field. */
export const fieldErrorsSchema = z.record(
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
);

export type FieldErrors = z.infer<typeof fieldErrorsSchema>;

/**
 * Every Worker-generated JSON error under `/api/*`, `/files/*`, `/mcp/*` and
 * `/.well-known/*`. `requestId` equals the response `X-Request-Id` header.
 * Strict: an extra key (for example SQL or object detail) fails the parse.
 */
export const apiErrorBodySchema = z.strictObject({
  ok: z.literal(false),
  error: apiErrorCodeSchema,
  message: z.string().min(1),
  requestId: z.string().min(1),
  fieldErrors: fieldErrorsSchema.optional(),
  reason: z.string().min(1).optional(),
});

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;

export const PAGE_LIMIT_DEFAULT = 25;
export const PAGE_LIMIT_MAX = 100;
/** Upper bound on a cursor string, checked before any decoding. */
export const PAGE_CURSOR_MAX_LENGTH = 1024;
export const PAGE_CURSOR_INVALID_MESSAGE = "Cursor is invalid or does not match this list.";
const PAGE_LIMIT_INVALID_MESSAGE = `Limit must be a whole number from 1 to ${PAGE_LIMIT_MAX}.`;

/**
 * List query parameters as they arrive in the URL: `limit` is a decimal
 * string 1–100 (default 25); `cursor` is the opaque `nextCursor` of the
 * previous page.
 */
export const pageQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/, PAGE_LIMIT_INVALID_MESSAGE)
    .transform(Number)
    .pipe(
      z
        .number()
        .int()
        .max(PAGE_LIMIT_MAX, PAGE_LIMIT_INVALID_MESSAGE),
    )
    .default(PAGE_LIMIT_DEFAULT),
  cursor: z
    .string()
    .min(1, PAGE_CURSOR_INVALID_MESSAGE)
    .max(PAGE_CURSOR_MAX_LENGTH, PAGE_CURSOR_INVALID_MESSAGE)
    .optional(),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;

/**
 * One list page: `nextCursor` is `null` on the last page. Strict: a page
 * carries no totals or other extra keys.
 */
export function pageSchema<Item extends z.ZodType>(item: Item) {
  return z.strictObject({
    ok: z.literal(true),
    items: z.array(item),
    nextCursor: z.string().min(1).nullable(),
  });
}

export interface Page<Item> {
  ok: true;
  items: Item[];
  nextCursor: string | null;
}

/**
 * Comparison key for names (team and project uniqueness and search): NFKC,
 * trimmed, internal whitespace runs collapsed to one space, lowercase.
 */
export function normalizeName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
