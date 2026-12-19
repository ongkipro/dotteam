import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// Guarded D1 mutation (TASK-006, docs/spec/06 §State and consistency,
// docs/spec/10 §D1 design and limits). One D1 `batch()` per mutation:
//
// 1. A conditional UPDATE bumps `version`, stamps a fresh per-request
//    `last_mutation_id` and only matches when the row is at the expected version
//    and the actor still has an active `member` row (`member.user_id = actorId`).
// 2. The audit, receipt and outbox inserts are `INSERT … SELECT … FROM <row>
//    WHERE id = ? AND last_mutation_id = ?`, so they only produce rows when step
//    1 changed this row in this batch. A zero-row UPDATE (stale version,
//    concurrent writer, revoked actor) therefore writes nothing anywhere, even
//    when a concurrent writer already moved the row to `expected + 1`.
// 3. A unique-index violation (actor, idempotency key) aborts the whole batch,
//    because D1 runs a batch as one SQLite transaction.
//
// No triggers or RAISE(ABORT) are used.

/**
 * Versioned tables the guard may mutate and the columns a command may set.
 * SQL identifiers come only from this allowlist, never from caller input.
 * Every table listed here must have `id`, `version`, `last_mutation_id` and
 * `updated_at` columns.
 */
export const GUARDED_MUTATION_COLUMNS = {
  team: ["name", "name_normalized"],
  project: ["owner_user_id", "needs_owner", "lifecycle"],
  member: ["role", "status"],
} as const satisfies Record<string, readonly string[]>;

export type GuardedResourceTable = keyof typeof GUARDED_MUTATION_COLUMNS;
export type GuardedMutableColumn<TTable extends GuardedResourceTable> =
  (typeof GUARDED_MUTATION_COLUMNS)[TTable][number];
export type GuardedColumnValue = string | number | null;
export type GuardedMutationChanges<TTable extends GuardedResourceTable> = Partial<
  Record<GuardedMutableColumn<TTable>, GuardedColumnValue>
>;

/** Matches the `audit_event.transport` CHECK constraint. */
export const MUTATION_TRANSPORTS = ["web", "cli", "mcp", "github"] as const;
export type MutationTransport = (typeof MUTATION_TRANSPORTS)[number];

/** DEC-027: same key and payload replays the stored receipt for 24 hours. */
export const IDEMPOTENCY_REPLAY_WINDOW_MODIFIER = "-24 hours";
/** DEC-027: technical mutation receipts are purged after 30 days. */
export const MUTATION_RECEIPT_RETENTION_MODIFIER = "-30 days";

export function isGuardedResourceTable(value: unknown): value is GuardedResourceTable {
  return typeof value === "string" && Object.hasOwn(GUARDED_MUTATION_COLUMNS, value);
}

export function isGuardedMutableColumn<TTable extends GuardedResourceTable>(
  table: TTable,
  column: string,
): column is GuardedMutableColumn<TTable> {
  return (GUARDED_MUTATION_COLUMNS[table] as readonly string[]).includes(column);
}

export interface GuardedMutationBatchInput<TTable extends GuardedResourceTable> {
  /** Fresh per-request id stamped into `last_mutation_id`; never reused. */
  mutationId: string;
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  operation: string;
  payloadDigest: string;
  resourceTable: TTable;
  resourceId: string;
  expectedVersion: number;
  changes: GuardedMutationChanges<TTable>;
  auditPayloadJson: string;
  outboxPayloadJson: string;
}

/** Result stored in `mutation_receipt.result_json` and returned on replay. */
export interface StoredMutationResult {
  mutationId: string;
  resourceType: GuardedResourceTable;
  resourceId: string;
  version: number;
}

export type GuardedMutationBatchOutcome =
  | { applied: true; result: StoredMutationResult }
  | { applied: false; reason: "guard_rejected" | "idempotency_key_taken" };

export interface StoredMutationReceipt {
  payloadDigest: string;
  withinReplayWindow: boolean;
  result: StoredMutationResult;
}

export interface GuardedMutationState {
  /** The actor's `member.status`; `null` when the actor has no membership. */
  actorStatus: string | null;
  /** `null` when the resource row does not exist. */
  resourceVersion: number | null;
  receipt: StoredMutationReceipt | null;
}

