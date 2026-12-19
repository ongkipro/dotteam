import { sql, type SQL } from "drizzle-orm";
import { check, type SQLiteColumn } from "drizzle-orm/sqlite-core";

// DEC-029: every SQLite/D1 text timestamp is a UTC ISO-8601 instant with 'T' and
// 'Z' and second precision, so string comparison equals chronological order.
// Never use space-delimited datetime('now', ...) or CURRENT_TIMESTAMP.
export const UTC_ISO_FORMAT_SQL_TEXT = "'%Y-%m-%dT%H:%M:%SZ'";
const UTC_ISO_FORMAT_SQL = sql.raw(UTC_ISO_FORMAT_SQL_TEXT);

/** Raw SQL text of the current UTC instant, for hand-written D1 prepared statements. */
export const UTC_ISO_NOW_SQL_TEXT = `strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now')`;

/** Column default and insert value for the current UTC instant. */
export const utcNowIsoSql: SQL = sql`(strftime(${UTC_ISO_FORMAT_SQL}, 'now'))`;

/**
 * Range-predicate bound relative to now, for example `'-24 hours'`.
 * The modifier is a bound parameter, never interpolated into SQL text.
 */
export function utcIsoShiftedFromNowSql(modifier: string): SQL {
  return sql`strftime(${UTC_ISO_FORMAT_SQL}, 'now', ${modifier})`;
}

/**
 * CHECK constraint rejecting any non-NULL value that is not already in the
 * DEC-029 canonical form: the value must round-trip through strftime unchanged,
 * which rejects space-delimited, millisecond, offset, invalid-date and non-date
 * text. A GLOB pattern is not used because D1 caps LIKE/GLOB patterns at 50 bytes.
 */
export function utcIsoTimestampCheck(name: string, column: SQLiteColumn) {
  const value = sql.identifier(column.name);
  return check(name, sql`${value} IS strftime(${UTC_ISO_FORMAT_SQL}, ${value})`);
}
