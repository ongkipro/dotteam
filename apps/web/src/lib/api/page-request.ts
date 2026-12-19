import {
  PAGE_CURSOR_INVALID_MESSAGE,
  pageQuerySchema,
  type FieldErrors,
  type Page,
} from "@dotteam/shared/contracts/common";
import { z } from "zod";
import {
  CursorSecretError,
  deriveCursorKey,
  signCursor,
  verifyCursor,
  type CursorPosition,
  type CursorScope,
} from "./cursor";

// List paging for Worker list endpoints (`api.pagination`): validates `limit`
// and `cursor`, verifies the cursor against the caller's scope, and signs the
// next cursor. Rows are always re-read under the caller's current permissions;
// a cursor only says where the previous page ended.

export interface PageRequest {
  limit: number;
  /** Rows to read: one more than `limit`, so the page knows whether more follow. */
  fetchLimit: number;
  /** Where the previous page ended; `null` on the first page. */
  after: CursorPosition | null;
  /** Trims `rows` (read with `fetchLimit`) to one page and signs its `nextCursor`. */
  toPage<Row>(
    rows: readonly Row[],
    positionOf: (row: Row) => CursorPosition,
  ): Promise<Page<Row>>;
}

export type PageRequestResult =
  | { ok: true; page: PageRequest }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "TEMPORARILY_UNAVAILABLE" };

export interface PageQueryInput {
  limit: string | undefined;
  cursor: string | undefined;
}

/**
 * Reads `limit` and `cursor` for one list request. An unusable
 * `BETTER_AUTH_SECRET` fails closed (`TEMPORARILY_UNAVAILABLE`) even on the
 * first page; an invalid limit or a malformed, altered or foreign cursor is
 * `VALIDATION_FAILED` with field errors.
 */
export async function readPageRequest(
  secret: string | undefined,
  input: PageQueryInput,
  scope: CursorScope,
): Promise<PageRequestResult> {
  let key: CryptoKey;
  try {
    key = await deriveCursorKey(secret);
  } catch (error) {
    if (error instanceof CursorSecretError) {
      console.error("cursor key unavailable", error.message);
      return { ok: false, code: "TEMPORARILY_UNAVAILABLE" };
    }
    throw error;
  }

  const parsed = pageQuerySchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: z.flattenError(parsed.error).fieldErrors as FieldErrors,
    };
  }
  const { limit, cursor } = parsed.data;

  let after: CursorPosition | null = null;
  if (cursor !== undefined) {
    after = await verifyCursor(key, scope, cursor);
    if (!after) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
      };
    }
  }

  return {
    ok: true,
    page: {
      limit,
      fetchLimit: limit + 1,
      after,
      async toPage(rows, positionOf) {
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        const nextCursor =
          rows.length > limit && last !== undefined
            ? await signCursor(key, scope, positionOf(last))
            : null;
        return { ok: true, items, nextCursor };
      },
    },
  };
}
