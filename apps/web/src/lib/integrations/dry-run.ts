import type { DryRunResponse } from "@dotteam/shared/contracts/integrations";
import { isGuardedResourceTable, isPlainRecord, quoteIdentifier, type GuardedResourceTable } from "../../db/guarded-columns";

// Strict dry run (TASK-124, `api.dry-run`, `B05-L1-06`, AC-INT-08): the real
// command function runs unchanged over a D1 binding that cannot write. There is
// no second validator that could drift from the real one:
//
// - Reads pass through, single or batched, so membership, visibility, schema,
//   transition rules, the receipt lookup and every root condition are decided
//   by the command's own code. Any other statement and every other way into D1
//   (`run`, `exec`, `dump`, `withSession`) throws.
// - The command's one guarded batch is not sent. The binding keeps its audit
//   statement, which already describes the write, and answers as D1 does when
//   the root guard matches no row. The guard then re-reads the state to explain
//   why nothing was written: a stale version, a hidden row or a failed
//   condition gets its usual refusal. When nothing explains it, the real batch
//   would have been applied; the guard reports that fall-through as an expired
//   replay window, which cannot otherwise follow a batch (a stored receipt is
//   answered before one is built).
//
// Answering "no row" instead of throwing at the batch matters: a stale
// `expectedVersion` is only refused after the batch, so a thrown signal would
// report it as a write that would succeed.

/** What every dry-run command answers; its own outcome type is wider. */
type CommandOutcome =
  | { ok: true; replayed: boolean; mutationId: string }
  | { ok: false; code: string; reason?: string };

/** A saved view is personal: no route dry-runs it and no answer names its type (`KP-R5`). */
type DryRunResource = Exclude<GuardedResourceTable, "saved_view">;
const isDryRunResource = (value: unknown): value is DryRunResource => isGuardedResourceTable(value) && value !== "saved_view";

interface PlannedWrite {
  action: string;
  resourceType: DryRunResource;
  resourceId: string;
  payload: Record<string, unknown>;
}

const READ_START = /^\s*(?:SELECT|WITH)\b/i;
const WRITE_KEYWORD = /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b|;\s*\S/i;

