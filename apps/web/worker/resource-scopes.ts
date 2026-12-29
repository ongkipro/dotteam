import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  resourceScopeListQuerySchema,
  resourceScopePeopleQuerySchema,
  type ResourceScopePeopleResponse,
} from "@dotteam/shared/contracts/resource-scope";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  SCOPE_PEOPLE_RESOURCE,
  SCOPE_PEOPLE_SORT,
  listResourceScopes,
  listScopePeople,
} from "../src/lib/permissions/scope-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { readTextKeyedPage } from "./teams";

// Scope and people lists of the pickers (`api.resource-scopes`, TASK-205),
// mounted by TASK-137 at `/api/v1` after the member gate. They belong to no
// module, and neither is in `PAT_SCOPE_ROUTES`: a token gets `403` at the gate.
// Then each answers in the order of `KP-R2`: request `422`, scope `404`. The
// statements of `scope-read.ts` decide what the actor reads.

export const resourceScopesApi = new Hono<WorkerEnv>();

export const RESOURCE_SCOPES_PATH = "/resource-scopes" as const;
export const RESOURCE_SCOPE_PEOPLE_PATH = "/resource-scopes/people" as const;

function invalidQuery(c: Context<WorkerEnv>, error: z.ZodError): Response {
  return apiError(c, "VALIDATION_FAILED", { fieldErrors: z.flattenError(error).fieldErrors as FieldErrors });
}

/** `GET /api/v1/resource-scopes?q&teamId`: the scopes the actor reads now; `q` finds what `truncated` leaves out. */
resourceScopesApi.get(RESOURCE_SCOPES_PATH, async (c) => {
  const parsed = resourceScopeListQuerySchema.safeParse(c.req.query());
  if (!parsed.success) {
    return invalidQuery(c, parsed.error);
  }
  const scopes = await listResourceScopes(c.env.DB, c.get("principal").user.id, parsed.data);
  // A member who became inactive after the gate gets its answer.
  return scopes === null ? apiError(c, "FORBIDDEN") : c.json(scopes, 200);
});

/** `GET /api/v1/resource-scopes/people?scopeType&teamId|projectId&q&cursor&limit`: the active readers of one scope. */
resourceScopesApi.get(RESOURCE_SCOPE_PEOPLE_PATH, async (c) => {
  // `readTextKeyedPage` reads these two; every other field is judged by the strict schema.
  const filters = { ...c.req.query() };
  delete filters.limit;
  delete filters.cursor;
  const parsed = resourceScopePeopleQuerySchema.safeParse(filters);
  if (!parsed.success) {
    return invalidQuery(c, parsed.error);
  }
  const query = parsed.data;
  const { scopeType, teamId, projectId, q } = query;
  const actorId = c.get("principal").user.id;
  const page = await readTextKeyedPage(c, {
    actorId,
    resource: SCOPE_PEOPLE_RESOURCE,
    filters: { scopeType, teamId, projectId, q: q === undefined ? undefined : normalizeName(q) },
    sort: SCOPE_PEOPLE_SORT,
  });
  if (!page.ok) {
    return page.response;
  }
  const people = await listScopePeople(c.env.DB, actorId, query, { after: page.after, fetchLimit: page.page.fetchLimit });
  if (people === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: ResourceScopePeopleResponse = await page.page.toPage(people, ({ name, id }) => ({ sortValue: name, id }));
  return c.json(body, 200);
});
