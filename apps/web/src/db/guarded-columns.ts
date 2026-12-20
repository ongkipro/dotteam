import { MEMBER_ROLES, MEMBER_STATUSES } from "./auth-schema";
import { PROJECT_LIFECYCLES, PROJECT_REPORTING_MODES } from "./domain-schema";

// Allowlist and typed column specs for the guarded D1 mutation (TASK-006,
// TASK-033, TASK-036). Every SQL identifier the guard writes comes from this
// file, never from caller input, and every value is checked against its column
// spec before any SQL runs, so a bad value is a field error instead of a raw
// SQLite constraint error.

/** Upper bound for opaque ids (user, team, project) and other identifiers. */
export const MAX_IDENTIFIER_LENGTH = 128;
/** Team and project display names (TASK-039: 1-120 characters after trim). */
export const NAME_MAX_LENGTH = 120;
/** NFKC and lowercasing can lengthen a name; the normalized key gets 4x room. */
export const NAME_NORMALIZED_MAX_LENGTH = 4 * NAME_MAX_LENGTH;
export const PROJECT_BRIEF_MAX_LENGTH = 4000;

/** Lengths count UTF-16 code units (`String.length`), as Zod `.max()` does. */
export type GuardedColumnSpec =
  | {
      type: "text";
      nullable: boolean;
      minLength: number;
      maxLength: number;
      enum?: readonly string[];
    }
  | { type: "integer"; nullable: boolean; enum: readonly number[] }
  /** `YYYY-MM-DD` that SQLite `date()` returns unchanged (the table CHECK). */
  | { type: "calendar_date"; nullable: boolean };

export type GuardedColumnValue = string | number | null;

const identifierColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: MAX_IDENTIFIER_LENGTH,
} as const satisfies GuardedColumnSpec;
const nameColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: NAME_MAX_LENGTH,
} as const satisfies GuardedColumnSpec;
const nameNormalizedColumn = {
  type: "text",
  nullable: false,
  minLength: 1,
  maxLength: NAME_NORMALIZED_MAX_LENGTH,
} as const satisfies GuardedColumnSpec;
const zeroOrOneColumn = {
  type: "integer",
  nullable: false,
  enum: [0, 1],
} as const satisfies GuardedColumnSpec;

interface GuardedChildTableSpec {
  /** Child column that always holds the root row's key; bound by the guard. */
  parentColumn: string;
  /**
   * Root column whose value `parentColumn` holds, read from the stamped root
   * row inside the statement; the root `id` when unset.
   */
  rootKeyColumn?: string;
  /** Columns a child insert sets or a child delete matches on. */
  columns: Record<string, GuardedColumnSpec>;
  /**
   * The guard only deletes rows of this child table, and a delete may match
   * on the parent key alone (every child row of the root).
   */
  deleteOnly?: true;
}

interface GuardedResourceTableSpec {
  columns: Record<string, GuardedColumnSpec>;
  /** Columns a guarded create may set; the rest keep their column default. */
  createColumns: readonly string[];
  /** NOT NULL columns without a default that every create must set. */
  requiredCreateColumns: readonly string[];
  /** Columns a guarded update may change. */
  updateColumns: readonly string[];
  /**
   * NOT NULL column the guard binds to the acting user's id on create, like
   * `parentColumn` on children; never a create column, so a caller value is
   * rejected instead of spoofing the creator.
   */
  createdByColumn?: string;
  /** 0/1 create columns whose value 1 the root INSERT accepts only from an active `owner`. */
  ownerOnlyCreateFlags?: readonly string[];
  /** Calendar-date pair that must satisfy `start <= end` when both are set. */
  dateOrder?: readonly [start: string, end: string];
  /** Child tables whose rows belong to one root row through `parentColumn`. */
  children: Record<string, GuardedChildTableSpec>;
}

/**
 * Versioned root tables the guard may create or update. Every table listed
 * here has `id`, `version`, `last_mutation_id`, `created_at` and `updated_at`.
 */
