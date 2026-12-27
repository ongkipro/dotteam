import {
  BLOCKER_ID_MAX_LENGTH,
  blockerListQuerySchema,
  type BlockerCommandResponse,
  type BlockerListResponse,
} from "@dotteam/shared/contracts/blockers";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createDb } from "../src/db/client";
import { readPageRequest } from "../src/lib/api/page-request";
import {
  raiseBlocker,
  resolveBlocker,
  updateBlocker,
  type BlockerCommandOutcome,
} from "../src/lib/blockers/blocker-commands";
import {
  BLOCKER_LIST_RESOURCE,
  BLOCKER_LIST_SORT,
  isProjectVisible,
  listProjectBlockers,
} from "../src/lib/blockers/blocker-read";
import { runCommand } from "../src/lib/integrations/dry-run";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Blocker routes (`api.blockers`): TASK-061 raise, mitigate, resolve and list.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/blockers/:blockerId`). Register routes at
// module top level; `app.route` copies them when `worker/index.ts` loads. An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.
//
// Every path below is a full, fixed-depth pattern (no wildcard), so it never
// shadows a `worker/tasks.ts` route such as `/tasks/:taskId` or a project
// route such as `/projects/:projectId`, and none of those shadows it.
export const blockersApi = new Hono<WorkerEnv>();

export const TASK_BLOCKERS_PATH = "/tasks/:taskId/blockers" as const;
export const BLOCKER_PATH = "/blockers/:blockerId" as const;
export const BLOCKER_RESOLVE_PATH = "/blockers/:blockerId/resolve" as const;
export const PROJECT_BLOCKERS_PATH = "/projects/:projectId/blockers" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function blockerCommandResponse(c: Context<WorkerEnv>, outcome: BlockerCommandOutcome, status: 200 | 201): Response {
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "TRANSITION_REJECTED":
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: BlockerCommandResponse = {
    ok: true,
    blocker: outcome.blocker,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

async function commandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  };
}

/** `POST /api/v1/tasks/:taskId/blockers` with an `Idempotency-Key` header; has a dry run. */
export async function handleRaiseBlocker(c: Context<WorkerEnv>): Promise<Response> {
  const command = { ...(await commandBase(c)), taskId: c.req.param("taskId") ?? "" };
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    raiseBlocker(d1, command),
  );
  return "dryRun" in result ? c.json(result.dryRun, 200) : blockerCommandResponse(c, result.outcome, 201);
}

/** `PATCH /api/v1/blockers/:blockerId` with the changed fields and `expectedVersion`. */
export async function handleUpdateBlocker(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await updateBlocker(c.env.DB, {
    ...(await commandBase(c)),
    blockerId: c.req.param("blockerId") ?? "",
  });
  return blockerCommandResponse(c, outcome, 200);
}

/** `POST /api/v1/blockers/:blockerId/resolve` with `{ resolutionReason, expectedVersion }`. */
export async function handleResolveBlocker(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await resolveBlocker(c.env.DB, {
    ...(await commandBase(c)),
    blockerId: c.req.param("blockerId") ?? "",
  });
  return blockerCommandResponse(c, outcome, 200);
}

/**
 * `GET /api/v1/projects/:projectId/blockers?status&cursor&limit`: a project
 * the caller cannot see is the same 404 as an absent one.
 */
export async function handleListProjectBlockers(c: Context<WorkerEnv>): Promise<Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  if (scope === null) {
    return apiError(c, "FORBIDDEN");
  }
  const projectId = c.req.param("projectId") ?? "";
  const visible =
    projectId.length > 0 && projectId.length <= BLOCKER_ID_MAX_LENGTH && (await isProjectVisible(db, scope, projectId));
  if (!visible) {
    return apiError(c, "NOT_FOUND");
  }
  const query = blockerListQuerySchema.safeParse({ status: c.req.query("status") });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
    });
  }
  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    {
      actorId: scope.userId,
      resource: BLOCKER_LIST_RESOURCE,
      filters: { projectId, status: query.data.status },
      sort: BLOCKER_LIST_SORT,
    },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  const { after, fetchLimit } = page.page;
  // A signed blocker cursor always carries the `followUpDate` text of its row.
  if (after !== null && typeof after.sortValue !== "string") {
    throw new Error("blocker list cursor without a text sort value");
  }
  const rows = await listProjectBlockers(db, scope, projectId, query.data, {
    after: after === null ? null : { id: after.id, sortValue: after.sortValue as string },
    fetchLimit,
  });
  const body: BlockerListResponse = await page.page.toPage(rows, (row) => ({
    sortValue: row.followUpDate,
    id: row.id,
  }));
  return c.json(body, 200);
}

blockersApi.post(TASK_BLOCKERS_PATH, handleRaiseBlocker);
blockersApi.patch(BLOCKER_PATH, handleUpdateBlocker);
blockersApi.post(BLOCKER_RESOLVE_PATH, handleResolveBlocker);
blockersApi.get(PROJECT_BLOCKERS_PATH, handleListProjectBlockers);
