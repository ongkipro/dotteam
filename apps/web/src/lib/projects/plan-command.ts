import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { PROJECT_ID_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import type { z } from "zod";
import type { GuardedFieldError } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootConditionKind } from "../../db/guarded-root-conditions";
import type { GuardedMutationFailure } from "../guarded-mutation";
import {
  BODY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_INVALID_MESSAGE,
  IDEMPOTENCY_KEY_MISSING_MESSAGE,
  UNKNOWN_FIELD_MESSAGE,
} from "./project-create";

// Shared request handling of the TASK-081 project-plan commands (lifecycle,
// teams, baselines, milestones, period KPIs, health override): the
// Idempotency-Key and strict JSON body (422), the outcome union and the
// mapping of a guarded-write failure. Order of checks in every command: an
// inactive actor (403), a project the actor cannot see, hidden or absent
// alike (404), authority (403), the key and body (422), an `expectedVersion`
// ahead of the fresh read (409), then state rules at the version read (422).

export interface PlanCommandBase {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
  /** Server clock (epoch ms); defaults to `Date.now()`. */
  now?: number;
}

export type PlanFailure =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: string }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" };

export type PlanOutcome<Success> = ({ ok: true; replayed: boolean; version: number; mutationId: string } & Success) | PlanFailure;

/** A command after its checks: decided, or ready to run its single guarded write. */
export type PreparedPlanCommand<Outcome> =
  | { status: "resolved"; outcome: Outcome }
  | { status: "ready"; commit: () => Promise<Outcome> };

export function settlePlanCommand<Outcome>(prepared: PreparedPlanCommand<Outcome>): Promise<Outcome> | Outcome {
  return prepared.status === "resolved" ? prepared.outcome : prepared.commit();
}

export const FORBIDDEN: PlanFailure = { ok: false, code: "FORBIDDEN" };
export const NOT_FOUND: PlanFailure = { ok: false, code: "NOT_FOUND" };
export const VERSION_CONFLICT: PlanFailure = { ok: false, code: "VERSION_CONFLICT" };

export function invalid(fieldErrors: FieldErrors): PlanFailure {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

export function rejected(reason: string): PlanFailure {
  return { ok: false, code: "TRANSITION_REJECTED", reason };
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** A path id the guard could store (1-128 characters); anything else names no row. */
export function isPathId(value: string): boolean {
  return value.length > 0 && value.length <= PROJECT_ID_MAX_LENGTH;
}

/** A field-error map without a prototype, so a field named `__proto__` is an ordinary key. */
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

export type ParsedPlanRequest<Request> =
  | { ok: true; idempotencyKey: string; request: Request }
  | { ok: false; outcome: PlanFailure };

/** The Idempotency-Key, then the JSON body against `schema` (both 422). */
export function parsePlanRequest<Request>(
  command: PlanCommandBase,
  schema: z.ZodType<Request, unknown>,
): ParsedPlanRequest<Request> {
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
  return { ok: true, idempotencyKey, request: parsed.data };
}

/**
 * Guard field errors (a stored-data rule hit after request validation) as
 * request fields: `columnFields` maps a root column, `childrenField` names
 * the request field of child rows; anything else is `body`.
 */
export function guardFieldErrors(
  errors: readonly GuardedFieldError[],
  columnFields: Readonly<Record<string, string>>,
  childrenField = "body",
): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const { field, message } of errors) {
    const [head, column] = field.split(".");
    const requestField =
      (head === "values" || head === "changes") && column !== undefined
        ? (columnFields[column] ?? "body")
        : head === "children" || head === "references"
          ? childrenField
          : "body";
    addFieldError(fieldErrors, requestField, message);
  }
  return fieldErrors;
}

/**
 * Maps a failed guarded write. `conditionOutcome` decides each root
 * condition the command sends; a hidden project (`actor_sees_project`) is
 * always 404 and an unexpected condition throws (a programming error, 503).
 */
export function planGuardFailure(
  result: GuardedMutationFailure,
  conditionOutcome: Partial<Record<GuardedRootConditionKind, PlanFailure>>,
  fieldErrors: (errors: readonly GuardedFieldError[]) => FieldErrors,
): PlanFailure {
  switch (result.code) {
    case "VALIDATION_FAILED":
      return invalid(fieldErrors(result.fieldErrors));
    case "FORBIDDEN":
    case "NOT_FOUND":
      return { ok: false, code: result.code };
    case "VERSION_CONFLICT":
      return VERSION_CONFLICT;
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
        reason: result.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "PRECONDITION_FAILED": {
      if (result.condition === "actor_sees_project") {
        return NOT_FOUND;
      }
      const mapped = conditionOutcome[result.condition];
      if (mapped === undefined) {
        throw new Error(`project-plan command got unexpected root condition ${result.condition}`);
      }
      return mapped;
    }
  }
}