// Statement order inside the batch; the receipt read-back is last.
const UPDATE_INDEX = 0;
const DEPENDENT_INSERT_INDEXES = [1, 2, 3] as const;
const RECEIPT_READ_INDEX = 4;

const ACTOR_IDEMPOTENCY_UNIQUE_VIOLATION =
  /UNIQUE constraint failed: mutation_receipt\.actor_id, mutation_receipt\.idempotency_key/;

/**
 * Builds the five statements of one guarded mutation: conditional UPDATE,
 * gated audit/receipt/outbox inserts and a read-back of the stored receipt.
 * Building does not touch D1; pass the result to `executeGuardedMutationBatch`.
 */
export function buildGuardedMutationBatch<TTable extends GuardedResourceTable>(
  d1: D1Database,
  input: GuardedMutationBatchInput<TTable>,
): D1PreparedStatement[] {
  const table = input.resourceTable;
  if (!isGuardedResourceTable(table)) {
    throw new TypeError(`table ${String(table)} is not a guarded resource table`);
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new RangeError(`expectedVersion must be an integer >= 1, got ${input.expectedVersion}`);
  }
  const columns = Object.keys(input.changes).filter(
    (column) => input.changes[column as GuardedMutableColumn<TTable>] !== undefined,
  );
  if (columns.length === 0) {
    throw new TypeError("a guarded mutation needs at least one changed column");
  }
  for (const column of columns) {
    if (!isGuardedMutableColumn(table, column)) {
      throw new TypeError(`column ${column} is not mutable on ${table}`);
    }
  }
  const values = columns.map(
    (column) => input.changes[column as GuardedMutableColumn<TTable>] ?? null,
  );
  const assignments = columns.map((column) => `${column} = ?`).join(", ");
  // Gate shared by every dependent insert: only the row this batch stamped.
  const stampedRow = `FROM ${table} WHERE id = ? AND last_mutation_id = ?`;
  const stampedRowParams = [input.resourceId, input.mutationId];

  const update = d1
    .prepare(
      `UPDATE ${table}
       SET ${assignments}, version = version + 1, last_mutation_id = ?, updated_at = ${UTC_ISO_NOW_SQL_TEXT}
       WHERE id = ? AND version = ?
         AND EXISTS (SELECT 1 FROM member WHERE user_id = ? AND status = 'active')`,
    )
    .bind(...values, input.mutationId, input.resourceId, input.expectedVersion, input.actorId);

  const audit = d1
    .prepare(
      `INSERT INTO audit_event
         (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
       SELECT ?, ?, ?, ?, ?, id, version, last_mutation_id, ? ${stampedRow}`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorId,
      input.transport,
      input.operation,
      table,
      input.auditPayloadJson,
      ...stampedRowParams,
    );

  const receipt = d1
    .prepare(
      `INSERT INTO mutation_receipt
         (id, actor_id, idempotency_key, operation, payload_digest, mutation_id, resource_type, resource_id, resource_version, result_json)
       SELECT ?, ?, ?, ?, ?, last_mutation_id, ?, id, version,
         json_object('mutationId', last_mutation_id, 'resourceType', ?, 'resourceId', id, 'version', version)
       ${stampedRow}`,
    )
    .bind(
      crypto.randomUUID(),
      input.actorId,
      input.idempotencyKey,
      input.operation,
      input.payloadDigest,
      table,
      table,
      ...stampedRowParams,
    );

  const outbox = d1
    .prepare(
      `INSERT INTO outbox_event
         (id, mutation_id, event_type, resource_type, resource_id, resource_version, payload_json)
       SELECT ?, last_mutation_id, ?, ?, id, version, ? ${stampedRow}`,
    )
    .bind(crypto.randomUUID(), input.operation, table, input.outboxPayloadJson, ...stampedRowParams);

  const receiptReadBack = d1
    .prepare("SELECT result_json FROM mutation_receipt WHERE mutation_id = ?")
    .bind(input.mutationId);

  return [update, audit, receipt, outbox, receiptReadBack];
}

/**
 * Runs one guarded mutation batch. `applied: false` means nothing was written:
 * either the UPDATE guard matched zero rows, or the (actor, idempotency key)
 * unique index rejected the receipt and D1 rolled the whole batch back.
 */
