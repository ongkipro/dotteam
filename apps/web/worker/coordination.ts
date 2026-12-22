import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  MISSING_CHECKINS_DATE_MESSAGE,
  WEEK_START_MESSAGE,
  calendarQuerySchema,
  missingCheckinsQuerySchema,
  weeklySummaryQuerySchema,
  type CalendarResponse,
  type MissingCheckinsResponse,
  type TeamWorkspaceListResponse,
  type TeamWorkspaceResponse,
  type WeeklySummaryResponse,
} from "@dotteam/shared/contracts/coordination";
import { PROJECT_ID_MAX_LENGTH } from "@dotteam/shared/contracts/projects";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createDb } from "../src/db/client";
import { readCalendar } from "../src/lib/coordination/calendar-read";
import { canReadMissingCheckins, readMissingCheckins } from "../src/lib/coordination/missing-checkins-read";
import { findTeamWorkspace, listTeamWorkspaces } from "../src/lib/coordination/team-workspace-read";
import { readWeeklySummary } from "../src/lib/coordination/weekly-summary-read";
import { loadActorScope, type ActorScope } from "../src/lib/permissions/actor-scope";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";

// Coordination routes (`domain.team-workspace`, `domain.calendar`,
// `domain.weekly-summary`, TASK-084, AC-01, AC-14, AC-15, `B03-L2-01`,
// `B03-L2-11`, `B03-L2-13`): Team Workspace list and detail, the WIB
// calendar, the weekly summary and missing check-ins. All are reads; every
// count and row passes the reader's scope in SQL (`src/lib/coordination/`).
// Pre-mounted by TASK-078 (`B03-L1-06`) so each Batch 03 API lane edits only
// this file: `worker/index.ts` mounts this sub-app at `/api/v1` after the
// session and active-member gate, so every route registered here is gated and
// its path is relative to `/api/v1`. A new collection path never sits one
// segment below another module's `/:id` route (the weekly summary is not
// under `/updates/`, where `GET /updates/:updateId` would capture it). An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.

export const coordinationApi = new Hono<WorkerEnv>();

export const TEAM_WORKSPACES_PATH = "/team-workspaces" as const;
export const TEAM_WORKSPACE_PATH = "/team-workspaces/:teamId" as const;
export const CALENDAR_PATH = "/calendar" as const;
export const WEEKLY_SUMMARY_PATH = "/weekly-summary" as const;
export const MISSING_CHECKINS_PATH = "/checkins/missing" as const;

type ScopedHandler = (c: Context<WorkerEnv>, scope: ActorScope) => Promise<Response>;

/** Loads the caller's scope; a member who became inactive after the gate gets 403. */
function withActorScope(handler: ScopedHandler) {
  return async (c: Context<WorkerEnv>): Promise<Response> => {
    const scope = await loadActorScope(createDb(c.env.DB), c.get("principal").user.id);
    if (scope === null) {
      return apiError(c, "FORBIDDEN");
    }
    return handler(c, scope);
  };
}

function validationFailed(c: Context<WorkerEnv>, error: z.ZodError): Response {
  return apiError(c, "VALIDATION_FAILED", {
    fieldErrors: z.flattenError(error).fieldErrors as FieldErrors,
  });
}

/** `GET /api/v1/team-workspaces`: `owner` every team, others their own teams. */
export const handleListTeamWorkspaces = withActorScope(async (c, scope) => {
  const body: TeamWorkspaceListResponse = { ok: true, items: await listTeamWorkspaces(c.env.DB, scope) };
  return c.json(body, 200);
});

/** `GET /api/v1/team-workspaces/:teamId`: an absent team and one outside the reader's teams are the same 404. */
export const handleGetTeamWorkspace = withActorScope(async (c, scope) => {
  const teamId = c.req.param("teamId") ?? "";
  const workspace =
    teamId.length > 0 && teamId.length <= PROJECT_ID_MAX_LENGTH ? await findTeamWorkspace(c.env.DB, scope, teamId) : null;
  if (workspace === null) {
    return apiError(c, "NOT_FOUND");
  }
  const body: TeamWorkspaceResponse = { ok: true, workspace };
  return c.json(body, 200);
});

/** `GET /api/v1/calendar?from&to&projectId&teamId`: at most 93 WIB days, inclusive. */
export const handleCalendar = withActorScope(async (c, scope) => {
  const parsed = calendarQuerySchema.safeParse({
    from: c.req.query("from"),
    to: c.req.query("to"),
    projectId: c.req.query("projectId"),
    teamId: c.req.query("teamId"),
  });
  if (!parsed.success) {
    return validationFailed(c, parsed.error);
  }
  const body: CalendarResponse = { ok: true, calendar: await readCalendar(c.env.DB, scope, parsed.data) };
  return c.json(body, 200);
});

/** `GET /api/v1/weekly-summary?weekStart`: a Monday not after the current WIB week. */
export const handleWeeklySummary = withActorScope(async (c, scope) => {
  const parsed = weeklySummaryQuerySchema.safeParse({ weekStart: c.req.query("weekStart") });
  if (!parsed.success) {
    return validationFailed(c, parsed.error);
  }
  const outcome = await readWeeklySummary(c.env.DB, scope, parsed.data.weekStart);
  if (!outcome.ok) {
    return apiError(c, "VALIDATION_FAILED", { fieldErrors: { weekStart: [WEEK_START_MESSAGE] } });
  }
  const body: WeeklySummaryResponse = { ok: true, summary: outcome.summary };
  return c.json(body, 200);
});

/** `GET /api/v1/checkins/missing?date`: `owner`, Director and CTO only (`Staff` 403 before any validation). */
export const handleMissingCheckins = withActorScope(async (c, scope) => {
  if (!canReadMissingCheckins(scope)) {
    return apiError(c, "FORBIDDEN");
  }
  const parsed = missingCheckinsQuerySchema.safeParse({ date: c.req.query("date") });
  if (!parsed.success) {
    return validationFailed(c, parsed.error);
  }
  const outcome = await readMissingCheckins(c.env.DB, scope, parsed.data.date);
  if (!outcome.ok) {
    return outcome.code === "FORBIDDEN"
      ? apiError(c, "FORBIDDEN")
      : apiError(c, "VALIDATION_FAILED", { fieldErrors: { date: [MISSING_CHECKINS_DATE_MESSAGE] } });
  }
  const body: MissingCheckinsResponse = { ok: true, missingCheckins: outcome.missingCheckins };
  return c.json(body, 200);
});

coordinationApi.get(TEAM_WORKSPACES_PATH, handleListTeamWorkspaces);
coordinationApi.get(TEAM_WORKSPACE_PATH, handleGetTeamWorkspace);
coordinationApi.get(CALENDAR_PATH, handleCalendar);
coordinationApi.get(WEEKLY_SUMMARY_PATH, handleWeeklySummary);
coordinationApi.get(MISSING_CHECKINS_PATH, handleMissingCheckins);
