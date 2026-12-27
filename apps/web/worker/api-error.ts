import {
  API_ERROR_STATUS,
  type ApiErrorBody,
  type ApiErrorCode,
  type FieldErrors,
} from "@dotteam/shared/contracts/common";
import type { Context, MiddlewareHandler } from "hono";
import type { WorkerEnv } from "./auth";

// The single source of Worker-generated JSON errors (`api.envelope`,
// docs/spec/07): `{ ok: false, error, message, requestId, fieldErrors?, reason? }`.

export const REQUEST_ID_HEADER = "X-Request-Id" as const;

/**
 * Safe English message per code. Fixed text only: a message never carries an
 * exception message, SQL, a secret or detail about an object the caller
 * cannot see.
 */
const API_ERROR_MESSAGES: Readonly<Record<ApiErrorCode, string>> = {
  AUTH_REQUIRED: "Sign in to continue.",
  FORBIDDEN: "You do not have access to this action.",
  NOT_FOUND: "The requested resource was not found.",
  VERSION_CONFLICT: "This record changed since it was loaded. Reload it and try again.",
  IDEMPOTENCY_CONFLICT: "This idempotency key was already used for a different request.",
  PAYLOAD_TOO_LARGE: "The request body is too large.",
  VALIDATION_FAILED: "The request is invalid.",
  TRANSITION_REJECTED: "This change is not allowed in the current state.",
  RATE_LIMITED: "Too many requests. Try again later.",
  TEMPORARILY_UNAVAILABLE: "The service is temporarily unavailable. Try again shortly.",
};

export interface ApiErrorDetails {
  fieldErrors?: FieldErrors;
  /** Stable machine-readable refinement of the code, e.g. `ORIGIN_MISMATCH`. */
  reason?: string;
}

/**
 * Gives each request on a private route class a fresh request ID (a
 * client-sent `X-Request-Id` is never reused) and echoes it in the response
 * `X-Request-Id` header, whatever produced the response.
 */
export const assignRequestId: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  c.set("requestId", crypto.randomUUID());
  await next();
  c.res.headers.set(REQUEST_ID_HEADER, c.get("requestId"));
};

/** The request ID of this request, assigned on first use outside the middleware. */
export function requestIdOf(c: Context<WorkerEnv>): string {
  const assigned = c.get("requestId") as string | undefined;
  if (assigned) {
    return assigned;
  }
  const requestId = crypto.randomUUID();
  c.set("requestId", requestId);
  return requestId;
}

/** Builds the error envelope; the HTTP status comes from the code. */
export function apiError(
  c: Context<WorkerEnv>,
  code: ApiErrorCode,
  details: ApiErrorDetails = {},
): Response {
  const requestId = requestIdOf(c);
  const body: ApiErrorBody = {
    ok: false,
    error: code,
    message: API_ERROR_MESSAGES[code],
    requestId,
    ...(details.fieldErrors && Object.keys(details.fieldErrors).length > 0
      ? { fieldErrors: details.fieldErrors }
      : {}),
    ...(details.reason ? { reason: details.reason } : {}),
  };
  return c.json(body, API_ERROR_STATUS[code], { [REQUEST_ID_HEADER]: requestId });
}

/** Logs an unexpected failure with its request ID; the error text stays server-side. */
export function logFailure(c: Context<WorkerEnv>, message: string, error: unknown): void {
  console.error(
    message,
    requestIdOf(c),
    error instanceof Error ? error.message : "unknown error",
  );
}
