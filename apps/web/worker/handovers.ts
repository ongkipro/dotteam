import type { HandoverAction } from "@dotteam/shared";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  handoverListQuerySchema,
  type HandoverCommandResponse,
  type HandoverDetailResponse,
  type HandoverListResponse,
} from "@dotteam/shared/contracts/handovers";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createDb } from "../src/db/client";
import { readPageRequest } from "../src/lib/api/page-request";
import {
  createHandover,
  isHandoverPathId,
  transitionHandoverCommand,
  updateHandover,
  type HandoverCommandOutcome,
} from "../src/lib/handovers/handover-commands";
import {
  HANDOVER_LIST_RESOURCE,
  HANDOVER_LIST_SORT,
  findHandoverDetail,
  listProjectHandovers,
  loadHandoverProject,
} from "../src/lib/handovers/handover-read";
import { loadActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Handover routes (`api.handovers`, TASK-082, AC-04, `B03-L2-08`): list and
// create per project, detail, edit, and the transitions offer, request
// changes, acknowledge, close and cancel.
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route. An unmatched path falls
// through to the TASK-035 `/api/*` 404 envelope. Every path is a full,
// fixed-depth pattern (no wildcard). A project or handover the caller cannot
// see is the same 404 as an absent one.

export const handoversApi = new Hono<WorkerEnv>();

export const PROJECT_HANDOVERS_PATH = "/projects/:projectId/handovers" as const;
export const HANDOVER_PATH = "/handovers/:handoverId" as const;

/** Transition path segment → shared action. */
export const HANDOVER_TRANSITION_PATHS = {
  offer: "/handovers/:handoverId/offer",
  request_changes: "/handovers/:handoverId/request-changes",
  acknowledge: "/handovers/:handoverId/acknowledge",
  close: "/handovers/:handoverId/close",
  cancel: "/handovers/:handoverId/cancel",
} as const satisfies Record<HandoverAction, string>;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

function handoverCommandResponse(c: Context<WorkerEnv>, outcome: HandoverCommandOutcome, status: 200 | 201): Response {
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
  const body: HandoverCommandResponse = {
    ok: true,
    handover: outcome.handover,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

async function commandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: "web" as const,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  };
}

/** `POST /api/v1/projects/:projectId/handovers` with an `Idempotency-Key` header. */
export async function handleCreateHandover(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await createHandover(c.env.DB, {
    ...(await commandBase(c)),
    projectId: c.req.param("projectId") ?? "",
  });
  return handoverCommandResponse(c, outcome, 201);
}

/** `PATCH /api/v1/handovers/:handoverId` with the changed fields and `expectedVersion`. */
export async function handleUpdateHandover(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await updateHandover(c.env.DB, {
    ...(await commandBase(c)),
    handoverId: c.req.param("handoverId") ?? "",
  });
  return handoverCommandResponse(c, outcome, 200);
}

/** `POST /api/v1/handovers/:handoverId/<action>` with `expectedVersion` (and `reason`). */
function handleTransition(action: HandoverAction) {
  return async (c: Context<WorkerEnv>): Promise<Response> => {
    const outcome = await transitionHandoverCommand(c.env.DB, {
      ...(await commandBase(c)),
      handoverId: c.req.param("handoverId") ?? "",
      action,
    });
    return handoverCommandResponse(c, outcome, 200);
  };
}

/** `GET /api/v1/handovers/:handoverId`: the handover with linked tasks and its event log. */
export async function handleGetHandover(c: Context<WorkerEnv>): Promise<Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  if (scope === null) {
    return apiError(c, "FORBIDDEN");
  }
  const handoverId = c.req.param("handoverId");
  const detail = isHandoverPathId(handoverId) ? await findHandoverDetail(db, scope, handoverId) : null;
  if (detail === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: HandoverDetailResponse = { ok: true, handover: detail };
  return c.json(body, 200);
}

/** `GET /api/v1/projects/:projectId/handovers?status&cursor&limit`, newest first. */
export async function handleListProjectHandovers(c: Context<WorkerEnv>): Promise<Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  if (scope === null) {
    return apiError(c, "FORBIDDEN");
  }
  const projectId = c.req.param("projectId");
  const visible = isHandoverPathId(projectId) && (await loadHandoverProject(db, scope, projectId)) !== null;
  if (!visible) {
    return apiError(c, "NOT_FOUND");
  }
  const query = handoverListQuerySchema.safeParse({ status: c.req.query("status") });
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
      resource: HANDOVER_LIST_RESOURCE,
      filters: { projectId, status: query.data.status },
      sort: HANDOVER_LIST_SORT,
    },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  const { after, fetchLimit } = page.page;
  // A signed handover cursor always carries the `createdAt` text of its row.
  if (after !== null && typeof after.sortValue !== "string") {
    throw new Error("handover list cursor without a text sort value");
  }
  const rows = await listProjectHandovers(db, scope, projectId, query.data, {
    after: after === null ? null : { id: after.id, sortValue: after.sortValue as string },
    fetchLimit,
  });
  const body: HandoverListResponse = await page.page.toPage(rows, (row) => ({
    sortValue: row.createdAt,
    id: row.id,
  }));
  return c.json(body, 200);
}

handoversApi.get(PROJECT_HANDOVERS_PATH, handleListProjectHandovers);
handoversApi.post(PROJECT_HANDOVERS_PATH, handleCreateHandover);
handoversApi.get(HANDOVER_PATH, handleGetHandover);
handoversApi.patch(HANDOVER_PATH, handleUpdateHandover);
for (const [action, path] of Object.entries(HANDOVER_TRANSITION_PATHS) as [HandoverAction, string][]) {
  handoversApi.post(path, handleTransition(action));
}