/** What may not stay outside plain quotes: comments, SQLite's other identifier quotes and an unpaired quote. */
const UNREAD_SYNTAX = /--|\/\*|[`[\]"']/;

/**
 * One `SELECT` (or `WITH … SELECT`). Plain quotes are paired from the left, as
 * SQLite does, so the first comment or other quote always stays in the rest
 * and is refused before it can hide a keyword or shift a pair. No command
 * uses such syntax; a pattern inside a text (`GLOB '*[^0-9]*'`) is fine.
 */
export function isPlainRead(sql: string): boolean {
  const unquoted = sql.replace(/"[^"]*"|'[^']*'/g, " x ");
  return !UNREAD_SYNTAX.test(unquoted) && READ_START.test(unquoted) && !WRITE_KEYWORD.test(unquoted);
}

function refuse(what: string): never {
  throw new Error(`a dry run cannot ${what}`);
}

class DryRunStatement {
  constructor(
    readonly sql: string,
    /** The real statement; reached only for a plain read. */
    private readonly real: D1PreparedStatement,
    readonly params: readonly unknown[] = [],
  ) {}

  bind(...params: unknown[]): DryRunStatement {
    return new DryRunStatement(this.sql, this.real.bind(...params), params);
  }

  read(): D1PreparedStatement {
    return isPlainRead(this.sql) ? this.real : refuse("run a statement that is not a plain read");
  }

  first(...args: [string?]): Promise<unknown> {
    return args[0] === undefined ? this.read().first() : this.read().first(args[0]);
  }

  all(): Promise<D1Result> {
    return this.read().all();
  }

  raw(options?: { columnNames?: false }): Promise<unknown[]> {
    return this.read().raw(options);
  }

  run(): never {
    return refuse("run a statement");
  }
}

const AUDIT_INSERT = /^\s*INSERT INTO "audit_event"/;

/** The write an `auditInsert` statement of `guarded-mutation-batch.ts` records, from its bound values. */
function plannedWriteOf({ params }: DryRunStatement): PlannedWrite {
  const [, , , action, resourceType, payloadJson, resourceId] = params;
  const payload: unknown = typeof payloadJson === "string" ? JSON.parse(payloadJson) : null;
  if (
    typeof action !== "string" ||
    !isDryRunResource(resourceType) ||
    typeof resourceId !== "string" ||
    !isPlainRecord(payload)
  ) {
    throw new Error("a dry run could not read the planned write");
  }
  return { action, resourceType, resourceId, payload };
}

/** `d1` without any way to write, and the write the command asked for. */
export function readOnlyD1(d1: D1Database): { d1: D1Database; planned: () => PlannedWrite | null } {
  let planned: PlannedWrite | null = null;
  const binding = {
    prepare: (sql: string) => new DryRunStatement(sql, d1.prepare(sql)),
    async batch(statements: readonly unknown[]): Promise<D1Result[]> {
      const items = statements.map((item) =>
        item instanceof DryRunStatement ? item : refuse("send a statement it did not prepare"),
      );
      if (items.every((item) => isPlainRead(item.sql))) {
        return d1.batch(items.map((item) => item.read()));
      }
      // The first audited row is the command's own root, also of a composite.
      const audit = items.find((item) => AUDIT_INSERT.test(item.sql));
      if (audit === undefined || planned !== null) {
        return refuse("send a batch that is not the command's one guarded write");
      }
      planned = plannedWriteOf(audit);
      return items.map(() => ({ success: true, results: [], meta: { changes: 0 } }) as unknown as D1Result);
    },
    exec: () => refuse("use exec"),
    dump: () => refuse("use dump"),
    withSession: () => refuse("open a session"),
  };
  return { d1: binding as unknown as D1Database, planned: () => planned };
}

/** Columns the caller did not send: search keys, path ids and server stamps. */
const DERIVED_COLUMNS: readonly string[] = [
  "title_normalized",
  "summary_normalized",
  "project_id",
  "task_id",
  "status_changed_at",
];
const BOOLEAN_COLUMNS: readonly string[] = ["required", "critical"];

/** The written columns under their request field names, plus the completed tasks of a new update. */
function plannedChanges(payload: Record<string, unknown>): DryRunResponse["wouldWrite"]["changes"] {
  const columns = payload.values ?? payload.changes;
  const changes: DryRunResponse["wouldWrite"]["changes"] = Object.entries(isPlainRecord(columns) ? columns : {})
    .filter(([column]) => !DERIVED_COLUMNS.includes(column))
    .map(([column, value]) => ({
      field: column.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()),
      value: BOOLEAN_COLUMNS.includes(column) ? value === 1 : (value as string | number | null),
    }));
  const children = (Array.isArray(payload.children) ? payload.children : []) as {
    table: string;
    values?: { task_id?: string };
  }[];
  const completedTaskIds = children.flatMap(({ table, values }) =>
    table === "project_update_task" && values?.task_id !== undefined ? [values.task_id] : [],
  );
  return completedTaskIds.length === 0 ? changes : [...changes, { field: "completedTaskIds", value: completedTaskIds }];
}

/** The `expectedVersion` the guard checked, from its audit payload; a create has none. */
function guardedVersion(payload: unknown): number | null {
  return isPlainRecord(payload) && typeof payload.expectedVersion === "number" ? payload.expectedVersion : null;
}

/** The version of a row now. */
async function versionNow(d1: D1Database, table: GuardedResourceTable, id: string): Promise<number | null> {
  return d1
    .prepare(`SELECT "version" FROM ${quoteIdentifier(table)} WHERE "id" = ?`)
    .bind(id)
    .first<number>("version");
}

/**
 * A request whose stored receipt would be replayed: the committed action and
 * row with no change, because the real request would write nothing.
 */
async function replayAnswer(d1: D1Database, mutationId: string): Promise<DryRunResponse> {
  const committed = await d1
    .prepare(
      `SELECT "receipt"."operation", "receipt"."resource_type", "receipt"."resource_id", "audit"."payload_json"
       FROM "mutation_receipt" AS "receipt"
       INNER JOIN "audit_event" AS "audit" ON "audit"."mutation_id" = "receipt"."mutation_id"
         AND "audit"."resource_type" = "receipt"."resource_type" AND "audit"."resource_id" = "receipt"."resource_id"
       WHERE "receipt"."mutation_id" = ?`,
    )
    .bind(mutationId)
    .first<{ operation: string; resource_type: string; resource_id: string; payload_json: string }>();
  if (committed === null || !isDryRunResource(committed.resource_type)) {
    throw new Error("a dry run could not read the replayed write");
  }
  const { operation, resource_type: resourceType, resource_id: resourceId } = committed;
  return {
    ok: true,
    dryRun: true,
    wouldWrite: { action: operation, resourceType, resourceId, changes: [] },
    expectedVersion: guardedVersion(JSON.parse(committed.payload_json)),
    currentVersion: await versionNow(d1, resourceType, resourceId),
  };
}

/**
 * Runs `command` for real, or as a dry run when `dryRun` is set. A dry
 * run answers `dryRun` when the real request would succeed; a refusal is the
 * command's own outcome, so the route answers it exactly like the real one.
 */
export async function runCommand<Outcome extends CommandOutcome>(
  d1: D1Database,
  dryRun: boolean,
  command: (d1: D1Database) => Promise<Outcome>,
): Promise<{ outcome: Outcome } | { dryRun: DryRunResponse }> {
  if (!dryRun) {
    return { outcome: await command(d1) };
  }
  const readOnly = readOnlyD1(d1);
  const outcome = await command(readOnly.d1);
  const planned = readOnly.planned();
  if (outcome.ok) {
    if (planned !== null || !outcome.replayed) {
      throw new Error("a dry run reported a committed write");
    }
    return { dryRun: await replayAnswer(readOnly.d1, outcome.mutationId) };
  }
  if (planned === null || outcome.code !== "IDEMPOTENCY_CONFLICT" || outcome.reason !== "REPLAY_WINDOW_EXPIRED") {
    return { outcome };
  }
  // A create names no id: the generated one will never exist.
  const isCreate = isPlainRecord(planned.payload.values);
  return {
    dryRun: {
      ok: true,
      dryRun: true,
      wouldWrite: {
        action: planned.action,
        resourceType: planned.resourceType,
        resourceId: isCreate ? null : planned.resourceId,
        changes: plannedChanges(planned.payload),
      },
      expectedVersion: guardedVersion(planned.payload),
      currentVersion: isCreate ? null : await versionNow(readOnly.d1, planned.resourceType, planned.resourceId),
    },
  };
}
