import { assertWithinD1BoundParameterLimit } from "./bound-parameters";
import {
  MAX_CHILD_STATEMENTS,
  MAX_IDENTIFIER_LENGTH,
  guardedChildTableSpec,
  guardedCreateRequiresOwner,
  guardedTableSpec,
  isGuardedResourceTable,
  quoteIdentifier,
  validateGuardedActorBinding,
  validateGuardedCompanion,
  validateGuardedCreate,
  validateGuardedStateVersion,
  validateGuardedUpdate,
  type GuardedChildStatement,
  type GuardedColumnValue,
  type GuardedCreateValues,
  type GuardedDerivedColumn,
  type GuardedFieldError,
  type GuardedMutationChanges,
  type GuardedResourceTable,
} from "./guarded-columns";
import {
  orderGuardedRootConditions,
  renderGuardedRootCondition,
  validateCompositeStepRootConditions,
  validateGuardedRootConditions,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "./guarded-root-conditions";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "./utc-timestamp";

// Guarded D1 mutation (TASK-006, TASK-036; docs/spec/06 §State and consistency,
// docs/spec/10 §D1 design and limits). One D1 `batch()` per mutation; D1 runs
// a batch as one SQLite transaction and a failing statement rolls all of it
// back.
//
// 1. The root statement (conditional UPDATE, or INSERT … SELECT for a create)
//    stamps a fresh per-request `last_mutation_id` and only matches when the
//    row is at the expected version (update), the actor still has an active
//    `member` row (`member.user_id = actorId`) and no receipt exists yet for
//    (actor, idempotency key). A create binds the creator column from the
//    actor id and, when it sets an owner-only flag to 1, requires that active
//    member row to have `role = 'owner'`. A create may also carry allowlisted
//    root conditions (`guarded-root-conditions.ts`) ANDed into the same WHERE,
//    so a fact checked before the batch (an eligible owner, the actor's
//    teams) is checked again inside the transaction that writes. A single
//    update may carry allowlisted update conditions the same way (an active
//    member to add, a removal that keeps project owners in a participating
//    team, an eligible new project owner), and a composite step allowlisted
//    composite-step conditions (TASK-051: a member owns no unlisted open
//    project, a transferred project's new owner is eligible).
// 2. Child inserts, audit, receipt and outbox are `INSERT … SELECT … FROM
//    <root> WHERE id = ? AND last_mutation_id = ?`; a child insert reads its
//    parent key, project and version from that stamped root row and binds its
//    id and actor itself (TASK-057 derived columns). Child deletes carry the
//    same `EXISTS` gate (or, for a child keyed by another root column such as
//    `member.user_id`, read that key from the stamped root row), so a
//    zero-row root statement (stale version, concurrent writer, revoked
//    actor, used key, false condition) writes nothing anywhere. A `set` child
//    (TASK-188) is one fixed set-based insert behind the same gate; it may
//    write any number of rows, so its count is not checked.
// 3. A composite runs several root UPDATEs under one mutation id. Its receipt
//    insert is the sentinel: `result_json` (NOT NULL) is `CASE WHEN <rows
//    stamped with this mutation id> = <step count> THEN ? END`, so one stale
//    step makes the receipt NULL, the constraint fails and nothing commits.
//    A create may carry one companion update of another row (TASK-136): the
//    companion runs after the created row and its children, also requires that
//    row stamped with this mutation id, and the sentinel counts both rows.
// 4. The unique (actor, idempotency key) index stays as a backstop: a
//    violation aborts the whole batch and is detected through `error.cause`.
//
// No triggers or RAISE(ABORT) are used.

/** Matches the `audit_event.transport` CHECK constraint. */
export const MUTATION_TRANSPORTS = ["web", "cli", "mcp", "github"] as const;
export type MutationTransport = (typeof MUTATION_TRANSPORTS)[number];

/** DEC-027: same key and payload replays the stored receipt for 24 hours. */
export const IDEMPOTENCY_REPLAY_WINDOW_MODIFIER = "-24 hours";
/** DEC-027: technical mutation receipts are purged after 30 days. */
export const MUTATION_RECEIPT_RETENTION_MODIFIER = "-30 days";

/**
 * Upper bound of composite steps. A step costs three statements (update,
 * audit, outbox) plus its children, and one bound parameter in the sentinel,
 * so 50 steps plus `MAX_CHILD_STATEMENTS` stay far below the D1 per-invocation
 * query limit and the 100-bound-parameter statement limit.
 */
export const MAX_COMPOSITE_STEPS = 50;

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Lowercase 8-4-4-4-12 hex, the shape `crypto.randomUUID()` returns. */
export function isUuidShaped(value: unknown): value is string {
  return typeof value === "string" && UUID_SHAPE.test(value);
}

export interface GuardedMutationIdentity {
  /** Fresh UUID-shaped per-request id stamped into `last_mutation_id`; never reused. */
  mutationId: string;
  actorId: string;
  transport: MutationTransport;
  idempotencyKey: string;
  operation: string;
  payloadDigest: string;
}

export interface GuardedUpdateStep<TTable extends GuardedResourceTable> {
  resourceTable: TTable;
  resourceId: string;
  expectedVersion: number;
  changes: GuardedMutationChanges<TTable>;
  children?: readonly GuardedChildStatement<TTable>[];
  /**
   * Extra conditions the root UPDATE must satisfy, rendered against this
   * row's id; update-shape kinds on a single update, composite-step kinds on
   * a composite step.
   */
  rootConditions?: readonly GuardedRootCondition[];
  auditPayloadJson: string;
  outboxPayloadJson: string;
}

export type AnyGuardedUpdateStep = {
  [TTable in GuardedResourceTable]: GuardedUpdateStep<TTable>;
}[GuardedResourceTable];

export type GuardedMutationBatchInput = GuardedMutationIdentity & AnyGuardedUpdateStep;

export interface GuardedCreateBatchInput<TTable extends GuardedResourceTable>
  extends GuardedMutationIdentity {
  resourceTable: TTable;
  /** Id of the new root row. */
  resourceId: string;
  values: GuardedCreateValues<TTable>;
  children?: readonly GuardedChildStatement<TTable>[];
  /** Extra conditions the root INSERT must satisfy; rendered and bound by the guard. */
  rootConditions?: readonly GuardedRootCondition[];
  /** One update of another row in the same batch, with the created id already in its changes. */
  companion?: AnyGuardedUpdateStep;
  auditPayloadJson: string;
  outboxPayloadJson: string;
}

export interface GuardedCompositeBatchInput extends GuardedMutationIdentity {
  steps: readonly AnyGuardedUpdateStep[];
}

export interface StoredMutationStepResult {
  resourceType: GuardedResourceTable;
  resourceId: string;
  version: number;
}

/**
 * Result stored in `mutation_receipt.result_json` and returned on replay. The
 * top-level resource is the created or updated row (the first step of a
 * composite); `steps` lists every row of a composite.
 */
export interface StoredMutationResult extends StoredMutationStepResult {
  mutationId: string;
  steps?: StoredMutationStepResult[];
}

/** A constraint error that aborted a batch, parsed from the SQLite message. */
export type D1ConstraintViolation =
  | { kind: "unique"; columns: string[] }
  | { kind: "foreign_key" }
  | { kind: "check"; name: string }
  | { kind: "not_null"; column: string };

export type GuardedMutationBatchOutcome =
  | { applied: true; result: StoredMutationResult }
  | { applied: false; reason: "guard_rejected" | "idempotency_key_taken" }
  | { applied: false; reason: "constraint_violated"; constraint: D1ConstraintViolation };

/** Statements of one guarded batch plus the indexes the executor checks. */
export interface GuardedMutationPlan {
  statements: D1PreparedStatement[];
  /** Root UPDATE or INSERT of every step, in step order. */
  rootIndexes: readonly number[];
  /** Inserts that write exactly one row when the roots applied, none otherwise. */
  dependentInsertIndexes: readonly number[];
  receiptReadIndex: number;
  /** `true` when the receipt insert is the composite NOT NULL sentinel. */
  sentinelReceipt: boolean;
}

export interface StoredMutationReceipt {
  payloadDigest: string;
  withinReplayWindow: boolean;
  /** `null` when the stored result cannot be read (for example a retired resource type). */
  result: StoredMutationResult | null;
}

export interface GuardedMutationState {
  /** The actor's `member.status`; `null` when the actor has no membership. */
  actorStatus: string | null;
  /** The actor's `member.role`; `null` when the actor has no membership. */
  actorRole: string | null;
  /** Current `version` per queried resource; `null` when the row does not exist. */
  resourceVersions: (number | null)[];
  /** Whether each queried root condition holds now, in query order. */
  rootConditionsHold: boolean[];
  /** Whether each queried composite-step condition holds now, in query order. */
  stepRootConditionsHold: boolean[];
  receipt: StoredMutationReceipt | null;
}

export interface GuardedResourceRef {
  resourceTable: GuardedResourceTable;
  resourceId: string;
}

/**
 * A composite-step condition with the step row it is rendered against: its
 * table and id, so a project, task or milestone condition (TASK-078) resolves
 * that row's project or task exactly as the step's root UPDATE does.
 */
export interface GuardedStepRootCondition {
  resourceTable: GuardedResourceTable;
  resourceId: string;
  /** The columns the step sets, for a condition about a new value. */
  changes?: Readonly<Record<string, unknown>>;
  condition: GuardedRootCondition;
}

// Shared root predicate: actor is an active member (an active `owner` when
// `requireOwner`) and the key is unused.
function rootGuardSql(requireOwner: boolean): string {
  const role = requireOwner ? ` AND "role" = 'owner'` : "";
  return `EXISTS (SELECT 1 FROM "member" WHERE "user_id" = ? AND "status" = 'active'${role})
         AND NOT EXISTS (SELECT 1 FROM "mutation_receipt" WHERE "actor_id" = ? AND "idempotency_key" = ?)`;
}

function rootGuardParams(identity: GuardedMutationIdentity): string[] {
  return [identity.actorId, identity.actorId, identity.idempotencyKey];
}

function prepareBound(d1: D1Database, sql: string, params: readonly unknown[]): D1PreparedStatement {
  assertWithinD1BoundParameterLimit(params.length);
  return d1.prepare(sql).bind(...params);
}

class PlanBuilder {
  readonly statements: D1PreparedStatement[] = [];
  readonly rootIndexes: number[] = [];
  readonly dependentInsertIndexes: number[] = [];

  add(statement: D1PreparedStatement, role: "root" | "dependent_insert" | "other"): void {
    if (role === "root") {
      this.rootIndexes.push(this.statements.length);
    } else if (role === "dependent_insert") {
      this.dependentInsertIndexes.push(this.statements.length);
    }
    this.statements.push(statement);
  }

  finish(d1: D1Database, mutationId: string, sentinelReceipt: boolean): GuardedMutationPlan {
    const receiptReadIndex = this.statements.length;
    this.statements.push(
      prepareBound(d1, `SELECT "result_json" FROM "mutation_receipt" WHERE "mutation_id" = ?`, [
        mutationId,
      ]),
    );
    return {
      statements: this.statements,
      rootIndexes: this.rootIndexes,
      dependentInsertIndexes: this.dependentInsertIndexes,
      receiptReadIndex,
      sentinelReceipt,
    };
  }
}

function assertIdentity(identity: GuardedMutationIdentity): void {
  if (!isUuidShaped(identity.mutationId)) {
    throw new TypeError("mutationId must be a lowercase UUID-shaped string");
  }
}

function assertFieldErrors(errors: readonly GuardedFieldError[]): void {
  if (errors.length > 0) {
    throw new TypeError(
      `guarded mutation input is invalid: ${errors.map((error) => `${error.field} ${error.message}`).join("; ")}`,
    );
  }
}

function assertResource(table: unknown, resourceId: unknown): asserts table is GuardedResourceTable {
  if (!isGuardedResourceTable(table)) {
    throw new TypeError(`table ${String(table)} is not a guarded resource table`);
  }
  if (typeof resourceId !== "string" || resourceId.length === 0 || resourceId.length > MAX_IDENTIFIER_LENGTH) {
    throw new TypeError(`resourceId must be 1-${MAX_IDENTIFIER_LENGTH} characters`);
  }
}

function assertUpdateStep(step: AnyGuardedUpdateStep, actorId: string): void {
  assertResource(step.resourceTable, step.resourceId);
  if (!Number.isSafeInteger(step.expectedVersion) || step.expectedVersion < 1) {
    throw new RangeError(`expectedVersion must be an integer >= 1, got ${step.expectedVersion}`);
  }
  assertFieldErrors([
    ...validateGuardedUpdate(step.resourceTable, step.changes, step.children),
    ...validateGuardedActorBinding(step.resourceTable, step.changes, step.children, actorId, "changes"),
    ...validateGuardedStateVersion(step.changes, step.expectedVersion),
  ]);
}

/** SQL and bound values of one derived column; `values` holds the row's validated caller values. */
function renderDerivedColumn(
  column: GuardedDerivedColumn,
  actorId: string,
  values: Record<string, GuardedColumnValue | undefined>,
): { sql: string; params: GuardedColumnValue[] } {
  return {
    sql: column.sql,
    params: column.params.map((param) => {
      if (param === "new_id") {
        return crypto.randomUUID();
      }
      if (param === "actor") {
        return actorId;
      }
      return values[param.column] ?? null;
    }),
  };
}

/** Defined entries of `record` in allowlist order; identifiers never come from caller key order. */
function orderedColumns(
  allowed: readonly string[],
  record: Record<string, GuardedColumnValue | undefined>,
): [string, GuardedColumnValue][] {
  return allowed
    .filter((column) => record[column] !== undefined)
    .map((column) => [column, record[column] ?? null]);
}

function stampedRowSql(table: GuardedResourceTable): string {
  return `FROM ${quoteIdentifier(table)} WHERE "id" = ? AND "last_mutation_id" = ?`;
}

function addChildStatements(
  plan: PlanBuilder,
  d1: D1Database,
  table: GuardedResourceTable,
  resourceId: string,
  identity: Pick<GuardedMutationIdentity, "actorId" | "mutationId">,
  children: readonly { kind: string; table: string; values?: object; where?: object }[] | undefined,
): void {
  const { mutationId } = identity;
  // A set-based insert reads what the other children wrote (the mentions).
  const ordered = [
    ...(children ?? []).filter((child) => child.kind !== "set"),
    ...(children ?? []).filter((child) => child.kind === "set"),
  ];
  for (const child of ordered) {
    const spec = guardedChildTableSpec(table, child.table);
    if (spec === null) {
      throw new TypeError(`${child.table} is not a child table of ${table}`);
    }
    const childTable = quoteIdentifier(child.table);
    const parentColumn = spec.parentColumn === null ? null : quoteIdentifier(spec.parentColumn);
    if ((child.kind === "update") !== (spec.fixedUpdate !== undefined)) {
      throw new TypeError(`${child.table} rows of ${table} ${spec.fixedUpdate ? "can only be updated" : "cannot be updated"}`);
    }
    if ((child.kind === "set") !== (spec.setInsert !== undefined)) {
      throw new TypeError(`${child.table} rows of ${table} ${spec.setInsert ? "can only be written as a set" : "cannot be written as a set"}`);
    }
    if (child.kind === "insert" && spec.deleteOnly === true) {
      throw new TypeError(`${child.table} rows of ${table} can only be deleted`);
    }
    if (child.kind !== "insert" && spec.insertOnly === true) {
      throw new TypeError(`${child.table} rows of ${table} can only be inserted`);
    }
    if (spec.fixedUpdate !== undefined) {
      // One set-based statement over fixed SQL. The parent key is read from the
      // stamped root row, so a rejected root guard updates nothing.
      const set = Object.entries(spec.fixedUpdate.set).map(
        ([column, derivedColumn]) => [column, renderDerivedColumn(derivedColumn, identity.actorId, {})] as const,
      );
      const versioned = spec.fixedUpdate.unversioned !== true;
      const assignments = [
        ...set.map(([column, rendered]) => `${quoteIdentifier(column)} = ${rendered.sql}`),
        ...(versioned
          ? [`"version" = "version" + 1`, `"last_mutation_id" = ?`, `"updated_at" = ${UTC_ISO_NOW_SQL_TEXT}`]
          : []),
      ];
      plan.add(
        prepareBound(
          d1,
          `UPDATE ${childTable}
           SET ${assignments.join(", ")}
           WHERE ${quoteIdentifier(spec.parentColumn ?? "")} IN (SELECT ${quoteIdentifier(spec.rootKeyColumn ?? "id")} ${stampedRowSql(table)})
             AND ${spec.fixedUpdate.where}`,
          [...set.flatMap(([, rendered]) => rendered.params), ...(versioned ? [mutationId] : []), resourceId, mutationId],
        ),
        "other",
      );
    } else if (spec.setInsert !== undefined) {
      const { values, joins = "", where, onConflict } = spec.setInsert;
      plan.add(
        prepareBound(
          d1,
          `INSERT INTO ${childTable} (${Object.keys(values).map(quoteIdentifier).join(", ")})
           SELECT ${Object.values(values).join(", ")}
           FROM ${quoteIdentifier(table)} AS "root" ${joins}
           WHERE "root"."id" = ? AND "root"."last_mutation_id" = ?${where === undefined ? "" : `
             AND ${where}`}${onConflict === undefined ? "" : `
           ON CONFLICT ${onConflict}`}`,
          [resourceId, mutationId],
        ),
        "other",
      );
    } else if (child.kind === "insert") {
      // Parent key, derived columns and scoped references are read from the
      // stamped root row `"root"`; caller values are bound parameters only.
      const values = (child.values ?? {}) as Record<string, GuardedColumnValue | undefined>;
      const columns = Object.keys(spec.columns);
      const derived = Object.entries(spec.derivedColumns ?? {}).map(
        ([column, derivedColumn]) => [column, renderDerivedColumn(derivedColumn, identity.actorId, values)] as const,
      );
      const scoped = spec.scopedInsertColumns ?? {};
      const callerSql = columns.map((column) => (Object.hasOwn(scoped, column) ? scoped[column] : "?"));
      // A child without a parent column has every reference scoped to the root.
      const rootKey = parentColumn === null ? [] : [`"root".${quoteIdentifier(spec.rootKeyColumn ?? "id")}`];
      const insertColumns = [
        ...(parentColumn === null ? [] : [parentColumn]),
        ...[...columns, ...derived.map(([column]) => column)].map(quoteIdentifier),
      ];
      plan.add(
        prepareBound(
          d1,
          `INSERT INTO ${childTable} (${insertColumns.join(", ")})
           SELECT ${[...rootKey, ...callerSql, ...derived.map(([, rendered]) => rendered.sql)].join(", ")}
           FROM ${quoteIdentifier(table)} AS "root" WHERE "root"."id" = ? AND "root"."last_mutation_id" = ?`,
          [
            ...columns.map((column) => values[column] ?? null),
            ...derived.flatMap(([, rendered]) => rendered.params),
            resourceId,
            mutationId,
          ],
        ),
        "dependent_insert",
      );
    } else if (parentColumn === null) {
      throw new TypeError(`${child.table} rows of ${table} can only be inserted`);
    } else if (spec.rootKeyColumn !== undefined) {
      // The parent key is read from the stamped root row, so an unstamped
      // root (rejected guard) yields no key and the delete matches nothing.
      const where = orderedColumns(
        Object.keys(spec.columns),
        (child.where ?? {}) as Record<string, GuardedColumnValue | undefined>,
      );
      plan.add(
        prepareBound(
          d1,
          `DELETE FROM ${childTable}
           WHERE ${parentColumn} IN (SELECT ${quoteIdentifier(spec.rootKeyColumn)} ${stampedRowSql(table)})${where
             .map(([column]) => `
             AND ${quoteIdentifier(column)} = ?`)
             .join("")}`,
          [resourceId, mutationId, ...where.map(([, value]) => value)],
        ),
        "other",
      );
    } else {
      const where = orderedColumns(
        Object.keys(spec.columns),
        (child.where ?? {}) as Record<string, GuardedColumnValue | undefined>,
      );
      plan.add(
        prepareBound(
          d1,
          `DELETE FROM ${childTable}
           WHERE ${[parentColumn, ...where.map(([column]) => quoteIdentifier(column))].map((column) => `${column} = ?`).join(" AND ")}${spec.deleteWhere === undefined ? "" : `
             AND ${spec.deleteWhere}`}
             AND EXISTS (SELECT 1 ${stampedRowSql(table)})`,
          [resourceId, ...where.map(([, value]) => value), resourceId, mutationId],
        ),
        "other",
      );
    }
  }
}

function auditInsert(
  d1: D1Database,
  identity: GuardedMutationIdentity,
  table: GuardedResourceTable,
  resourceId: string,
  payloadJson: string,
): D1PreparedStatement {
  return prepareBound(
    d1,
    `INSERT INTO "audit_event"
       ("id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json")
     SELECT ?, ?, ?, ?, ?, "id", "version", "last_mutation_id", ? ${stampedRowSql(table)}`,
    [
      crypto.randomUUID(),
      identity.actorId,
      identity.transport,
      identity.operation,
      table,
      payloadJson,
      resourceId,
      identity.mutationId,
    ],
  );
}

function outboxInsert(
  d1: D1Database,
  identity: GuardedMutationIdentity,
  table: GuardedResourceTable,
  resourceId: string,
  payloadJson: string,
): D1PreparedStatement {
  return prepareBound(
    d1,
    `INSERT INTO "outbox_event"
       ("id", "mutation_id", "event_type", "resource_type", "resource_id", "resource_version", "payload_json")
     SELECT ?, "last_mutation_id", ?, ?, "id", "version", ? ${stampedRowSql(table)}`,
    [crypto.randomUUID(), identity.operation, table, payloadJson, resourceId, identity.mutationId],
  );
}

/** Receipt of a single-root mutation, gated on the stamped root row. */
function gatedReceiptInsert(
  d1: D1Database,
  identity: GuardedMutationIdentity,
  table: GuardedResourceTable,
  resourceId: string,
): D1PreparedStatement {
  return prepareBound(
    d1,
    `INSERT INTO "mutation_receipt"
       ("id", "actor_id", "idempotency_key", "operation", "payload_digest", "mutation_id", "resource_type", "resource_id", "resource_version", "result_json")
     SELECT ?, ?, ?, ?, ?, "last_mutation_id", ?, "id", "version",
       json_object('mutationId', "last_mutation_id", 'resourceType', ?, 'resourceId', "id", 'version', "version")
     ${stampedRowSql(table)}`,
    [
      crypto.randomUUID(),
      identity.actorId,
      identity.idempotencyKey,
      identity.operation,
      identity.payloadDigest,
      table,
      table,
      resourceId,
      identity.mutationId,
    ],
  );
}

/**
 * Composite receipt and atomicity sentinel. It is a plain INSERT (never gated):
 * when fewer rows than steps carry this mutation id, `result_json` is NULL, the
 * NOT NULL constraint fails and D1 rolls back every earlier step.
 */
function compositeSentinelReceiptInsert(
  d1: D1Database,
  identity: GuardedMutationIdentity,
  steps: readonly GuardedResourceRef[],
  result: StoredMutationResult,
): D1PreparedStatement {
  const idsByTable = new Map<GuardedResourceTable, string[]>();
  for (const step of steps) {
    idsByTable.set(step.resourceTable, [...(idsByTable.get(step.resourceTable) ?? []), step.resourceId]);
  }
  const counts = [...idsByTable].map(
    ([table, ids]) =>
      `(SELECT COUNT(*) FROM ${quoteIdentifier(table)} WHERE "id" IN (${ids.map(() => "?").join(", ")}) AND "last_mutation_id" = ?)`,
  );
  const countParams = [...idsByTable.values()].flatMap((ids) => [...ids, identity.mutationId]);
  return prepareBound(
    d1,
    `INSERT INTO "mutation_receipt"
       ("id", "actor_id", "idempotency_key", "operation", "payload_digest", "mutation_id", "resource_type", "resource_id", "resource_version", "result_json")
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ${counts.join(" + ")} = ? THEN ? END)`,
    [
      crypto.randomUUID(),
      identity.actorId,
      identity.idempotencyKey,
      identity.operation,
      identity.payloadDigest,
      identity.mutationId,
      result.resourceType,
      result.resourceId,
      result.version,
      ...countParams,
      steps.length,
      JSON.stringify(result),
    ],
  );
}

function rootUpdate(
  d1: D1Database,
  identity: GuardedMutationIdentity,
  step: AnyGuardedUpdateStep,
  rootConditions: readonly GuardedRootCondition[] = [],
  created?: GuardedResourceRef,
): D1PreparedStatement {
  const conditions = orderGuardedRootConditions(rootConditions).map((condition) =>
    renderGuardedRootCondition(condition, identity.actorId, {
      table: step.resourceTable,
      rowId: step.resourceId,
      changes: step.changes,
    }),
  );
  if (created !== undefined) {
    // A refused create leaves no stamped row, so its companion changes nothing either.
    conditions.unshift({
      sql: `EXISTS (SELECT 1 ${stampedRowSql(created.resourceTable)})`,
      params: [created.resourceId, identity.mutationId],
    });
  }
  const spec = guardedTableSpec(step.resourceTable);
  const changes = orderedColumns(
    spec.updateColumns,
    step.changes as Record<string, GuardedColumnValue | undefined>,
  );
  const derived = Object.entries(spec.derivedUpdateColumns ?? {}).map(
    ([column, derivedColumn]) => [column, renderDerivedColumn(derivedColumn, identity.actorId, {})] as const,
  );
  const assignments = [
    ...changes.map(([column]) => `${quoteIdentifier(column)} = ?`),
    ...derived.map(([column, rendered]) => `${quoteIdentifier(column)} = ${rendered.sql}`),
    `"version" = "version" + 1`,
    `"last_mutation_id" = ?`,
    `"updated_at" = ${UTC_ISO_NOW_SQL_TEXT}`,
  ];
  return prepareBound(
    d1,
    `UPDATE ${quoteIdentifier(step.resourceTable)}
     SET ${assignments.join(", ")}
     WHERE "id" = ? AND "version" = ?
       AND ${rootGuardSql(false)}${conditions.map((condition) => `
       AND ${condition.sql}`).join("")}`,
    [
      ...changes.map(([, value]) => value),
      ...derived.flatMap(([, rendered]) => rendered.params),
      identity.mutationId,
      step.resourceId,
      step.expectedVersion,
      ...rootGuardParams(identity),
      ...conditions.flatMap((condition) => condition.params),
    ],
  );
}

function addUpdateStep(
  plan: PlanBuilder,
  d1: D1Database,
  identity: GuardedMutationIdentity,
  step: AnyGuardedUpdateStep,
  rootConditions?: readonly GuardedRootCondition[],
  { children = step.children, created }: { children?: AnyGuardedUpdateStep["children"]; created?: GuardedResourceRef } = {},
): void {
  plan.add(rootUpdate(d1, identity, step, rootConditions, created), "root");
  addChildStatements(plan, d1, step.resourceTable, step.resourceId, identity, children);
  plan.add(auditInsert(d1, identity, step.resourceTable, step.resourceId, step.auditPayloadJson), "dependent_insert");
}

/**
 * Builds one guarded update: conditional UPDATE, gated child statements,
 * audit, receipt and outbox, and a read-back of the stored receipt. Every
 * `rootConditions` entry must also hold, or the root writes nothing. Building
 * does not touch D1; pass the plan to `executeGuardedMutationBatch`.
 */
export function buildGuardedMutationBatch(
  d1: D1Database,
  input: GuardedMutationBatchInput,
): GuardedMutationPlan {
  assertIdentity(input);
  const step: AnyGuardedUpdateStep = input;
  assertUpdateStep(step, input.actorId);
  assertFieldErrors(
    validateGuardedRootConditions(step.resourceTable, input.rootConditions, "rootConditions", "update"),
  );
  const plan = new PlanBuilder();
  addUpdateStep(plan, d1, input, step, input.rootConditions);
  plan.add(gatedReceiptInsert(d1, input, step.resourceTable, step.resourceId), "dependent_insert");
  plan.add(outboxInsert(d1, input, step.resourceTable, step.resourceId, step.outboxPayloadJson), "dependent_insert");
  return plan.finish(d1, input.mutationId, false);
}

/**
 * Builds one guarded create: the root INSERT at version 1 with the stamp and
 * the creator column bound to the actor id (only for an active-member actor,
 * an active `owner` when an owner-only flag is 1, and an unused key), then
 * gated child inserts, audit, receipt and outbox, and the receipt read-back.
 * Every `rootConditions` entry must also hold, or the root writes nothing.
 * A `companion` follows with its own children, audit and outbox; its receipt
 * is the sentinel, so both rows are written or neither.
 */
export function buildGuardedCreateBatch<TTable extends GuardedResourceTable>(
  d1: D1Database,
  input: GuardedCreateBatchInput<TTable>,
): GuardedMutationPlan {
  assertIdentity(input);
  assertResource(input.resourceTable, input.resourceId);
  const table: GuardedResourceTable = input.resourceTable;
  assertFieldErrors([
    ...validateGuardedCreate(table, input.values, input.children),
    ...validateGuardedRootConditions(table, input.rootConditions),
    ...validateGuardedActorBinding(table, input.values, input.children, input.actorId, "values"),
  ]);
  const { companion } = input;
  if (companion !== undefined) {
    assertUpdateStep(companion, input.actorId);
    assertFieldErrors([
      ...validateGuardedCompanion(table, input.values, input.children, companion, input.resourceId),
      ...validateCompositeStepRootConditions(companion.resourceTable, companion.rootConditions, "companion.rootConditions"),
    ]);
  }
  const callerValues = input.values as Record<string, GuardedColumnValue | undefined>;
  const conditions = orderGuardedRootConditions(input.rootConditions).map((condition) =>
    renderGuardedRootCondition(condition, input.actorId, { table, createValues: callerValues }),
  );
  const spec = guardedTableSpec(table);
  const values: [string, GuardedColumnValue][] = orderedColumns(spec.createColumns, callerValues);
  if (spec.createdByColumn !== undefined) {
    values.push([spec.createdByColumn, input.actorId]);
  }
  // A blocker's or comment's project comes from its task or update in SQL.
  const derived = Object.entries(spec.derivedCreateColumns ?? {}).map(
    ([column, derivedColumn]) => [column, renderDerivedColumn(derivedColumn, input.actorId, callerValues)] as const,
  );
  const columns = [
    '"id"',
    ...[...values.map(([column]) => column), ...derived.map(([column]) => column)].map(quoteIdentifier),
    '"version"',
    '"last_mutation_id"',
  ];

  const plan = new PlanBuilder();
  plan.add(
    prepareBound(
      d1,
      `INSERT INTO ${quoteIdentifier(table)} (${columns.join(", ")})
       SELECT ?, ${[...values.map(() => "?"), ...derived.map(([, rendered]) => rendered.sql)].map((sql) => `${sql}, `).join("")}1, ?
       WHERE ${rootGuardSql(guardedCreateRequiresOwner(table, input.values))}${conditions.map((condition) => `
         AND ${condition.sql}`).join("")}`,
      [
        input.resourceId,
        ...values.map(([, value]) => value),
        ...derived.flatMap(([, rendered]) => rendered.params),
        input.mutationId,
        ...rootGuardParams(input),
        ...conditions.flatMap((condition) => condition.params),
      ],
    ),
    "root",
  );
  addChildStatements(plan, d1, table, input.resourceId, input, input.children);
  plan.add(auditInsert(d1, input, table, input.resourceId, input.auditPayloadJson), "dependent_insert");
  const outbox = outboxInsert(d1, input, table, input.resourceId, input.outboxPayloadJson);
  if (companion === undefined) {
    plan.add(gatedReceiptInsert(d1, input, table, input.resourceId), "dependent_insert");
    plan.add(outbox, "dependent_insert");
    return plan.finish(d1, input.mutationId, false);
  }
  const created: GuardedResourceRef = { resourceTable: table, resourceId: input.resourceId };
  plan.add(outbox, "dependent_insert");
  addUpdateStep(plan, d1, input, companion, companion.rootConditions, { created });
  plan.add(outboxInsert(d1, input, companion.resourceTable, companion.resourceId, companion.outboxPayloadJson), "dependent_insert");
  const createdResult: StoredMutationStepResult = { resourceType: table, resourceId: input.resourceId, version: 1 };
  const result: StoredMutationResult = {
    mutationId: input.mutationId,
    ...createdResult,
    steps: [
      createdResult,
      { resourceType: companion.resourceTable, resourceId: companion.resourceId, version: companion.expectedVersion + 1 },
    ],
  };
  plan.add(compositeSentinelReceiptInsert(d1, input, [created, companion], result), "dependent_insert");
  return plan.finish(d1, input.mutationId, true);
}

/**
 * Builds one composite: several guarded updates (each with its gated children,
 * audit and outbox) under one mutation id, then the sentinel receipt that
 * aborts the whole batch unless every step stamped its row.
 */
export function buildGuardedCompositeBatch(
  d1: D1Database,
  input: GuardedCompositeBatchInput,
): GuardedMutationPlan {
  assertIdentity(input);
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > MAX_COMPOSITE_STEPS) {
    throw new RangeError(`a composite needs 1-${MAX_COMPOSITE_STEPS} steps`);
  }
  const seen = new Set<string>();
  let childCount = 0;
  for (const [index, step] of input.steps.entries()) {
    assertUpdateStep(step, input.actorId);
    // A condition is validated and rendered, never silently dropped.
    assertFieldErrors(
      validateCompositeStepRootConditions(step.resourceTable, step.rootConditions, `steps[${index}].rootConditions`),
    );
    const key = `${step.resourceTable}\u0000${step.resourceId}`;
    if (seen.has(key)) {
      throw new TypeError(`composite steps must target distinct rows, ${step.resourceTable} ${step.resourceId} repeats`);
    }
    seen.add(key);
    childCount += step.children?.length ?? 0;
  }
  if (childCount > MAX_CHILD_STATEMENTS) {
    throw new RangeError(`a composite allows at most ${MAX_CHILD_STATEMENTS} child statements`);
  }

  const stepResults = input.steps.map(
    (step): StoredMutationStepResult => ({
      resourceType: step.resourceTable,
      resourceId: step.resourceId,
      version: step.expectedVersion + 1,
    }),
  );
  const [first] = stepResults as [StoredMutationStepResult, ...StoredMutationStepResult[]];
  const result: StoredMutationResult = { mutationId: input.mutationId, ...first, steps: stepResults };

  const plan = new PlanBuilder();
  // Children marked `afterSteps` need what a later step changes, so they follow every step.
  const waits = (step: AnyGuardedUpdateStep, child: { table: string }) =>
    guardedChildTableSpec(step.resourceTable, child.table)?.afterSteps === true;
  const childrenOf = (step: AnyGuardedUpdateStep, waiting: boolean) =>
    ((step.children ?? []) as readonly { kind: string; table: string }[]).filter((child) => waits(step, child) === waiting);
  for (const step of input.steps) {
    addUpdateStep(plan, d1, input, step, step.rootConditions, {
      children: childrenOf(step, false) as AnyGuardedUpdateStep["children"],
    });
    plan.add(outboxInsert(d1, input, step.resourceTable, step.resourceId, step.outboxPayloadJson), "dependent_insert");
  }
  for (const step of input.steps) {
    addChildStatements(plan, d1, step.resourceTable, step.resourceId, input, childrenOf(step, true));
  }
  plan.add(compositeSentinelReceiptInsert(d1, input, input.steps, result), "dependent_insert");
  return plan.finish(d1, input.mutationId, true);
}

