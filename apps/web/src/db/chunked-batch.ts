import type { BatchItem } from "drizzle-orm/batch";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import {
  assertWithinD1BoundParameterLimit,
  chunkByBoundParameters,
  type BoundParameterBudget,
} from "./bound-parameters";

type ChunkStatement = BatchItem<"sqlite"> & {
  toSQL(): { params: unknown[] };
};

/**
 * Builds one statement per chunk and runs all of them in a single D1 `batch()`
 * (one SQLite transaction: every chunk commits or none does). Each built
 * statement's actual bound-parameter count is checked against the D1 limit
 * before anything executes, so a wrong budget (for example a literal column
 * default Drizzle binds as a parameter) fails loudly instead of at D1.
 * Returns one result per chunk, in chunk order.
 */
export async function batchInChunks<
  TSchema extends Record<string, unknown>,
  TItem,
  TStatement extends ChunkStatement,
>(
  db: DrizzleD1Database<TSchema>,
  items: readonly TItem[],
  budget: BoundParameterBudget,
  buildStatement: (chunk: TItem[]) => TStatement,
): Promise<TStatement["_"]["result"][]> {
  const chunks = chunkByBoundParameters(items, budget);
  const statements = chunks.map((chunk) => {
    const statement = buildStatement(chunk);
    assertWithinD1BoundParameterLimit(statement.toSQL().params.length);
    return statement;
  });
  const [first, ...rest] = statements;
  if (first === undefined) {
    return [];
  }
  return db.batch([first, ...rest]);
}
