import {
  apiErrorBodySchema,
  type ApiErrorCode,
  type FieldErrors,
} from "@dotteam/shared/contracts/common";
import type { z } from "zod";

// The single same-origin fetch wrapper for the web client (`ui.api-client`).
// Every API call goes through `apiRequest`: relative paths only, cookies sent
// same-origin, and any failure becomes a typed `ApiError`.

const REQUEST_ID_HEADER = "X-Request-Id";
const RETRY_AFTER_HEADER = "Retry-After";

/** A failed API call: the envelope fields, or the closest safe equivalent. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly requestId: string | null;
  readonly fieldErrors: FieldErrors;
  readonly reason: string | null;
  /** Whole seconds of a `Retry-After` header; `null` without one. */
  readonly retryAfterSeconds: number | null;

  constructor(init: {
    status: number;
    code: ApiErrorCode;
    message: string;
    requestId: string | null;
    fieldErrors?: FieldErrors;
    reason?: string | null;
    retryAfterSeconds?: number | null;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId;
    this.fieldErrors = init.fieldErrors ?? {};
    this.reason = init.reason ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }
}

export interface ApiRequestOptions<Result> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Serialized as JSON with `Content-Type: application/json`. */
  json?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Validates the success body; without it the body is returned unchecked. */
  schema?: z.ZodType<Result>;
}

/** Code for a non-envelope error response, by HTTP status. */
const STATUS_FALLBACK_CODES: ReadonlyMap<number, ApiErrorCode> = new Map([
  [401, "AUTH_REQUIRED"],
  [403, "FORBIDDEN"],
  [404, "NOT_FOUND"],
  [409, "VERSION_CONFLICT"],
  [422, "VALIDATION_FAILED"],
  [429, "RATE_LIMITED"],
]);

const FALLBACK_MESSAGE = "The service is temporarily unavailable. Try again shortly.";

const SAME_ORIGIN_PROBE_BASE = "https://same-origin.invalid";

// URL parsing strips ASCII tab, LF and CR anywhere in the input (WHATWG URL),
// so `/\t/evil.example` would resolve to `//evil.example`; reject every ASCII
// control character and confirm the resolved origin as well.
// eslint-disable-next-line no-control-regex
const ASCII_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

function assertSameOriginPath(path: string): void {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    ASCII_CONTROL_PATTERN.test(path) ||
    new URL(path, SAME_ORIGIN_PROBE_BASE).origin !== SAME_ORIGIN_PROBE_BASE
  ) {
    throw new TypeError(`API path must be a same-origin absolute path: ${path}`);
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Seconds of `Retry-After`; its date form, which the Worker never sends, counts as absent. */
function retryAfterOf(response: Response): number | null {
  const value = response.headers.get(RETRY_AFTER_HEADER);
  return value !== null && /^\d+$/.test(value) ? Number(value) : null;
}

/** Maps a non-2xx response to an `ApiError`, preferring the envelope fields. */
async function toApiError(response: Response): Promise<ApiError> {
  const headerRequestId = response.headers.get(REQUEST_ID_HEADER);
  const envelope = apiErrorBodySchema.safeParse(await readJson(response));
  if (envelope.success) {
    const body = envelope.data;
    return new ApiError({
      status: response.status,
      code: body.error,
      message: body.message,
      requestId: body.requestId,
      fieldErrors: body.fieldErrors,
      reason: body.reason,
      retryAfterSeconds: retryAfterOf(response),
    });
  }
  // Not an envelope (for example a Better Auth body or a proxy error page):
  // derive the code from the status and never surface the raw body.
  return new ApiError({
    status: response.status,
    code: STATUS_FALLBACK_CODES.get(response.status) ?? "TEMPORARILY_UNAVAILABLE",
    message: FALLBACK_MESSAGE,
    requestId: headerRequestId,
    retryAfterSeconds: retryAfterOf(response),
  });
}

/** Same-origin JSON request; resolves with the success body or throws `ApiError`. */
export async function apiRequest<Result = unknown>(
  path: string,
  options: ApiRequestOptions<Result> = {},
): Promise<Result> {
  assertSameOriginPath(path);
  const headers = new Headers({ Accept: "application/json", ...options.headers });
  const init: RequestInit = {
    method: options.method ?? "GET",
    headers,
    credentials: "same-origin",
    signal: options.signal,
  };
  if (options.json !== undefined) {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(options.json);
  }

  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new ApiError({
      status: 0,
      code: "TEMPORARILY_UNAVAILABLE",
      message: FALLBACK_MESSAGE,
      requestId: null,
    });
  }
  if (!response.ok) {
    throw await toApiError(response);
  }
  const body = await readJson(response);
  if (!options.schema) {
    return body as Result;
  }
  const parsed = options.schema.safeParse(body);
  if (!parsed.success) {
    // A success body outside the shared contract is unusable, not partial data.
    throw new ApiError({
      status: response.status,
      code: "TEMPORARILY_UNAVAILABLE",
      message: FALLBACK_MESSAGE,
      requestId: response.headers.get(REQUEST_ID_HEADER),
    });
  }
  return parsed.data;
}
