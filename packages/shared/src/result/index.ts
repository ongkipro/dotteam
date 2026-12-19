// Domain outcome shared by every pure rule. Error codes match the API error
// table in docs/spec/07 (`403 FORBIDDEN`, `422 VALIDATION_FAILED` /
// `TRANSITION_REJECTED`) so Web, CLI and MCP map one outcome the same way.

export type DomainErrorCode = "FORBIDDEN" | "VALIDATION_FAILED" | "TRANSITION_REJECTED";

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
}

export type DomainResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DomainError };

export function ok<T>(value: T): DomainResult<T> {
  return { ok: true, value };
}

export function fail<T = never>(code: DomainErrorCode, message: string): DomainResult<T> {
  return { ok: false, error: { code, message } };
}

export function forbidden<T = never>(message: string): DomainResult<T> {
  return fail("FORBIDDEN", message);
}

export function validationFailed<T = never>(message: string): DomainResult<T> {
  return fail("VALIDATION_FAILED", message);
}

export function transitionRejected<T = never>(message: string): DomainResult<T> {
  return fail("TRANSITION_REJECTED", message);
}

/** A mandatory audit reason is a string with at least one non-whitespace character. */
export function isNonEmptyReason(reason: string | null | undefined): reason is string {
  return typeof reason === "string" && reason.trim().length > 0;
}