export const GUARDED_RESOURCE_TABLES = {
  team: {
    columns: { name: nameColumn, name_normalized: nameNormalizedColumn },
    createColumns: ["name", "name_normalized"],
    requiredCreateColumns: ["name", "name_normalized"],
    updateColumns: ["name", "name_normalized"],
    children: {
      team_membership: { parentColumn: "team_id", columns: { user_id: identifierColumn } },
    },
  },
  project: {
    columns: {
      name: nameColumn,
      name_normalized: nameNormalizedColumn,
      brief: { type: "text", nullable: false, minLength: 0, maxLength: PROJECT_BRIEF_MAX_LENGTH },
      owner_user_id: identifierColumn,
      created_by_user_id: identifierColumn,
      needs_owner: zeroOrOneColumn,
      lifecycle: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: PROJECT_LIFECYCLES,
      },
      reporting_mode: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: PROJECT_REPORTING_MODES,
      },
      requires_owner_approval: zeroOrOneColumn,
      start_date: { type: "calendar_date", nullable: true },
      target_date: { type: "calendar_date", nullable: true },
    },
    createColumns: [
      "name",
      "name_normalized",
      "brief",
      "owner_user_id",
      "reporting_mode",
      "requires_owner_approval",
      "start_date",
      "target_date",
    ],
    requiredCreateColumns: ["name", "name_normalized", "owner_user_id"],
    updateColumns: ["owner_user_id", "needs_owner", "lifecycle"],
    createdByColumn: "created_by_user_id",
    ownerOnlyCreateFlags: ["requires_owner_approval"],
    dateOrder: ["start_date", "target_date"],
    children: {
      project_team: { parentColumn: "project_id", columns: { team_id: identifierColumn } },
    },
  },
  member: {
    columns: {
      role: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: MEMBER_ROLES,
      },
      status: {
        type: "text",
        nullable: false,
        minLength: 1,
        maxLength: MAX_IDENTIFIER_LENGTH,
        enum: MEMBER_STATUSES,
      },
    },
    createColumns: [],
    requiredCreateColumns: [],
    updateColumns: ["role", "status"],
    // TASK-051 offboarding: rows of the member's user that a suspension or
    // removal deletes in the same batch that stamps the `member` row.
    children: {
      session: { parentColumn: "user_id", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
      // Better Auth stores a reset token as `identifier` = hash of
      // `reset-password:<token>` (`verification.storeIdentifier: "hashed"`)
      // and `value` = the user id, so the prefix is not visible in D1 and the
      // rows are matched on `value`.
      // lazy: assumes password reset is the only verification kind keyed by
      // `value` = user id; revisit when email verification or another Better
      // Auth plugin adds `verification` rows.
      verification: { parentColumn: "value", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
      team_membership: { parentColumn: "user_id", rootKeyColumn: "user_id", columns: {}, deleteOnly: true },
    },
  },
} as const satisfies Record<string, GuardedResourceTableSpec>;

type Tables = typeof GUARDED_RESOURCE_TABLES;
export type GuardedResourceTable = keyof Tables;
export type GuardedMutableColumn<TTable extends GuardedResourceTable> =
  Tables[TTable]["updateColumns"][number];
export type GuardedCreateColumn<TTable extends GuardedResourceTable> =
  Tables[TTable]["createColumns"][number];
export type GuardedChildTable<TTable extends GuardedResourceTable> = keyof Tables[TTable]["children"] &
  string;
export type GuardedChildColumn<
  TTable extends GuardedResourceTable,
  TChild extends GuardedChildTable<TTable>,
> = Tables[TTable]["children"][TChild] extends { columns: infer TColumns }
  ? keyof TColumns & string
  : never;

export type GuardedMutationChanges<TTable extends GuardedResourceTable> = Partial<
  Record<GuardedMutableColumn<TTable>, GuardedColumnValue>