const SQLITE_RECEIPT_KEY_UNIQUE =
  /^UNIQUE constraint failed: mutation_receipt\.actor_id, mutation_receipt\.idempotency_key(?::|$)/;
const SQLITE_RECEIPT_RESULT_NOT_NULL = /^NOT NULL constraint failed: mutation_receipt\.result_json(?::|$)/;
const SQLITE_UNIQUE = /^UNIQUE constraint failed: ([^:]+?)(?::|$)/;
const SQLITE_FOREIGN_KEY = /^FOREIGN KEY constraint failed(?::|$)/;
const SQLITE_CHECK = /^CHECK constraint failed: ([^:]+?)(?::|$)/;
const SQLITE_NOT_NULL = /^NOT NULL constraint failed: ([^:]+?)(?::|$)/;

/**
 * D1 throws `Error("D1_ERROR: <sqlite message>")` whose `cause` is an `Error`
 * carrying the bare SQLite message; only that cause is trusted for
 * classification, never the wrapper text.
 */
function sqliteCauseMessage(error: unknown): string | null {
  return error instanceof Error && error.cause instanceof Error ? error.cause.message : null;
}

/**
 * Maps a batch error to a rejected outcome. Returns `null` for anything that
 * is not a known constraint failure, which the caller rethrows.
 */
