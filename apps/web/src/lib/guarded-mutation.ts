import {
  GUARDED_MUTATION_COLUMNS,
  MUTATION_TRANSPORTS,
  buildGuardedMutationBatch,
  executeGuardedMutationBatch,
  isGuardedMutableColumn,
  isGuardedResourceTable,
  readGuardedMutationState,
  type GuardedMutationChanges,
  type GuardedResourceTable,
  type MutationTransport,
  type StoredMutationReceipt,
  type StoredMutationResult,
} from "../db/guarded-mutation-batch";
import { canonicalJson, sha256PayloadDigest } from "./payload-digest";

// Orchestration of one guarded mutation (TASK-006): validate, digest, check the
// actor and the idempotency receipt, then run the single guarded D1 batch and
// classify a rejected batch. Error codes follow docs/spec/07 §Concurrency,
// retries and jobs.

export type GuardedMutationErrorCode =
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT";

export interface GuardedMutationCommand<TTable extends GuardedResourceTable> {
  /** `user.id` of the acting user; only an active `member` row may write. */
  actorId: string;
  transport: MutationTransport;
  /** Caller-created, non-secret operation key, reused on every retry. */
  idempotencyKey: string;
  /** Domain operation name, stored as audit action and outbox event type. */
  operation: string;
  resourceTable: TTable;
  resourceId: string;
  expectedVersion: number;
  changes: GuardedMutationChanges<TTable>;
}

export interface GuardedMutationSuccess {
  ok: true;
  /** `true` when an earlier committed receipt was returned and nothing was written. */
  replayed: boolean;
  result: StoredMutationResult;
}

export type GuardedMutationFailure =
  | { ok: false; code: "VALIDATION_FAILED"; field: string; message: string }
  | { ok: false; code: "FORBIDDEN" }
  | { ok: false; code: "NOT_FOUND" }
  | { ok: false; code: "VERSION_CONFLICT"; currentVersion: number }
  | {
      ok: false;
      code: "IDEMPOTENCY_CONFLICT";
      /** `payload_mismatch`: same key, different payload. `replay_window_expired`: key older than 24 h. */
      reason: "payload_mismatch" | "replay_window_expired";
    };

export type GuardedMutationResult = GuardedMutationSuccess | GuardedMutationFailure;

/**
 * A command after validation and the receipt/actor pre-check: either already
 * decided (`resolved`) or ready to run its single guarded batch (`ready`).
 */
export type PreparedGuardedMutation =
  | { status: "resolved"; result: GuardedMutationResult }
  | { status: "ready"; commit: () => Promise<GuardedMutationResult> };

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_IDENTIFIER_LENGTH = 128;

/** Validates, pre-checks and commits one guarded mutation. */
export async function runGuardedMutation<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedMutationCommand<TTable>,
): Promise<GuardedMutationResult> {
  const prepared = await prepareGuardedMutation(d1, command);
  return prepared.status === "resolved" ? prepared.result : prepared.commit();
}

/**
 * Validates the command, computes its payload digest and reads actor status and
 * any stored receipt. Exposed separately from `runGuardedMutation` so callers
 * and tests can observe the window between the pre-check and the batch, where
 * concurrent writers race; the batch guard alone decides that race.
 */
