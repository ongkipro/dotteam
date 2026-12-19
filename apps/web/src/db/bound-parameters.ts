// Cloudflare D1 rejects any single statement with more than 100 bound
// parameters, so multi-row inserts and `IN (...)` lists must be split.
export const D1_MAX_BOUND_PARAMETERS = 100;

export interface BoundParameterBudget {
  /** Bound parameters one item adds to the statement (row columns, IN ids). */
  boundParametersPerItem: number;
  /** Bound parameters the statement uses regardless of chunk size. */
  fixedBoundParameters?: number;
}

/** Largest number of items one statement can carry within the D1 limit. */
export function maxItemsPerStatement({
  boundParametersPerItem,
  fixedBoundParameters = 0,
}: BoundParameterBudget): number {
  if (!Number.isSafeInteger(boundParametersPerItem) || boundParametersPerItem < 1) {
    throw new RangeError(
      `boundParametersPerItem must be a positive integer, got ${boundParametersPerItem}`,
    );
  }
  if (!Number.isSafeInteger(fixedBoundParameters) || fixedBoundParameters < 0) {
    throw new RangeError(
      `fixedBoundParameters must be a non-negative integer, got ${fixedBoundParameters}`,
    );
  }
  const itemsPerStatement = Math.floor(
    (D1_MAX_BOUND_PARAMETERS - fixedBoundParameters) / boundParametersPerItem,
  );
  if (itemsPerStatement < 1) {
    throw new RangeError(
      `one item needs ${fixedBoundParameters + boundParametersPerItem} bound parameters, above the D1 limit of ${D1_MAX_BOUND_PARAMETERS}`,
    );
  }
  return itemsPerStatement;
}

/** Splits items into consecutive chunks that each fit one D1 statement. */
export function chunkByBoundParameters<TItem>(
  items: readonly TItem[],
  budget: BoundParameterBudget,
): TItem[][] {
  const size = maxItemsPerStatement(budget);
  const chunks: TItem[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/** Throws when a built statement exceeds the D1 bound-parameter limit. */
export function assertWithinD1BoundParameterLimit(boundParameterCount: number): void {
  if (boundParameterCount > D1_MAX_BOUND_PARAMETERS) {
    throw new RangeError(
      `statement binds ${boundParameterCount} parameters, above the D1 limit of ${D1_MAX_BOUND_PARAMETERS}`,
    );
  }
}