export function classifyGuardedBatchError(
  error: unknown,
  plan: Pick<GuardedMutationPlan, "sentinelReceipt">,
): Extract<GuardedMutationBatchOutcome, { applied: false }> | null {
  const message = sqliteCauseMessage(error);
  if (message === null) {
    return null;
  }
  if (SQLITE_RECEIPT_KEY_UNIQUE.test(message)) {
    return { applied: false, reason: "idempotency_key_taken" };
  }
  if (plan.sentinelReceipt && SQLITE_RECEIPT_RESULT_NOT_NULL.test(message)) {
    return { applied: false, reason: "guard_rejected" };
  }
  const unique = SQLITE_UNIQUE.exec(message);
  if (unique?.[1] !== undefined) {
    return {
      applied: false,
      reason: "constraint_violated",
      constraint: { kind: "unique", columns: unique[1].split(", ") },
    };
  }
  if (SQLITE_FOREIGN_KEY.test(message)) {
    return { applied: false, reason: "constraint_violated", constraint: { kind: "foreign_key" } };
  }
  const check = SQLITE_CHECK.exec(message);
  if (check?.[1] !== undefined) {
    return { applied: false, reason: "constraint_violated", constraint: { kind: "check", name: check[1] } };
  }
  const notNull = SQLITE_NOT_NULL.exec(message);
  if (notNull?.[1] !== undefined && !SQLITE_RECEIPT_RESULT_NOT_NULL.test(message)) {
    return {
      applied: false,
      reason: "constraint_violated",
      constraint: { kind: "not_null", column: notNull[1] },
    };
  }
  return null;
}