export async function prepareGuardedMutation<TTable extends GuardedResourceTable>(
  d1: D1Database,
  command: GuardedMutationCommand<TTable>,
): Promise<PreparedGuardedMutation> {
  const invalid = validateGuardedMutationCommand(command);
  if (invalid !== null) {
    return { status: "resolved", result: invalid };
  }

  const payloadDigest = await sha256PayloadDigest({
    operation: command.operation,
    resourceType: command.resourceTable,
    resourceId: command.resourceId,
    expectedVersion: command.expectedVersion,
    changes: command.changes,
  });
  const stateQuery = {
    actorId: command.actorId,
    resourceTable: command.resourceTable,
    resourceId: command.resourceId,
    idempotencyKey: command.idempotencyKey,
  };

  const state = await readGuardedMutationState(d1, stateQuery);
  if (state.actorStatus !== "active") {
    return { status: "resolved", result: { ok: false, code: "FORBIDDEN" } };
  }
  if (state.receipt !== null) {
    return { status: "resolved", result: resolveStoredReceipt(state.receipt, payloadDigest) };
  }

  const commit = async (): Promise<GuardedMutationResult> => {
    const statements = buildGuardedMutationBatch(d1, {
      mutationId: crypto.randomUUID(),
      actorId: command.actorId,
      transport: command.transport,
      idempotencyKey: command.idempotencyKey,
      operation: command.operation,
      payloadDigest,
      resourceTable: command.resourceTable,
      resourceId: command.resourceId,
      expectedVersion: command.expectedVersion,
      changes: command.changes,
      auditPayloadJson: canonicalJson({
        expectedVersion: command.expectedVersion,
        changes: command.changes,
      }),
      outboxPayloadJson: canonicalJson({ changes: command.changes }),
    });
    const outcome = await executeGuardedMutationBatch(d1, statements);
    if (outcome.applied) {
      return { ok: true, replayed: false, result: outcome.result };
    }

    // Nothing was written. Re-read to explain why; a concurrent request with
    // the same key may have committed the receipt this batch lost to.
    const after = await readGuardedMutationState(d1, stateQuery);
    if (after.actorStatus !== "active") {
      return { ok: false, code: "FORBIDDEN" };
    }
    if (after.receipt !== null) {
      return resolveStoredReceipt(after.receipt, payloadDigest);
    }
    if (after.resourceVersion === null) {
      return { ok: false, code: "NOT_FOUND" };
    }
    return { ok: false, code: "VERSION_CONFLICT", currentVersion: after.resourceVersion };
  };

  return { status: "ready", commit };
}

function resolveStoredReceipt(
  receipt: StoredMutationReceipt,
  payloadDigest: string,
): GuardedMutationResult {
  if (!receipt.withinReplayWindow) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "replay_window_expired" };
  }
  if (receipt.payloadDigest !== payloadDigest) {
    return { ok: false, code: "IDEMPOTENCY_CONFLICT", reason: "payload_mismatch" };
  }
  return { ok: true, replayed: true, result: receipt.result };
}

function validateGuardedMutationCommand<TTable extends GuardedResourceTable>(
  command: GuardedMutationCommand<TTable>,
): GuardedMutationFailure | null {
  const failure = (field: string, message: string): GuardedMutationFailure => ({
    ok: false,
    code: "VALIDATION_FAILED",
    field,
    message,
  });

  if (!isBoundedIdentifier(command.actorId)) {
    return failure("actorId", `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  if (!(MUTATION_TRANSPORTS as readonly unknown[]).includes(command.transport)) {
    return failure("transport", `must be one of ${MUTATION_TRANSPORTS.join(", ")}`);
  }
  if (typeof command.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(command.idempotencyKey)) {
    return failure("idempotencyKey", "must be 1-128 characters of A-Z, a-z, 0-9, '.', '_', ':' or '-'");
  }
  if (!isBoundedIdentifier(command.operation)) {
    return failure("operation", `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  if (!isGuardedResourceTable(command.resourceTable)) {
    return failure("resourceTable", `must be one of ${Object.keys(GUARDED_MUTATION_COLUMNS).join(", ")}`);
  }
  if (!isBoundedIdentifier(command.resourceId)) {
    return failure("resourceId", `must be a non-empty string of at most ${MAX_IDENTIFIER_LENGTH} characters`);
  }
  if (!Number.isSafeInteger(command.expectedVersion) || command.expectedVersion < 1) {
    return failure("expectedVersion", "must be an integer >= 1");
  }
  if (typeof command.changes !== "object" || command.changes === null || Array.isArray(command.changes)) {
    return failure("changes", "must be an object");
  }
  const entries = Object.entries(command.changes).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return failure("changes", "must change at least one column");
  }
  for (const [column, value] of entries) {
    if (!isGuardedMutableColumn(command.resourceTable, column)) {
      return failure(`changes.${column}`, `is not a mutable column of ${command.resourceTable}`);
    }
    const isColumnValue =
      value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
    if (!isColumnValue) {
      return failure(`changes.${column}`, "must be a string, a finite number or null");
    }
  }
  return null;
}

function isBoundedIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH;
}
