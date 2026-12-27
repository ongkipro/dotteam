import { activityListQuerySchema, type ActivityListResponse } from "@dotteam/shared/contracts/activity";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { Hono } from "hono";
import { z } from "zod";
import { ACTIVITY_LIST_RESOURCE, ACTIVITY_LIST_SORT, listActivity } from "../src/lib/integrations/activity-read";
import { CLIENT_JOURNEY_LEADER_ROLES } from "../src/lib/permissions/project-authority";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { readTextKeyedPage, withActorScope } from "./teams";

// Activity audit log route (`api.activity`, TASK-124, `B05-L2-01`,
// `B05-L2-03`). `worker/index.ts` mounts this sub-app at `/api/v1` after the
// member gate, so the path is relative to `/api/v1`. It is not in
// `PAT_SCOPE_ROUTES`: every token gets `403`.

export const activityApi = new Hono<WorkerEnv>();

/** Relative to `/api/v1`. */
export const ACTIVITY_PATH = "/activity" as const;

/**
 * `GET /api/v1/activity?transport&resourceType&from&to&cursor&limit`: every
 * event for the `owner`, events of visible projects for a Director or CTO,
 * `403` for Staff before any parameter is read.
 */
activityApi.get(
  ACTIVITY_PATH,
  withActorScope(async (c, _db, scope) => {
    if (!(CLIENT_JOURNEY_LEADER_ROLES as readonly string[]).includes(scope.role)) {
      return apiError(c, "FORBIDDEN");
    }
    const parsed = activityListQuerySchema.safeParse({
      transport: c.req.query("transport"),
      resourceType: c.req.query("resourceType"),
      from: c.req.query("from"),
      to: c.req.query("to"),
    });
    if (!parsed.success) {
      return apiError(c, "VALIDATION_FAILED", { fieldErrors: z.flattenError(parsed.error).fieldErrors as FieldErrors });
    }
    const query = parsed.data;
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: ACTIVITY_LIST_RESOURCE,
      filters: {
        role: scope.role,
        transport: query.transport,
        resourceType: query.resourceType,
        from: query.from,
        to: query.to,
      },
      sort: ACTIVITY_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listActivity(c.env.DB, scope, {
      query,
      after: page.after,
      fetchLimit: page.page.fetchLimit,
    });
    const body: ActivityListResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.occurredAt,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);
