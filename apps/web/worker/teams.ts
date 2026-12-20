import type { TeamCommandResponse, TeamListResponse } from "@dotteam/shared/contracts/teams";
import type { Context } from "hono";
import { createDb, type DotteamDb } from "../src/db/client";
import type { CursorPosition, CursorScope } from "../src/lib/api/cursor";
import { readPageRequest, type PageRequest } from "../src/lib/api/page-request";
import { loadActorScope, type ActorScope } from "../src/lib/permissions/actor-scope";
import {
  addTeamMember,
  createTeam,
  removeTeamMember,
  renameTeam,
  type TeamCommandOutcome,
} from "../src/lib/teams/team-commands";
import { TEAM_LIST_RESOURCE, TEAM_LIST_SORT, listTeams } from "../src/lib/teams/team-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Team routes (TASK-040, `identity.teams`) behind the `/api/v1/*` session and
// active-member gate. Each request re-reads the actor scope from D1
// (TASK-050). Every active member lists teams; team commands are `owner`-only
// and go through one TASK-036 guarded mutation each. Unexpected errors reach
// `app.onError` (503).

export const API_TEAMS_PATH = "/api/v1/teams" as const;
export const API_TEAM_PATH = "/api/v1/teams/:teamId" as const;
export const API_TEAM_MEMBERS_PATH = "/api/v1/teams/:teamId/members" as const;
export const API_TEAM_MEMBER_PATH = "/api/v1/teams/:teamId/members/:userId" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

type ScopedHandler = (c: Context<WorkerEnv>, db: DotteamDb, scope: ActorScope) => Promise<Response>;

/** Loads the caller's scope; a member who became inactive after the gate gets 403. */
export function withActorScope(handler: ScopedHandler) {
  return async (c: Context<WorkerEnv>): Promise<Response> => {
    const db = createDb(c.env.DB);
    const scope = await loadActorScope(db, c.get("principal").user.id);
    if (scope === null) {
      return apiError(c, "FORBIDDEN");
    }
    return handler(c, db, scope);
  };
}

export type TextKeyedPage =
  | { ok: true; page: PageRequest; after: (CursorPosition & { sortValue: string }) | null }
  | { ok: false; response: Response };

/** Reads `limit` and `cursor` for a list whose signed sort value is always text. */
export async function readTextKeyedPage(c: Context<WorkerEnv>, scope: CursorScope): Promise<TextKeyedPage> {
  const page = await readPageRequest(
    c.env.BETTER_AUTH_SECRET,
    { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
    scope,
  );
  if (!page.ok) {
    return {
      ok: false,
      response:
        page.code === "VALIDATION_FAILED"
          ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
          : apiError(c, page.code),
    };
  }
  const { after } = page.page;
  // A cursor is only ever signed with the text sort value of its row.
  if (after !== null && typeof after.sortValue !== "string") {
    throw new Error(`${scope.resource} cursor without a text sort value`);
  }
  return {
    ok: true,
    page: page.page,
    after: after === null ? null : { id: after.id, sortValue: after.sortValue as string },
  };
}

/** `GET /api/v1/teams?cursor&limit`: every team; `version` only for the `owner`. */
export const handleListTeams = withActorScope(async (c, db, scope) => {
  const page = await readTextKeyedPage(c, {
    actorId: scope.userId,
    resource: TEAM_LIST_RESOURCE,
    filters: {},
    sort: TEAM_LIST_SORT,
  });
  if (!page.ok) {
    return page.response;
  }
  const rows = await listTeams(db, scope, { after: page.after, fetchLimit: page.page.fetchLimit });
  const listed = await page.page.toPage(rows, (row) => ({ sortValue: row.nameNormalized, id: row.item.id }));
  const body: TeamListResponse = { ...listed, items: listed.items.map((row) => row.item) };
  return c.json(body, 200);
});

function teamCommandResponse(c: Context<WorkerEnv>, outcome: TeamCommandOutcome, status: 200 | 201): Response {
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors, reason: outcome.reason });
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: TeamCommandResponse = {
    ok: true,
    team: outcome.team,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

function commandBase(c: Context<WorkerEnv>, bodyText: string) {
  return {
    actorId: c.get("principal").user.id,
    transport: "web" as const,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText,
  };
}

/** `POST /api/v1/teams` with an `Idempotency-Key` header. */
export async function handleCreateTeam(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await createTeam(c.env.DB, commandBase(c, await c.req.text()));
  return teamCommandResponse(c, outcome, 201);
}

/** `PATCH /api/v1/teams/:teamId` with `{ name, expectedVersion }`. */
export async function handleRenameTeam(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await renameTeam(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    teamId: c.req.param("teamId") ?? "",
  });
  return teamCommandResponse(c, outcome, 200);
}

/** `POST /api/v1/teams/:teamId/members` with `{ userId, expectedVersion }`. */
export async function handleAddTeamMember(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await addTeamMember(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    teamId: c.req.param("teamId") ?? "",
  });
  return teamCommandResponse(c, outcome, 200);
}

/** `DELETE /api/v1/teams/:teamId/members/:userId` with `{ expectedVersion }`. */
export async function handleRemoveTeamMember(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await removeTeamMember(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    teamId: c.req.param("teamId") ?? "",
    userId: c.req.param("userId") ?? "",
  });
  return teamCommandResponse(c, outcome, 200);
}
