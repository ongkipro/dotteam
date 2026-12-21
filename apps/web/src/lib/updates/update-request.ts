import { UPDATE_ID_MAX_LENGTH } from "@dotteam/shared/contracts/updates";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import type { z } from "zod";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "../projects/project-create";

// Request parsing shared by the update and check-in commands (TASK-064): the
// Idempotency-Key header, the JSON body against a strict shared schema, and
// field errors keyed by top-level request field in a prototype-free map, so a
// field named `constructor`, `__proto__` or `toString` is an ordinary unknown
// key (422), never an inherited member.

/** Same rule as the guard's key check, so a bad key never reaches the guard. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** An empty field-error map without a prototype. */
export function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

export function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/** A field-error map with one message on one field. */
export function fieldError(field: string, message: string): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  addFieldError(fieldErrors, field, message);
  return fieldErrors;
}

/** Zod issues keyed by top-level request field; an unknown key names itself. */
export function requestFieldErrors(error: z.ZodError): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, key, UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    const [head] = issue.path;
    addFieldError(fieldErrors, head === undefined ? "body" : String(head), issue.message);
  }
  return fieldErrors;
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isUpdatePathId(value: string | undefined): value is string {
  return value !== undefined && value.length > 0 && value.length <= UPDATE_ID_MAX_LENGTH;
}

export type ParsedCommandRequest<Request> =
  | { ok: true; idempotencyKey: string; request: Request }
  | { ok: false; fieldErrors: FieldErrors };

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** The Idempotency-Key, then the JSON body against `schema`; each failure is a 422 field error. */
export function parseCommandRequest<Request>(
  input: { idempotencyKey: string | undefined; bodyText: string },
  schema: z.ZodType<Request, unknown>,
): ParsedCommandRequest<Request> {
  const { idempotencyKey } = input;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, fieldErrors: fieldError("idempotencyKey", IDEMPOTENCY_KEY_MISSING_MESSAGE) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, fieldErrors: fieldError("idempotencyKey", IDEMPOTENCY_KEY_INVALID_MESSAGE) };
  }
  const body = parseJson(input.bodyText);
  if (!body.ok) {
    return { ok: false, fieldErrors: fieldError("body", BODY_INVALID_MESSAGE) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, fieldErrors: requestFieldErrors(parsed.error) };
  }
  return { ok: true, idempotencyKey, request: parsed.data };
}