/**
 * Runs one guarded plan. `applied: false` means nothing was written: the root
 * guard matched zero rows (or, for a composite, fewer rows than steps), the
 * (actor, idempotency key) index rejected the receipt, or another constraint
 * aborted the batch; D1 rolled the whole batch back in the error cases.
 */
export async function executeGuardedMutationBatch(
  d1: D1Database,
  plan: GuardedMutationPlan,
): Promise<GuardedMutationBatchOutcome> {
  let results: D1Result[];
  try {
    results = await d1.batch(plan.statements);
  } catch (error) {
    const rejected = classifyGuardedBatchError(error, plan);
    if (rejected !== null) {
      return rejected;
    }
    throw error;
  }

  const changes = (index: number) => results[index]?.meta.changes;
  const rootRows = plan.rootIndexes.map(changes);
  const insertedRows = plan.dependentInsertIndexes.map(changes);
  if (rootRows.every((rows) => rows === 0)) {
    if (insertedRows.some((rows) => rows !== 0)) {
      throw new Error("guarded mutation invariant broken: dependent rows written without a root write");
    }
    return { applied: false, reason: "guard_rejected" };
  }
  if (rootRows.some((rows) => rows !== 1) || insertedRows.some((rows) => rows !== 1)) {
    throw new Error(
      `guarded mutation invariant broken: roots changed ${rootRows.join("/")} rows, inserts changed ${insertedRows.join("/")}`,
    );
  }
  const [stored] = (results[plan.receiptReadIndex]?.results ?? []) as { result_json: string }[];
  const result = stored === undefined ? null : parseStoredMutationResult(stored.result_json);
  if (result === null) {
    throw new Error("guarded mutation invariant broken: committed receipt not readable");
  }
  return { applied: true, result };
}

