import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { searchQuerySchema, type SearchResponse } from "@dotteam/shared/contracts/search";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createDb } from "../src/db/client";
import { readPageRequest } from "../src/lib/api/page-request";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import {
  SEARCH_RESOURCE,
  SEARCH_SORT,
  searchAfterFrom,
  searchCursorFilters,
  searchPositionOf,
  searchVisibleRecords,
} from "../src/lib/search/search-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Global search route (`api.search`, TASK-084, AC-01, AC-14, `B03-L1-05`,
// `B03-L2-12`): `GET /api/v1/search?q&type&projectId&teamId&includeClosed&cursor&limit`.
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route. An unmatched path falls
// through to the TASK-035 `/api/*` 404 envelope. Results, counts and snippets
// come only from projects the caller sees now (`search-read.ts`); the cursor
// binds the actor, the query and the actor's role and teams, so it is refused
// (422) after a team removal or role change.

export const searchApi = new Hono<WorkerEnv>();

export const SEARCH_PATH = "/search" as const;

/** `GET /api/v1/search`: one page of scoped results with per-kind counts. */
export async function handleSearch(c: Context<WorkerEnv>): Promise<Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  if (scope === null) {
    return apiError(c, "FORBIDDEN");
  }
  const parsed = searchQuerySchema.safeParse({
    q: c.req.query("q"),
    type: c.req.query("type"),
    projectId: c.req.query("projectId"),
    teamId: c.req.query("teamId"),
    includeClosed: c.req.query("includeClosed"),
  });
  if (!parsed.success) {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: z.flattenError(parsed.error).fieldErrors as FieldErrors,
    });
  }
  const query = parsed.data;
  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    { actorId: scope.userId, resource: SEARCH_RESOURCE, filters: searchCursorFilters(scope, query), sort: SEARCH_SORT },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  const { after, fetchLimit } = page.page;
  const searchAfter = after === null ? null : searchAfterFrom(after);
  // A signed search cursor always carries `[updatedAt, kind]`.
  if (after !== null && searchAfter === null) {
    throw new Error("search cursor without an [updatedAt, kind] sort value");
  }
  const result = await searchVisibleRecords(c.env.DB, scope, query, { after: searchAfter, fetchLimit });
  const pageBody = await page.page.toPage(result.items, searchPositionOf);
  const body: SearchResponse = { ...pageBody, counts: result.counts };
  return c.json(body, 200);
}

searchApi.get(SEARCH_PATH, handleSearch);
