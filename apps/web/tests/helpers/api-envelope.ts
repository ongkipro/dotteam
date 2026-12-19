import {
  apiErrorBodySchema,
  type ApiErrorBody,
  type ApiErrorCode,
  type FieldErrors,
} from "@dotteam/shared/contracts/common";
import { expect } from "vitest";

export const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Words a database or driver error would carry; never part of a safe message. */
const UNSAFE_MESSAGE_PATTERN =
  /\b(select|insert|update|delete|from|where|join|sqlite|sql|d1_error|no such|constraint|table|column|stack|secret)\b/i;

export interface ExpectedApiErrorDetails {
  fieldErrors?: FieldErrors;
  reason?: string;
}

/**
 * Asserts the error envelope with its exact key set: `ok`, `error`, `message`,
 * `requestId` and only the expected `fieldErrors`/`reason`; a UUID request ID
 * equal to the `X-Request-Id` header; and a message free of SQL or secrets.
 */
export async function expectApiError(
  response: Response,
  status: number,
  code: ApiErrorCode,
  details: ExpectedApiErrorDetails = {},
): Promise<ApiErrorBody> {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  const body = (await response.json()) as Record<string, unknown>;

  expect(Object.keys(body).sort()).toEqual(
    ["ok", "error", "message", "requestId", ...Object.keys(details)].sort(),
  );
  expect(body).toEqual({
    ok: false,
    error: code,
    message: expect.any(String),
    requestId: expect.stringMatching(REQUEST_ID_PATTERN),
    ...details,
  });
  const envelope = apiErrorBodySchema.parse(body);
  expect(response.headers.get("x-request-id")).toBe(envelope.requestId);
  expect(envelope.message).not.toMatch(UNSAFE_MESSAGE_PATTERN);
  return envelope;
}