/**
 * Reads, in one consistent batch, what the orchestration needs to decide a
 * command: actor status, the stored receipt for (actor, idempotency key) with
 * its 24-hour replay-window flag, the current version of each resource, and
 * whether each root condition holds (the same SQL the root write uses;
 * `rootResourceId` is the updated row an update condition is about, and each
 * composite-step condition carries its own step row id).
 */
export async function readGuardedMutationState(
  d1: D1Database,
  query: {
    actorId: string;
    idempotencyKey: string;
    resources: readonly GuardedResourceRef[];
    rootConditions?: readonly GuardedRootCondition[];
    /** The updated row a team or project update condition is about. */
    rootResourceId?: string;
    /** The written row a daily-execution condition is about (an update's row or a create's values). */
    rootSubject?: GuardedConditionSubject;
    stepRootConditions?: readonly GuardedStepRootCondition[];
  },
): Promise<GuardedMutationState> {
  for (const resource of query.resources) {
    assertResource(resource.resourceTable, resource.resourceId);
  }
  const stepConditions = query.stepRootConditions ?? [];
  for (const step of stepConditions) {
    assertResource(step.resourceTable, step.resourceId);
  }
  assertFieldErrors([
    ...validateGuardedRootConditions(undefined, query.rootConditions),
    // One list per entry: different steps may carry the same kind.
    ...stepConditions.flatMap((step, index) =>
      validateGuardedRootConditions(undefined, [step.condition], `stepRootConditions[${index}]`),
    ),
  ]);
  const conditions = [
    ...(query.rootConditions ?? []).map((condition) =>
      renderGuardedRootCondition(condition, query.actorId, query.rootSubject ?? query.rootResourceId),
    ),
    ...stepConditions.map((step) =>
      renderGuardedRootCondition(step.condition, query.actorId, {
        table: step.resourceTable,
        rowId: step.resourceId,
        changes: step.changes,
      }),
    ),
  ];
  const rootConditionCount = query.rootConditions?.length ?? 0;
  const [actorRows, receiptRows, ...readRows] = await d1.batch([
    d1.prepare(`SELECT "status", "role" FROM "member" WHERE "user_id" = ?`).bind(query.actorId),
    d1
      .prepare(
        `SELECT "payload_digest", "result_json",
           "created_at" >= strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?) AS "within_replay_window"
         FROM "mutation_receipt" WHERE "actor_id" = ? AND "idempotency_key" = ?`,
      )
      .bind(IDEMPOTENCY_REPLAY_WINDOW_MODIFIER, query.actorId, query.idempotencyKey),
    ...query.resources.map((resource) =>
      d1
        .prepare(`SELECT "version" FROM ${quoteIdentifier(resource.resourceTable)} WHERE "id" = ?`)
        .bind(resource.resourceId),
    ),
    ...conditions.map((condition) =>
      prepareBound(d1, `SELECT ${condition.sql} AS "holds"`, condition.params),
    ),
  ]);
  const resourceRows = readRows.slice(0, query.resources.length);
  const conditionRows = readRows.slice(query.resources.length);
  const holds = (rows: D1Result) => ((rows.results ?? []) as { holds: number }[])[0]?.holds === 1;

  const [actor] = (actorRows?.results ?? []) as { status: string; role: string }[];
  const [receipt] = (receiptRows?.results ?? []) as {
    payload_digest: string;
    result_json: string;
    within_replay_window: number;
  }[];

  return {
    actorStatus: actor?.status ?? null,
    actorRole: actor?.role ?? null,
    resourceVersions: resourceRows.map(
      (rows) => ((rows.results ?? []) as { version: number }[])[0]?.version ?? null,
    ),
    rootConditionsHold: conditionRows.slice(0, rootConditionCount).map(holds),
    stepRootConditionsHold: conditionRows.slice(rootConditionCount).map(holds),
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
      `DELETE FROM "mutation_receipt" WHERE "created_at" < strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?)`,
    )
    .bind(MUTATION_RECEIPT_RETENTION_MODIFIER)
    .run();
  return result.meta.changes;
}

function parseStepResult(value: unknown): StoredMutationStepResult | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { resourceType, resourceId, version } = value as Record<string, unknown>;
  if (
    !isGuardedResourceTable(resourceType) ||
    typeof resourceId !== "string" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  ) {
    return null;
  }
  return { resourceType, resourceId, version };
}

/**
 * Parses `mutation_receipt.result_json`; returns `null` instead of throwing
 * for malformed JSON, a version below 1 (the column has no CHECK) or a
 * resource type that is no longer allowlisted (for example a pre-`0004`
 * `spike_task` receipt).
 */
export function parseStoredMutationResult(json: string): StoredMutationResult | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const top = parseStepResult(value);
  const { mutationId, steps } = (value ?? {}) as Record<string, unknown>;
  if (top === null || typeof mutationId !== "string") {
    return null;
  }
  if (steps === undefined) {
    return { mutationId, ...top };
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    return null;
  }
  const parsedSteps = steps.map(parseStepResult);
  if (parsedSteps.some((step) => step === null)) {
    return null;
  }
  return { mutationId, ...top, steps: parsedSteps as StoredMutationStepResult[] };
}
