import {
  MEMBER_ADMIN_REASONS,
  reassignProjectOwnerRequestSchema,
} from "@dotteam/shared/contracts/member-admin";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import { projectTeam } from "../../db/schema";
import {
  prepareGuardedMutation,
  type GuardedMutationResult,
  type GuardedUpdateCommandStep,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { checkAccountableOwnerEligibility } from "../permissions/project-authority";
import { OWNER_NOT_ELIGIBLE_MESSAGE } from "../projects/project-create";
import { findProject } from "../projects/project-read";
import { findProjectStates } from "./member-admin-read";
import {
  idempotencyConflict,
  invalid,
  isPathId,
  parseOwnerCommand,
  type MemberAdminFailure,
  type OwnerCommandInput,
} from "./member-admin-request";

// Accountable project owner reassignment (TASK-051, `domain.project-ownership`,
// AC-02, DEC-020, docs/spec/09 Batch 01 rules). `PUT
// /api/v1/projects/:projectId/owner` and every removal or demotion transfer
// use the same step: set `owner_user_id`, clear `needs_owner`, keep the
// lifecycle, and AND the `eligible_project_owner_of_row` condition into the
// root UPDATE, so a new owner suspended, demoted or removed from every
// participating team after the pre-check is refused inside the writing
// transaction. Order of checks: the caller's current `owner` authority (403),
// key and body (422), a path id that names no project (404), then the guard
// (inactive actor 403, replay or payload conflict), a stale version (409), a
// closed project (422 `TRANSITION_REJECTED` `PROJECT_CLOSED`) and the
// eligibility condition (422 `ownerUserId`).

export const PROJECT_OWNER_REASSIGNED_OPERATION = "project.owner_reassigned";

const CLOSED_LIFECYCLES: readonly string[] = ["completed", "canceled"];

export function isClosedLifecycle(lifecycle: string): boolean {
  return CLOSED_LIFECYCLES.includes(lifecycle);
}

/**
 * The guarded step that hands `projectId` to `ownerUserId`: clears
 * `needs_owner`, keeps the lifecycle, and only writes while `ownerUserId` is
 * an eligible accountable owner of that project.
 */
export function ownerTransferStep(
  projectId: string,
  expectedVersion: number,
  ownerUserId: string,
): GuardedUpdateCommandStep<"project"> {
  return {
    resourceTable: "project",
    resourceId: projectId,
    expectedVersion,
    changes: { owner_user_id: ownerUserId, needs_owner: 0 },
    rootConditions: [{ kind: "eligible_project_owner_of_row", userId: ownerUserId }],
  };
}

/** Why `ownerUserId` cannot own `projectId`, in the TASK-050 rule's own words. */
export async function ownerIneligibilityMessage(
  db: DotteamDb,
  ownerUserId: string,
  projectId: string,
): Promise<string> {
  const teams = await db
    .select({ teamId: projectTeam.teamId })
    .from(projectTeam)
    .where(eq(projectTeam.projectId, projectId));
  const recheck = checkAccountableOwnerEligibility(
    await loadActorScope(db, ownerUserId),
    teams.map((row) => row.teamId),
  );
  return recheck.ok ? OWNER_NOT_ELIGIBLE_MESSAGE : recheck.error.message;
}

export interface ReassignProjectOwnerCommand extends OwnerCommandInput {
  /** From the path. */
  projectId: string;
}

export type ReassignProjectOwnerOutcome =
  | {
      ok: true;
      /** `true` when a committed reassignment with the same key and payload was returned. */
      replayed: boolean;
      project: ProjectDetail;
      version: number;
      mutationId: string;
    }
  | MemberAdminFailure;

const PROJECT_CLOSED: MemberAdminFailure = {
  ok: false,
  code: "TRANSITION_REJECTED",
  reason: MEMBER_ADMIN_REASONS.projectClosed,
};

/** `PUT /api/v1/projects/:projectId/owner` with `{ ownerUserId, expectedVersion }`. */
export async function reassignProjectOwner(
  d1: D1Database,
  command: ReassignProjectOwnerCommand,
): Promise<ReassignProjectOwnerOutcome> {
  const parsed = await parseOwnerCommand(d1, command, reassignProjectOwnerRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  if (!isPathId(command.projectId)) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const db = createDb(d1);
  const [current] = await findProjectStates(db, [command.projectId]);
  if (current === undefined) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { scope, idempotencyKey, request } = parsed;
  const prepared = await prepareGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: PROJECT_OWNER_REASSIGNED_OPERATION,
    ...ownerTransferStep(command.projectId, request.expectedVersion, request.ownerUserId),
  });
  const atLoadedVersion = current.version === request.expectedVersion;
  const closed = isClosedLifecycle(current.lifecycle);
  if (prepared.status === "resolved") {
    return settle(db, scope, prepared.result, { ...request, projectId: command.projectId, closed: closed && atLoadedVersion });
  }
  // The receipt was checked first, so a committed reassignment still replays.
  if (!atLoadedVersion) {
    return { ok: false, code: "VERSION_CONFLICT" };
  }
  if (closed) {
    return PROJECT_CLOSED;
  }
  return settle(db, scope, await prepared.commit(), { ...request, projectId: command.projectId, closed: false });
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  result: GuardedMutationResult,
  target: { projectId: string; ownerUserId: string; closed: boolean },
): Promise<ReassignProjectOwnerOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid({ ownerUserId: [OWNER_NOT_ELIGIBLE_MESSAGE] });
      case "FORBIDDEN":
      case "NOT_FOUND":
        return { ok: false, code: result.code };
      case "VERSION_CONFLICT":
        return { ok: false, code: "VERSION_CONFLICT" };
      case "IDEMPOTENCY_CONFLICT":
        return idempotencyConflict(result.reason);
      case "PRECONDITION_FAILED":
        // A closed project at the loaded version is refused for its lifecycle
        // before its new owner is judged.
        if (target.closed) {
          return PROJECT_CLOSED;
        }
        return invalid({
          ownerUserId: [await ownerIneligibilityMessage(db, target.ownerUserId, target.projectId)],
        });
    }
  }
  // The project as it is now (also on replay); projects are never deleted.
  const project = await findProject(db, scope, result.result.resourceId);
  if (project === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  return {
    ok: true,
    replayed: result.replayed,
    project,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}
