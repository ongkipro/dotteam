import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  PROJECT_ID_MAX_LENGTH,
  projectListFiltersQuerySchema,
  type CreateProjectResponse,
  type ProjectDetailResponse,
  type ProjectListResponse,
  type ProjectSummaryResponse,
} from "@dotteam/shared/contracts/projects";
import type { Context } from "hono";
import { z } from "zod";
import { createDb, type DotteamDb } from "../src/db/client";
import { readPageRequest } from "../src/lib/api/page-request";
import { loadActorScope, type ActorScope } from "../src/lib/permissions/actor-scope";
import { createProject } from "../src/lib/projects/project-create";
import {
  PROJECT_LIST_RESOURCE,
  PROJECT_LIST_SORT,
  findProject,
  listProjects,
  summarizeProjects,
  type ProjectListFilters,
} from "../src/lib/projects/project-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Project routes (TASK-039, `api.projects`) behind the `/api/v1/*` session and
// active-member gate. Each request re-reads the actor scope from D1
// (TASK-050); reads apply the shared visibility predicate and writes go
// through the guarded create. Unexpected errors reach `app.onError` (503).

export const API_PROJECTS_PATH = "/api/v1/projects" as const;
/** Registered before `API_PROJECT_PATH`, so `summary` is never read as an id. */
export const API_PROJECT_SUMMARY_PATH = "/api/v1/projects/summary" as const;
export const API_PROJECT_PATH = "/api/v1/projects/:projectId" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

type ScopedHandler = (
  c: Context<WorkerEnv>,
  db: DotteamDb,
  scope: ActorScope,
) => Promise<Response>;

/** Loads the caller's scope; a member who became inactive after the gate gets 403. */
function withActorScope(handler: ScopedHandler) {
  return async (c: Context<WorkerEnv>): Promise<Response> => {
    const db = createDb(c.env.DB);
    const scope = await loadActorScope(db, c.get("principal").user.id);
    if (scope === null) {
      return apiError(c, "FORBIDDEN");
    }
    return handler(c, db, scope);
  };
}

const projectSummaryQuerySchema = projectListFiltersQuerySchema.pick({ archived: true });

/** `GET /api/v1/projects/summary?archived`: lifecycle, needs-owner and health counts. */
export const handleProjectSummary = withActorScope(async (c, db, scope) => {
  const query = projectSummaryQuerySchema.safeParse({ archived: c.req.query("archived") });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
    });
  }
  const body: ProjectSummaryResponse = { ok: true, summary: await summarizeProjects(db, scope, query.data) };
  return c.json(body, 200);
});

/** `GET /api/v1/projects?q&lifecycle&teamId&needsOwner&health&archived&cursor&limit`. */
export const handleListProjects = withActorScope(async (c, db, scope) => {
  const query = projectListFiltersQuerySchema.safeParse({
    q: c.req.query("q"),
    lifecycle: c.req.query("lifecycle"),
    teamId: c.req.query("teamId"),
    needsOwner: c.req.query("needsOwner"),
    health: c.req.query("health"),
    archived: c.req.query("archived"),
  });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
    });
  }
  const { q, lifecycle, teamId, needsOwner, health, archived } = query.data;
  const normalizedQ = q === undefined ? "" : normalizeName(q);
  const filters: ProjectListFilters = {
    q: normalizedQ === "" ? undefined : normalizedQ,
    lifecycle,
    teamId,
    needsOwner,
    health,
    archived,
  };

  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    {
      actorId: scope.userId,
      resource: PROJECT_LIST_RESOURCE,
      filters: { ...filters },
      sort: PROJECT_LIST_SORT,
    },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  const { after, fetchLimit } = page.page;
  // A signed project cursor always carries the `updatedAt` text of its row.
  if (after !== null && typeof after.sortValue !== "string") {
    throw new Error("project list cursor without a text sort value");
  }
  const rows = await listProjects(db, scope, filters, {
    after: after === null ? null : { id: after.id, sortValue: after.sortValue as string },
    fetchLimit,
  });
  const body: ProjectListResponse = await page.page.toPage(rows, (row) => ({
    sortValue: row.updatedAt,
    id: row.id,
  }));
  return c.json(body, 200);
});

/** `GET /api/v1/projects/:projectId`: hidden and absent projects are the same 404. */
export const handleGetProject = withActorScope(async (c, db, scope) => {
  const projectId = c.req.param("projectId") ?? "";
  const found =
    projectId.length > 0 && projectId.length <= PROJECT_ID_MAX_LENGTH
      ? await findProject(db, scope, projectId)
      : null;
  if (found === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: ProjectDetailResponse = { ok: true, project: found };
  return c.json(body, 200);
});

/** `POST /api/v1/projects` with an `Idempotency-Key` header. */
export async function handleCreateProject(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await createProject(c.env.DB, {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  });
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: CreateProjectResponse = {
    ok: true,
    project: outcome.project,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original create.
  return c.json(body, 201);
}
