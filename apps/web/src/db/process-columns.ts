import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, text, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import { RESOURCE_SCOPE_NAME_MAX_LENGTH, RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH } from "@dotteam/shared/contracts/resource-scope";
import { project, team } from "./domain-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// Columns and CHECK expressions that the three schema files of migration 0010
// share (TASK-135): ./knowledge-schema, ./workflow-schema and
// ./business-records-schema. No table is declared here. Text lengths are
// SQLite `length()` characters, which are Unicode code points.

export function column(value: SQLiteColumn): SQL {
  return sql`${sql.identifier(value.name)}`;
}

const number = (value: number): SQL => sql.raw(String(value));

export function inList(value: SQLiteColumn, values: readonly string[]): SQL {
  return sql`${column(value)} IN (${sql.raw(values.map((item) => `'${item}'`).join(", "))})`;
}

/** NOT NULL text of min..max characters. */
export function lengthBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`length(${column(value)}) BETWEEN ${number(min)} AND ${number(max)}`;
}

/** Text of 1..max characters, or NULL. */
export function optionalText(value: SQLiteColumn, max: number): SQL {
  return sql`${column(value)} IS NULL OR ${lengthBetween(value, 1, max)}`;
}

/** Stored as an SQLite integer of at least min, never text or a fraction. */
export function integerAtLeast(value: SQLiteColumn, min: number): SQL {
  return sql`typeof(${column(value)}) = 'integer' AND ${column(value)} >= ${number(min)}`;
}

/** Stored as an SQLite integer of min..max, never text or a fraction. */
export function integerBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`typeof(${column(value)}) = 'integer' AND ${column(value)} BETWEEN ${number(min)} AND ${number(max)}`;
}

/** Both columns are NULL or both are set. */
export function setTogether(first: SQLiteColumn, second: SQLiteColumn): SQL {
  return sql`(${column(first)} IS NULL) = (${column(second)} IS NULL)`;
}

/** The column is set exactly when `condition`, which is never NULL, holds. */
export function setExactlyWhen(value: SQLiteColumn, condition: SQL): SQL {
  return sql`(${condition}) = (${column(value)} IS NOT NULL)`;
}

/**
 * JSON text that fulfils `rule`. CASE keeps malformed text away from the JSON
 * functions, which would raise their own error instead of failing the CHECK.
 */
export function jsonText(value: SQLiteColumn, rule: SQL): SQL {
  return sql`CASE WHEN json_valid(${column(value)}) THEN ${rule} ELSE 0 END`;
}

/** Rule of {@link jsonText}: an array, of at most `maxItems` when given. */
export function jsonArray(value: SQLiteColumn, maxItems?: number): SQL {
  const isArray = sql`json_type(${column(value)}) = 'array'`;
  return maxItems === undefined ? isArray : sql`${isArray} AND json_array_length(${column(value)}) <= ${number(maxItems)}`;
}

/** Date-only calendar value (`YYYY-MM-DD`, Asia/Jakarta per DEC-013) or NULL, as in ./domain-schema. */
export function calendarDateCheck(name: string, value: SQLiteColumn) {
  return check(name, sql`date(${column(value)}) IS ${column(value)}`);
}

/** Columns every guarded root ends with. */
export function rootColumns() {
  return {
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  };
}

interface RootTable {
  version: SQLiteColumn;
  lastMutationId: SQLiteColumn;
  createdAt: SQLiteColumn;
  updatedAt: SQLiteColumn;
}

export function rootConstraints(name: string, table: RootTable) {
  return [
    index(`${name}_last_mutation_id_idx`).on(table.lastMutationId),
    check(`${name}_version_check`, integerAtLeast(table.version, 1)),
    utcIsoTimestampCheck(`${name}_created_at_check`, table.createdAt),
    utcIsoTimestampCheck(`${name}_updated_at_check`, table.updatedAt),
  ];
}

/**
 * `state_version` (`KP-R6`): the `version` of the write that last began a
 * state, an attempt or an assignment. An Inbox item is solved once it is above
 * the item's `source_version`.
 */
export const stateVersionColumn = () => integer("state_version").notNull().default(1);

export function stateVersionCheck(name: string, table: { stateVersion: SQLiteColumn; version: SQLiteColumn }) {
  return check(
    `${name}_state_version_check`,
    sql`${integerAtLeast(table.stateVersion, 1)} AND ${column(table.stateVersion)} <= ${column(table.version)}`,
  );
}

/** The one scope of a record (`B06-L1-01`), fixed at its creation. */
export function scopeColumns<const Types extends [string, ...string[]]>(types: Types) {
  return {
    scopeType: text("scope_type", { enum: types }).notNull(),
    projectId: text("project_id").references(() => project.id),
    teamId: text("team_id").references(() => team.id),
  };
}

interface ScopedTable {
  scopeType: SQLiteColumn;
  projectId: SQLiteColumn;
  teamId: SQLiteColumn;
}

/** A known type, with exactly the id of that type; the organization has none. */
export function scopeChecks(name: string, table: ScopedTable, types: readonly string[]) {
  return [
    check(`${name}_scope_type_check`, inList(table.scopeType, types)),
    check(
      `${name}_scope_check`,
      sql`${setExactlyWhen(table.projectId, sql`${column(table.scopeType)} = 'project'`)} AND ${setExactlyWhen(table.teamId, sql`${column(table.scopeType)} = 'team'`)}`,
    ),
  ];
}

/** A title or name, and the comparison key the service writes with `normalizeName()`; NFKC can make it longer. */
export function nameChecks(
  table: string,
  value: SQLiteColumn,
  normalized: SQLiteColumn,
  maxLength: number = RESOURCE_SCOPE_NAME_MAX_LENGTH,
) {
  return [
    check(`${table}_${value.name}_check`, lengthBetween(value, 1, maxLength)),
    check(
      `${table}_${normalized.name}_check`,
      lengthBetween(normalized, 1, RESOURCE_SCOPE_NAME_NORMALIZED_MAX_LENGTH),
    ),
  ];
}
