import { setTimeout as delay } from "node:timers/promises";
import { apiErrorBodySchema, type ApiErrorBody, type ApiErrorCode } from "@dotteam/shared/contracts/common";
import type { z } from "zod";
import { CliError, EXIT, type ExitCode } from "./cli-error";
import { exchange, NetworkError, type Connection, type HttpAnswer, type HttpRequest } from "./connection";

// One REST call: sent, retried at most once, and read through the shared
// contract. An answer that does not match the contract is an error, never
// partly printed.

const EXIT_OF_ERROR: Readonly<Record<ApiErrorCode, ExitCode>> = {
  AUTH_REQUIRED: EXIT.auth,
  FORBIDDEN: EXIT.auth,
  NOT_FOUND: EXIT.conflict,
  VERSION_CONFLICT: EXIT.conflict,
  IDEMPOTENCY_CONFLICT: EXIT.conflict,
  PAYLOAD_TOO_LARGE: EXIT.usage,
  VALIDATION_FAILED: EXIT.usage,
  TRANSITION_REJECTED: EXIT.usage,
  RATE_LIMITED: EXIT.transient,
  TEMPORARILY_UNAVAILABLE: EXIT.transient,
};

const TRANSIENT_STATUSES: readonly number[] = [502, 503, 504];
const RETRY_DELAY_MS = 250;

/**
 * A lost connection or a 502, 503 or 504 is tried once more after a short
 * random wait. The request is sent unchanged, so a write repeats its
 * `Idempotency-Key` and the server commits it once.
 */
async function exchangeWithRetry(connection: Connection, request: HttpRequest): Promise<HttpAnswer> {
  try {
    const answer = await exchange(connection, request);
    if (!TRANSIENT_STATUSES.includes(answer.status)) {
      return answer;
    }
  } catch (error) {
    if (!(error instanceof NetworkError)) {
      throw error;
    }
  }
  // An interruption ends the wait early; the next exchange reports it.
  await delay(RETRY_DELAY_MS * (1 + Math.random()), undefined, { signal: connection.interrupted }).catch(() => undefined);
  return exchange(connection, request);
}

function refusal(body: ApiErrorBody, retryAfter: string | null): CliError {
  const { error, message, reason, requestId, fieldErrors } = body;
  const wait = retryAfter !== null && /^\d{1,6}$/.test(retryAfter) ? ` Try again in ${retryAfter} seconds.` : "";
  const fields = Object.entries(fieldErrors ?? {}).map(([field, messages]) => `\n  ${field}: ${messages.join(" ")}`);
  return new CliError(
    EXIT_OF_ERROR[error],
    `${message}${wait} [${error}${reason === undefined ? "" : ` ${reason}`}, request ${requestId}]${fields.join("")}`,
    error === "TEMPORARILY_UNAVAILABLE",
  );
}

export async function callApi<Schema extends z.ZodType>(
  connection: Connection,
  request: HttpRequest,
  schema: Schema,
): Promise<z.output<Schema>> {
  const { status, retryAfter, json } = await exchangeWithRetry(connection, request);
  if (status >= 300 && status < 400) {
    throw new CliError(EXIT.transient, "The server answered with a redirect, which is not followed. Check DOTTEAM_API_URL.", true);
  }
  if (json === null) {
    throw new CliError(EXIT.transient, `The answer is not JSON (HTTP ${status}). Check DOTTEAM_API_URL.`, true);
  }
  if (status >= 400) {
    const body = apiErrorBodySchema.safeParse(json.value);
    if (body.success) {
      throw refusal(body.data, retryAfter);
    }
  } else {
    const body = schema.safeParse(json.value);
    if (body.success) {
      return body.data;
    }
  }
  throw new CliError(
    EXIT.transient,
    `The answer does not match this version of dotteam (HTTP ${status}). Update the CLI or check DOTTEAM_API_URL.`,
    true,
  );
}
