import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { MEMBER_ADMIN_ID_MAX_LENGTH } from "@dotteam/shared/contracts/member-admin";
import type { z } from "zod";
import { createDb } from "../../db/client";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "../projects/project-create";

// Shared request handling of the owner-only member administration commands
// (TASK-051): the caller's current `owner` authority (403) first, then the
// Idempotency-Key and the JSON body (422), and the common outcome shapes.

/** Same rule as the guard's key check, so a bad key never reaches the guard. */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export interface OwnerCommandInput {
  /** `user.id` of the caller. */
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

/** Refusals shared by every member administration command. */
export type MemberAdminFailure =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" }
  | { ok: false; code: "VERSION_CONFLICT"; reason?: string }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors; reason?: string }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: string }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED";
    };

export function invalid(fieldErrors: FieldErrors, reason?: string): MemberAdminFailure {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors, ...(reason ? { reason } : {}) };
}

export function idempotencyConflict(reason: "payload_mismatch" | "replay_window_expired"): MemberAdminFailure {
  return {
    ok: false,
    code: "IDEMPOTENCY_CONFLICT",
    reason: reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
  };
}

/**
 * An empty field-error map without a prototype, so a request field named
 * `constructor`, `__proto__` or `toString` is an ordinary key (a 422), never
 * an inherited member that breaks `addFieldError`.
 */
function emptyFieldErrors(): FieldErrors {
  return Object.create(null) as FieldErrors;
}

function addFieldError(fieldErrors: FieldErrors, field: string, message: string): void {
  const messages = Object.hasOwn(fieldErrors, field) ? (fieldErrors[field] ?? []) : [];
  if (!messages.includes(message)) {
    messages.push(message);
  }
  fieldErrors[field] = messages;
}

/** Zod issues keyed by top-level request field; an unknown key names itself. */
function requestFieldErrors(error: z.ZodError): FieldErrors {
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

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

export type ParsedOwnerCommand<Request> =
  | { ok: true; scope: ActorScope; idempotencyKey: string; request: Request }
  | { ok: false; outcome: MemberAdminFailure };

/**
 * The caller's current authority (an active `owner`, else 403) read from D1
 * on this request, before any receipt is replayed; then the key and the body.
 */
export async function parseOwnerCommand<Request>(
  d1: D1Database,
  command: OwnerCommandInput,
  schema: z.ZodType<Request>,
): Promise<ParsedOwnerCommand<Request>> {
  const scope = await loadActorScope(createDb(d1), command.actorId);
  if (scope?.role !== "owner") {
    return { ok: false, outcome: { ok: false, code: "FORBIDDEN" } };
  }
  const { idempotencyKey } = command;
  if (idempotencyKey === undefined || idempotencyKey === "") {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_MISSING_MESSAGE] }) };
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return { ok: false, outcome: invalid({ idempotencyKey: [IDEMPOTENCY_KEY_INVALID_MESSAGE] }) };
  }
  const body = parseJson(command.bodyText);
  if (!body.ok) {
    return { ok: false, outcome: invalid({ body: [BODY_INVALID_MESSAGE] }) };
  }
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return { ok: false, outcome: invalid(requestFieldErrors(parsed.error)) };
  }
  return { ok: true, scope, idempotencyKey, request: parsed.data };
}

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= MEMBER_ADMIN_ID_MAX_LENGTH;
}
