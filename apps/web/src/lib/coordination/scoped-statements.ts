import type { SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { D1_MAX_BOUND_PARAMETERS } from "../../db/bound-parameters";

// Raw scoped reads of TASK-084 (search, Team Workspace, calendar, weekly
// summary, missing check-ins): statements are written as Drizzle `sql`
// fragments (so the TASK-050 `projectVisibility(scope)` fragment and every
// value stay bound parameters) and run as D1 prepared statements in one
// `d1.batch()` (one SQLite transaction, one snapshot). Drizzle's raw
// `db.all()` cannot join a `db.batch()`, hence this bridge. Each statement is
// checked against the D1 limit of 100 bound parameters before it is sent.

const dialect = new SQLiteAsyncDialect();

/** SQL text and parameters of `query`; throws when it binds more than D1 allows. */
export function renderScopedStatement(query: SQL): { sql: string; params: unknown[] } {
  const rendered = dialect.sqlToQuery(query);
  if (rendered.params.length > D1_MAX_BOUND_PARAMETERS) {
    throw new RangeError(
      `scoped read binds ${rendered.params.length} parameters, above the D1 limit of ${D1_MAX_BOUND_PARAMETERS}`,
    );
  }
  return rendered;
}

/** Runs `queries` in one D1 batch and returns each statement's rows in order. */
export async function readScopedRows<Rows extends readonly unknown[][]>(
  d1: D1Database,
  queries: { readonly [Index in keyof Rows]: SQL },
): Promise<Rows> {
  const statements = (queries as readonly SQL[]).map((query) => {
    const rendered = renderScopedStatement(query);
    return d1.prepare(rendered.sql).bind(...rendered.params);
  });
  const results = await d1.batch(statements);
  return results.map((result) => result.results) as unknown as Rows;
}