>;
export type GuardedCreateValues<TTable extends GuardedResourceTable> = Partial<
  Record<GuardedCreateColumn<TTable>, GuardedColumnValue>
>;

/**
 * A child row write gated on the root row's `last_mutation_id` stamp. Inserts
 * set every child column except `parentColumn`; deletes match on at least one
 * child column and always on `parentColumn = root id`.
 */
export type GuardedChildStatement<TTable extends GuardedResourceTable> = {
  [TChild in GuardedChildTable<TTable>]:
    | (Tables[TTable]["children"][TChild] extends { deleteOnly: true }
        ? never
        : {
            kind: "insert";
            table: TChild;
            values: Record<GuardedChildColumn<TTable, TChild>, GuardedColumnValue>;
          })
    | {
        kind: "delete";
        table: TChild;
        where: Partial<Record<GuardedChildColumn<TTable, TChild>, GuardedColumnValue>>;
      };
}[GuardedChildTable<TTable>];

export function isGuardedResourceTable(value: unknown): value is GuardedResourceTable {
  return typeof value === "string" && Object.hasOwn(GUARDED_RESOURCE_TABLES, value);
}

export function guardedTableSpec(table: GuardedResourceTable): GuardedResourceTableSpec {
  return GUARDED_RESOURCE_TABLES[table];
}

export function isGuardedMutableColumn<TTable extends GuardedResourceTable>(
  table: TTable,
  column: string,
): column is GuardedMutableColumn<TTable> {
  return (guardedTableSpec(table).updateColumns as readonly string[]).includes(column);
}

export function isGuardedCreateColumn<TTable extends GuardedResourceTable>(
  table: TTable,
  column: string,
): column is GuardedCreateColumn<TTable> {
  return (guardedTableSpec(table).createColumns as readonly string[]).includes(column);
}

/**
 * `true` when a create sets an owner-only flag of `table` to 1; the root INSERT
 * then requires an active `owner` actor in SQL and the orchestration answers
 * any other actor with `FORBIDDEN`.
 */
export function guardedCreateRequiresOwner(table: GuardedResourceTable, values: unknown): boolean {
  const flags = guardedTableSpec(table).ownerOnlyCreateFlags ?? [];
  return isPlainRecord(values) && flags.some((column) => values[column] === 1);
}

/** `true` when `name` is an allowlisted child table of any guarded root table. */
export function isGuardedChildTableName(name: unknown): boolean {
  return (
    typeof name === "string" &&
    Object.values(GUARDED_RESOURCE_TABLES).some((spec) => Object.hasOwn(spec.children, name))
  );
}

/** Child table spec of `table`, or `null` when `child` is not allowlisted for it. */
export function guardedChildTableSpec(
  table: GuardedResourceTable,
  child: unknown,
): GuardedChildTableSpec | null {
  const children = guardedTableSpec(table).children;
  return typeof child === "string" && Object.hasOwn(children, child)
    ? (children[child] ?? null)
    : null;
}

/**
 * Checks one value against its column spec. Returns `null` when the value is
 * valid, otherwise a short message for a field error.
 */
export function checkGuardedColumnValue(spec: GuardedColumnSpec, value: unknown): string | null {
  if (value === null) {
    return spec.nullable ? null : "must not be null";
  }
  switch (spec.type) {
    case "text":
      if (typeof value !== "string") {
        return "must be a string";
      }
      if (value.length < spec.minLength || value.length > spec.maxLength) {
        return spec.minLength === 0
          ? `must be at most ${spec.maxLength} characters`
          : `must be ${spec.minLength}-${spec.maxLength} characters`;
      }
      if (spec.enum !== undefined && !spec.enum.includes(value)) {
        return `must be one of ${spec.enum.join(", ")}`;
      }
      return null;
    case "integer":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return "must be an integer";
      }
      return spec.enum.includes(value) ? null : `must be one of ${spec.enum.join(", ")}`;
    case "calendar_date":
      return typeof value === "string" && isCalendarDate(value)
        ? null
        : "must be a calendar date YYYY-MM-DD";
  }
}