export async function executeGuardedMutationBatch(
  d1: D1Database,
  statements: D1PreparedStatement[],
): Promise<GuardedMutationBatchOutcome> {
  let results: D1Result[];
  try {
    results = await d1.batch(statements);
  } catch (error) {
    if (error instanceof Error && ACTOR_IDEMPOTENCY_UNIQUE_VIOLATION.test(error.message)) {
      return { applied: false, reason: "idempotency_key_taken" };
    }
    throw error;
  }

  const updatedRows = results[UPDATE_INDEX]?.meta.changes;
  const insertedRows = DEPENDENT_INSERT_INDEXES.map((index) => results[index]?.meta.changes);
  if (updatedRows === 0) {
    if (insertedRows.some((changes) => changes !== 0)) {
      throw new Error("guarded mutation invariant broken: dependent rows written without an update");
    }
    return { applied: false, reason: "guard_rejected" };
  }
  if (updatedRows !== 1 || insertedRows.some((changes) => changes !== 1)) {
    throw new Error(
      `guarded mutation invariant broken: update changed ${updatedRows} rows, inserts changed ${insertedRows.join("/")}`,
    );
  }
  const [stored] = (results[RECEIPT_READ_INDEX]?.results ?? []) as { result_json: string }[];
  if (stored === undefined) {
    throw new Error("guarded mutation invariant broken: committed receipt not readable");
  }
  return { applied: true, result: parseStoredMutationResult(stored.result_json) };
}

/**
 * Reads, in one consistent batch, what the orchestration needs to decide a
 * command: actor status, current resource version and the stored receipt for
 * (actor, idempotency key) with its 24-hour replay-window flag.
 */
export async function readGuardedMutationState(
  d1: D1Database,
  query: {
    actorId: string;
    resourceTable: GuardedResourceTable;
    resourceId: string;
    idempotencyKey: string;
  },
): Promise<GuardedMutationState> {
  if (!isGuardedResourceTable(query.resourceTable)) {
    throw new TypeError(`table ${String(query.resourceTable)} is not a guarded resource table`);
  }
  const [actorRows, resourceRows, receiptRows] = await d1.batch([
    d1.prepare("SELECT status FROM member WHERE user_id = ?").bind(query.actorId),
    d1.prepare(`SELECT version FROM ${query.resourceTable} WHERE id = ?`).bind(query.resourceId),
    d1
      .prepare(
        `SELECT payload_digest, result_json,
           created_at >= strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?) AS within_replay_window
         FROM mutation_receipt WHERE actor_id = ? AND idempotency_key = ?`,
      )
      .bind(IDEMPOTENCY_REPLAY_WINDOW_MODIFIER, query.actorId, query.idempotencyKey),
  ]);

  const [actor] = (actorRows?.results ?? []) as { status: string }[];
  const [resource] = (resourceRows?.results ?? []) as { version: number }[];
  const [receipt] = (receiptRows?.results ?? []) as {
    payload_digest: string;
    result_json: string;
    within_replay_window: number;
  }[];

  return {
    actorStatus: actor?.status ?? null,
    resourceVersion: resource?.version ?? null,
    receipt:
      receipt === undefined
        ? null
        : {
            payloadDigest: receipt.payload_digest,
            withinReplayWindow: receipt.within_replay_window === 1,
            result: parseStoredMutationResult(receipt.result_json),
          },
  };
}

/**
 * DEC-027 scheduled cleanup: deletes technical mutation receipts older than 30
 * days. Audit events, outbox rows and domain rows are never touched.
 * Returns the number of deleted receipts.
 */
export async function purgeExpiredMutationReceipts(d1: D1Database): Promise<number> {
  const result = await d1
    .prepare(
      `DELETE FROM mutation_receipt WHERE created_at < strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?)`,
    )
    .bind(MUTATION_RECEIPT_RETENTION_MODIFIER)
    .run();
  return result.meta.changes;
}

/**
 * Parses `mutation_receipt.result_json`. Asserts `version >= 1` in code
 * because `mutation_receipt.resource_version` has no CHECK constraint.
 */
export function parseStoredMutationResult(json: string): StoredMutationResult {
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null) {
    throw new TypeError("stored mutation result is not an object");
  }
  const { mutationId, resourceType, resourceId, version } = value as Record<string, unknown>;
  if (
    typeof mutationId !== "string" ||
    !isGuardedResourceTable(resourceType) ||
    typeof resourceId !== "string" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    throw new TypeError("stored mutation result is malformed or has a version below 1");
  }
  return { mutationId, resourceType, resourceId, version };
}
