import type {
  MemberCommandResponse,
  MemberOwnedProjectsResponse,
  ReassignProjectOwnerResponse,
} from "@dotteam/shared/contracts/member-admin";
import type { Context } from "hono";
import { findMemberTarget, readOwnedOpenProjects } from "../src/lib/offboarding/member-admin-read";
import { isPathId, type MemberAdminFailure } from "../src/lib/offboarding/member-admin-request";
import {
  changeMemberRole,
  reinstateMember,
  removeMember,
  suspendMember,
  type MemberCommand,
  type MemberCommandOutcome,
} from "../src/lib/offboarding/member-commands";
import { reassignProjectOwner } from "../src/lib/offboarding/owner-reassignment";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { withActorScope } from "./teams";

// Member administration routes (TASK-051, `identity.offboarding`,
// `domain.project-ownership`) behind the `/api/v1/*` session and
// active-member gate. Every route is `owner`-only, re-reads the caller's scope
// from D1 on this request (TASK-050) and addresses a member by user id; the
// `owner` membership itself is never a target (404). Commands take an
// `Idempotency-Key` header and run one TASK-036 guarded composite each.
// Unexpected errors reach `app.onError` (503).

export const API_MEMBER_OWNED_PROJECTS_PATH = "/api/v1/members/:userId/owned-projects" as const;
export const API_MEMBER_ROLE_PATH = "/api/v1/members/:userId/role" as const;
export const API_MEMBER_SUSPEND_PATH = "/api/v1/members/:userId/suspend" as const;
export const API_MEMBER_REINSTATE_PATH = "/api/v1/members/:userId/reinstate" as const;
export const API_MEMBER_REMOVE_PATH = "/api/v1/members/:userId/remove" as const;
export const API_PROJECT_OWNER_PATH = "/api/v1/projects/:projectId/owner" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/**
 * `GET /api/v1/members/:userId/owned-projects`: the open projects a member is
 * accountable owner of, for the suspend confirmation and removal transfers.
 */
export const handleMemberOwnedProjects = withActorScope(async (c, db, scope) => {
  // Authority before any lookup, so a non-owner learns nothing about the target.
  if (scope.role !== "owner") {
    return apiError(c, "FORBIDDEN");
  }
  const userId = c.req.param("userId") ?? "";
  const target = isPathId(userId) ? await findMemberTarget(db, userId) : null;
  if (target === null || target.role === "owner") {
    return apiError(c, "NOT_FOUND");
  }
  const body: MemberOwnedProjectsResponse = { ok: true, ...(await readOwnedOpenProjects(db, userId)) };
  return c.json(body, 200);
});

function failureResponse(c: Context<WorkerEnv>, outcome: MemberAdminFailure): Response {
  switch (outcome.code) {
    case "VALIDATION_FAILED":
      return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors, reason: outcome.reason });
    case "VERSION_CONFLICT":
    case "TRANSITION_REJECTED":
    case "IDEMPOTENCY_CONFLICT":
      return apiError(c, outcome.code, { reason: outcome.reason });
    default:
      return apiError(c, outcome.code);
  }
}

function memberCommandResponse(c: Context<WorkerEnv>, outcome: MemberCommandOutcome): Response {
  if (!outcome.ok) {
    return failureResponse(c, outcome);
  }
  const body: MemberCommandResponse = {
    ok: true,
    member: outcome.member,
    version: outcome.version,
    mutationId: outcome.mutationId,
    projects: outcome.projects,
  };
  // A replay answers exactly like the original command.
  return c.json(body, 200);
}

async function memberCommand(c: Context<WorkerEnv>): Promise<MemberCommand> {
  return {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
    userId: c.req.param("userId") ?? "",
  };
}

/** `PUT /api/v1/members/:userId/role` with `{ role, expectedVersion, transfers? }`. */
export async function handleChangeMemberRole(c: Context<WorkerEnv>): Promise<Response> {
  return memberCommandResponse(c, await changeMemberRole(c.env.DB, await memberCommand(c)));
}

/** `POST /api/v1/members/:userId/suspend` with `{ reason, expectedVersion }`. */
export async function handleSuspendMember(c: Context<WorkerEnv>): Promise<Response> {
  return memberCommandResponse(c, await suspendMember(c.env.DB, await memberCommand(c)));
}

/** `POST /api/v1/members/:userId/reinstate` with `{ expectedVersion }`. */
export async function handleReinstateMember(c: Context<WorkerEnv>): Promise<Response> {
  return memberCommandResponse(c, await reinstateMember(c.env.DB, await memberCommand(c)));
}

/** `POST /api/v1/members/:userId/remove` with `{ reason, expectedVersion, transfers }`. */
export async function handleRemoveMember(c: Context<WorkerEnv>): Promise<Response> {
  return memberCommandResponse(c, await removeMember(c.env.DB, await memberCommand(c)));
}

/** `PUT /api/v1/projects/:projectId/owner` with `{ ownerUserId, expectedVersion }`. */
export async function handleReassignProjectOwner(c: Context<WorkerEnv>): Promise<Response> {
  const outcome = await reassignProjectOwner(c.env.DB, {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText: await c.req.text(),
    projectId: c.req.param("projectId") ?? "",
  });
  if (!outcome.ok) {
    return failureResponse(c, outcome);
  }
  const body: ReassignProjectOwnerResponse = {
    ok: true,
    project: outcome.project,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, 200);
}