/** Same acceptance as the `date(x) IS x` CHECK: a real `YYYY-MM-DD` day. */
function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [match[1], match[2], match[3]].map((part) =>
    Number.parseInt(part ?? "", 10),
  ) as [number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const SQL_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Double-quotes an allowlisted SQL identifier. Rejects anything that is not a
 * plain lowercase identifier, so a quote can never be smuggled in.
 */
export function quoteIdentifier(name: string): string {
  if (!SQL_IDENTIFIER_PATTERN.test(name)) {
    throw new TypeError(`${JSON.stringify(name)} is not a plain SQL identifier`);
  }
  return `"${name}"`;
}

/** At most this many child statements per guarded mutation (D1 statement budget). */
export const MAX_CHILD_STATEMENTS = 50;

/** One field error of a rejected command; `field` is a dotted path into the command. */
export interface GuardedFieldError {
  field: string;
  message: string;
}

function fieldPath(path: string, name: string): string {
  return path === "" ? name : `${path}.${name}`;
}

/** A plain object (literal or null-prototype), never an array or class instance. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Own entries whose value is not `undefined` (absent on the wire). */
export function definedEntries(record: Record<string, unknown>): [string, unknown][] {
  return Object.entries(record).filter(([, value]) => value !== undefined);
}

function validateColumns(
  table: GuardedResourceTable,
  record: unknown,
  allowed: readonly string[],
  path: string,
): GuardedFieldError[] {
  if (!isPlainRecord(record)) {
    return [{ field: path, message: "must be an object" }];
  }
  const spec = guardedTableSpec(table);
  const errors: GuardedFieldError[] = [];
  for (const [column, value] of definedEntries(record)) {
    const columnSpec = allowed.includes(column) ? spec.columns[column] : undefined;
    const message =
      columnSpec === undefined
        ? `is not a writable column of ${table}`
        : checkGuardedColumnValue(columnSpec, value);
    if (message !== null) {
      errors.push({ field: fieldPath(path, column), message });
    }
  }
  // Checked whenever both dates are writable valid calendar dates, so an
  // unrelated invalid field never hides an inverted date range.
  if (spec.dateOrder !== undefined) {
    const [start, end] = spec.dateOrder;
    const [startValue, endValue] = [record[start], record[end]];
    if (
      allowed.includes(start) &&
      allowed.includes(end) &&
      typeof startValue === "string" &&
      typeof endValue === "string" &&
      isCalendarDate(startValue) &&
      isCalendarDate(endValue) &&
      startValue > endValue
    ) {
      errors.push({ field: fieldPath(path, end), message: `must not be before ${start}` });
    }
  }
  return errors;
}

function validateChildColumns(
  spec: GuardedChildTableSpec,
  record: unknown,
  requireEvery: boolean,
  path: string,
): GuardedFieldError[] {
  if (!isPlainRecord(record)) {
    return [{ field: path, message: "must be an object" }];
  }
  const errors: GuardedFieldError[] = [];
  const entries = definedEntries(record);
  for (const [column, value] of entries) {
    const columnSpec = Object.hasOwn(spec.columns, column) ? spec.columns[column] : undefined;
    const message =
      columnSpec === undefined ? "is not a column of this child table" : checkGuardedColumnValue(columnSpec, value);
    if (message !== null) {
      errors.push({ field: fieldPath(path, column), message });
    }
  }
  if (requireEvery) {
    for (const column of Object.keys(spec.columns)) {
      if (record[column] === undefined) {
        errors.push({ field: fieldPath(path, column), message: "is required" });
      }
    }
  } else if (entries.length === 0 && spec.deleteOnly !== true) {
    errors.push({ field: path, message: "must match on at least one column" });
  }
  return errors;
}

/** Top-level fields of a child statement per kind; any other defined field is rejected. */
const CHILD_STATEMENT_FIELDS = {
  insert: ["kind", "table", "values"],
  delete: ["kind", "table", "where"],
} as const;

function validateChildStatement(
  table: GuardedResourceTable,
  child: unknown,
  childPath: string,
): GuardedFieldError[] {
  if (!isPlainRecord(child)) {
    return [{ field: childPath, message: "must be an object" }];
  }
  const kind = child.kind;
  if (kind !== "insert" && kind !== "delete") {
    return [{ field: fieldPath(childPath, "kind"), message: "must be insert or delete" }];
  }
  const allowedFields: readonly string[] = CHILD_STATEMENT_FIELDS[kind];
  const errors = definedEntries(child)
    .filter(([field]) => !allowedFields.includes(field))
    .map(([field]) => ({ field: fieldPath(childPath, field), message: `is not a field of a child ${kind}` }));
  const spec = guardedChildTableSpec(table, child.table);
  if (spec === null) {
    errors.push({ field: fieldPath(childPath, "table"), message: `is not a child table of ${table}` });
    return errors;
  }
  if (kind === "insert" && spec.deleteOnly === true) {
    errors.push({ field: fieldPath(childPath, "kind"), message: "must be delete for this child table" });
    return errors;
  }
  errors.push(
    ...(kind === "insert"
      ? validateChildColumns(spec, child.values, true, fieldPath(childPath, "values"))
      : validateChildColumns(spec, child.where, false, fieldPath(childPath, "where"))),
  );
  return errors;
}

/** Validates child statements of one root row; `undefined` means none. */
export function validateGuardedChildren(
  table: GuardedResourceTable,
  children: unknown,
  path: string,
): GuardedFieldError[] {
  if (children === undefined) {
    return [];
  }
  if (!Array.isArray(children)) {
    return [{ field: path, message: "must be an array" }];
  }
  if (children.length > MAX_CHILD_STATEMENTS) {
    return [{ field: path, message: `must have at most ${MAX_CHILD_STATEMENTS} statements` }];
  }
  // An index loop, not flatMap, so a hole in a sparse array is an error too.
  const errors: GuardedFieldError[] = [];
  for (let index = 0; index < children.length; index += 1) {
    const child: unknown = Object.hasOwn(children, index) ? children[index] : undefined;
    errors.push(...validateChildStatement(table, child, `${path}[${index}]`));
  }
  return errors;
}

/**
 * Validates the column changes and child statements of one guarded update.
 * Empty `changes` is allowed only with at least one child statement.
 */
export function validateGuardedUpdate(
  table: GuardedResourceTable,
  changes: unknown,
  children: unknown,
  path = "",
): GuardedFieldError[] {
  const changesPath = fieldPath(path, "changes");
  const errors = [
    ...validateColumns(table, changes, guardedTableSpec(table).updateColumns, changesPath),
    ...validateGuardedChildren(table, children, fieldPath(path, "children")),
  ];
  const hasChildren = Array.isArray(children) && children.length > 0;
  if (isPlainRecord(changes) && definedEntries(changes).length === 0 && !hasChildren) {
    errors.push({
      field: changesPath,
      message: "must change at least one column unless a child statement is present",
    });
  }
  return errors;
}

/** Validates the column values and child statements of one guarded create. */
export function validateGuardedCreate(
  table: GuardedResourceTable,
  values: unknown,
  children: unknown,
): GuardedFieldError[] {
  const spec = guardedTableSpec(table);
  if (spec.createColumns.length === 0) {
    return [{ field: "resourceTable", message: `${table} rows cannot be created through the guard` }];
  }
  const errors = [
    ...validateColumns(table, values, spec.createColumns, "values"),
    ...validateGuardedChildren(table, children, "children"),
  ];
  if (isPlainRecord(values)) {
    for (const column of spec.requiredCreateColumns) {
      if (values[column] === undefined) {
        errors.push({ field: `values.${column}`, message: "is required" });
      }
    }
  }
  return errors;
}
