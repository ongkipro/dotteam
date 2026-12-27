import {
  checkinListQuerySchema,
  projectUpdateListQuerySchema,
  updateSuggestionsQuerySchema,
  type CheckinCommandResponse,
  type CheckinListResponse,
  type ProjectUpdateDetailResponse,
  type ProjectUpdateListResponse,
  type UpdateCommandResponse,
  type UpdateSuggestionsResponse,
} from "@dotteam/shared/contracts/updates";
import { Hono, type Context } from "hono";
import { createDb } from "../src/db/client";
import { readPageRequest, type PageRequest } from "../src/lib/api/page-request";
import { putTodayCheckin } from "../src/lib/checkins/checkin-commands";
import {
  CHECKIN_LIST_RESOURCE,
  CHECKIN_LIST_SORT,
  canReadCheckinsOf,
  checkinPosition,
  listCheckins,
  readCheckinToday,
} from "../src/lib/checkins/checkin-read";
import { runCommand } from "../src/lib/integrations/dry-run";
import { loadActorScope, type ActorScope } from "../src/lib/permissions/actor-scope";
import {
  createUpdate,
  editUpdate,
  postUpdate,
  type UpdateCommandOutcome,
} from "../src/lib/updates/update-commands";
import {
  DRAFT_UPDATE_SORT,
  POSTED_UPDATE_SORT,
  PROJECT_UPDATE_LIST_RESOURCE,
  UPDATE_FEED_RESOURCE,
  findUpdateDetail,
  isUpdateProjectVisible,
  listUpdates,
  updatePosition,
} from "../src/lib/updates/update-read";
import { isUpdatePathId, requestFieldErrors } from "../src/lib/updates/update-request";
import { loadUpdateSuggestions } from "../src/lib/updates/update-suggestions";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Project update and daily check-in routes (`api.updates`): TASK-064.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/updates/:updateId`). Register routes at
// module top level; `app.route` copies them when `worker/index.ts` loads. An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.
//
// Every path is a full, fixed-depth pattern (no wildcard), so none shadows a
// `worker/comments.ts` route (`/updates/:updateId/comments`) or a project or
// blocker route, and none of those shadows these. Each request re-reads the
// actor scope and the project or update through the TASK-050 predicate, on
// every page; hidden, absent and another author's draft are the same 404.
export const updatesApi = new Hono<WorkerEnv>();

/** Relative to `/api/v1`. */
export const PROJECT_UPDATES_PATH = "/projects/:projectId/updates" as const;
export const PROJECT_UPDATE_SUGGESTIONS_PATH = "/projects/:projectId/updates/suggestions" as const;
export const UPDATES_PATH = "/updates" as const;
export const UPDATE_PATH = "/updates/:updateId" as const;
export const UPDATE_POST_PATH = "/updates/:updateId/post" as const;
export const CHECKINS_PATH = "/checkins" as const;
export const CHECKIN_TODAY_PATH = "/checkins/today" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

async function commandBase(c: Context<WorkerEnv>) {
  return {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
  };
}

function updateCommandResponse(c: Context<WorkerEnv>, outcome: UpdateCommandOutcome, status: 200 | 201): Response {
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
  const body: UpdateCommandResponse = {
    ok: true,
    update: outcome.update,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

/** The active actor's scope, or the 403 envelope. */
async function actorScope(c: Context<WorkerEnv>): Promise<{ db: ReturnType<typeof createDb>; scope: ActorScope } | Response> {
  const db = createDb(c.env.DB);
  const scope = await loadActorScope(db, c.get("principal").user.id);
  return scope === null ? apiError(c, "FORBIDDEN") : { db, scope };
}

/** `readPageRequest` with its failures as envelopes. */
async function pageRequest(
  c: Context<WorkerEnv>,
  scope: ActorScope,
  resource: string,
  filters: Readonly<Record<string, unknown>>,
  sort: string,
): Promise<PageRequest | Response> {
  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    { actorId: scope.userId, resource, filters, sort },
  );
  if (!page.ok) {
    return page.code === "VALIDATION_FAILED"
      ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
      : apiError(c, page.code);
  }
  return page.page;
}

/** The text sort value of a signed cursor; every update and check-in cursor carries one. */
function textAfter(page: PageRequest): { id: string; sortValue: string } | null {
  const { after } = page;
  if (after === null) {
    return null;
  }
  if (typeof after.sortValue !== "string") {
    throw new Error("update or check-in list cursor without a text sort value");
  }
  return { id: after.id, sortValue: after.sortValue };
}

/** `POST /api/v1/projects/:projectId/updates` with an `Idempotency-Key` header: a new draft; has a dry run. */
export async function handleCreateUpdate(c: Context<WorkerEnv>): Promise<Response> {
  const command = { ...(await commandBase(c)), projectId: c.req.param("projectId") ?? "" };
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    createUpdate(d1, command),
  );
  return "dryRun" in result ? c.json(result.dryRun, 200) : updateCommandResponse(c, result.outcome, 201);
}

/** `PATCH /api/v1/updates/:updateId`: the author edits a draft or amends a posted update. */
export async function handleEditUpdate(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await editUpdate(c.env.DB, { ...(await commandBase(c)), updateId: c.req.param("updateId") ?? "" });
  return updateCommandResponse(c, outcome, 200);
}

/** `POST /api/v1/updates/:updateId/post` with `{ expectedVersion }`. */
export async function handlePostUpdate(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await postUpdate(c.env.DB, { ...(await commandBase(c)), updateId: c.req.param("updateId") ?? "" });
  return updateCommandResponse(c, outcome, 200);
}

/** `GET /api/v1/updates/:updateId`: a posted update, or the caller's own draft, with its revisions. */
export async function handleGetUpdate(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  const updateId = c.req.param("updateId");
  const update = isUpdatePathId(updateId) ? await findUpdateDetail(actor.db, actor.scope, updateId) : null;
  if (update === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: ProjectUpdateDetailResponse = { ok: true, update };
  return c.json(body, 200);
}

/** `GET /api/v1/projects/:projectId/updates?status&cursor&limit`. */
export async function handleListProjectUpdates(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  const { db, scope } = actor;
  const projectId = c.req.param("projectId");
  if (!isUpdatePathId(projectId) || !(await isUpdateProjectVisible(db, scope, projectId))) {
    return apiError(c, "NOT_FOUND");
  }
  const query = projectUpdateListQuerySchema.safeParse({ status: c.req.query("status") });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: requestFieldErrors(query.error) });
  }
  const { status } = query.data;
  const page = await pageRequest(
    c,
    scope,
    PROJECT_UPDATE_LIST_RESOURCE,
    { projectId, status },
    status === "posted" ? POSTED_UPDATE_SORT : DRAFT_UPDATE_SORT,
  );
  if (page instanceof Response) {
    return page;
  }
  const rows = await listUpdates(db, scope, { projectId, status, after: textAfter(page), fetchLimit: page.fetchLimit });
  const body: ProjectUpdateListResponse = await page.toPage(rows, updatePosition);
  return c.json(body, 200);
}

/** `GET /api/v1/updates?cursor&limit`: posted updates across every project the caller sees. */
export async function handleListUpdates(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  const { db, scope } = actor;
  const page = await pageRequest(c, scope, UPDATE_FEED_RESOURCE, {}, POSTED_UPDATE_SORT);
  if (page instanceof Response) {
    return page;
  }
  const rows = await listUpdates(db, scope, { status: "posted", after: textAfter(page), fetchLimit: page.fetchLimit });
  const body: ProjectUpdateListResponse = await page.toPage(rows, updatePosition);
  return c.json(body, 200);
}

/** `GET /api/v1/projects/:projectId/updates/suggestions?periodStart&periodEnd`. */
export async function handleUpdateSuggestions(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  const { db, scope } = actor;
  const projectId = c.req.param("projectId");
  if (!isUpdatePathId(projectId) || !(await isUpdateProjectVisible(db, scope, projectId))) {
    return apiError(c, "NOT_FOUND");
  }
  const query = updateSuggestionsQuerySchema.safeParse({
    periodStart: c.req.query("periodStart"),
    periodEnd: c.req.query("periodEnd"),
  });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: requestFieldErrors(query.error) });
  }
  const suggestions = await loadUpdateSuggestions(db, scope, projectId, query.data);
  const body: UpdateSuggestionsResponse = { ok: true, ...query.data, ...suggestions };
  return c.json(body, 200);
}

/** `GET /api/v1/checkins/today`: the server's WIB date, the prompt, the auto list and any check-in. */
export async function handleGetTodayCheckin(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  return c.json(await readCheckinToday(actor.db, actor.scope, Date.now()), 200);
}

/** `PUT /api/v1/checkins/today` with an `Idempotency-Key` header: create (201) or amend (200); has a dry run. */
export async function handlePutTodayCheckin(c: Context<WorkerEnv>): Promise<Response> {
  const command = await commandBase(c);
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    putTodayCheckin(d1, command),
  );
  if ("dryRun" in result) {
    return c.json(result.dryRun, 200);
  }
  const { outcome } = result;
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "VERSION_CONFLICT":
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, outcome.reason === undefined ? {} : { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: CheckinCommandResponse = {
    ok: true,
    checkin: outcome.checkin,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, outcome.created ? 201 : 200);
}

/** `GET /api/v1/checkins?userId&cursor&limit`: the member, `owner`, or a Director/CTO sharing a team. */
export async function handleListCheckins(c: Context<WorkerEnv>): Promise<Response> {
  const actor = await actorScope(c);
  if (actor instanceof Response) {
    return actor;
  }
  const { db, scope } = actor;
  const query = checkinListQuerySchema.safeParse({ userId: c.req.query("userId") });
  if (!query.success) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: requestFieldErrors(query.error) });
  }
  const { userId } = query.data;
  if (!(await canReadCheckinsOf(db, scope, userId))) {
    return apiError(c, "NOT_FOUND");
  }
  const page = await pageRequest(c, scope, CHECKIN_LIST_RESOURCE, { userId }, CHECKIN_LIST_SORT);
  if (page instanceof Response) {
    return page;
  }
  const rows = await listCheckins(db, scope, userId, { after: textAfter(page), fetchLimit: page.fetchLimit });
  const body: CheckinListResponse = await page.toPage(rows, checkinPosition);
  return c.json(body, 200);
}

updatesApi.get(PROJECT_UPDATE_SUGGESTIONS_PATH, handleUpdateSuggestions);
updatesApi.get(PROJECT_UPDATES_PATH, handleListProjectUpdates);
updatesApi.post(PROJECT_UPDATES_PATH, handleCreateUpdate);
updatesApi.get(UPDATES_PATH, handleListUpdates);
updatesApi.get(UPDATE_PATH, handleGetUpdate);
updatesApi.patch(UPDATE_PATH, handleEditUpdate);
updatesApi.post(UPDATE_POST_PATH, handlePostUpdate);
updatesApi.get(CHECKIN_TODAY_PATH, handleGetTodayCheckin);
updatesApi.put(CHECKIN_TODAY_PATH, handlePutTodayCheckin);
updatesApi.get(CHECKINS_PATH, handleListCheckins);
