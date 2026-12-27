import { epochMsToInstant } from "@dotteam/shared";
import { GITHUB_EVENTS, GITHUB_WEBHOOK_PATH_PREFIX } from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REJECTION_REASONS,
  createGithubMappingRequestSchema,
  revokeGithubMappingRequestSchema,
  type GithubMapping,
} from "@dotteam/shared/contracts/integrations";
import { and, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { createDb, type DotteamDb } from "../../db/client";
import { githubRepoMapping, integrationReceipt, project, user } from "../../db/schema";
import { prepareGuardedMutation, runGuardedCreate, type GuardedMutationFailure } from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { CLIENT_JOURNEY_LEADER_ROLES } from "../permissions/project-authority";
import { projectVisibility } from "../permissions/project-visibility";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  guardFieldErrors,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  type PlanCommandBase,
  type PlanFailure,
} from "../projects/plan-command";
import { deriveWebhookSecret, usableWebhookMasterSecret } from "./github-signature";

// GitHub repository mapping commands (TASK-123, `B05-L1-07`, `B05-L2-01`,
// `B05-L2-06`): create and revoke, for an `owner`, Director or CTO who sees the
// project. The guarded write re-checks both in SQL. A repository has at most
// one active mapping; a second one is the same bare 409 whether or not the
// caller can see the other project. The webhook secret is derived, never
// stored, so a retry of a committed create can answer with it again, but only
// while the caller still leads and sees the project and the mapping is active.

export const GITHUB_MAPPING_OPERATIONS = {
  created: "github_repo_mapping.created",
  revoked: "github_repo_mapping.revoked",
} as const;

const creator = alias(user, "mapping_creator");
const revoker = alias(user, "mapping_revoker");

/** The actor's scope when their role may manage mappings; a project check follows on every use. */
async function mappingLeaderScope(db: DotteamDb, actorId: string): Promise<ActorScope | null> {
  const scope = await loadActorScope(db, actorId);
  return scope !== null && (CLIENT_JOURNEY_LEADER_ROLES as readonly string[]).includes(scope.role) ? scope : null;
}

/** One mapping of a project `scope` sees; a hidden and an absent mapping are both `null`. */
export async function findGithubMapping(
  db: DotteamDb,
  scope: ActorScope,
  mappingId: string,
): Promise<GithubMapping | null> {
  const [row] = await db
    .select({
      id: githubRepoMapping.id,
      repoFullName: githubRepoMapping.repoFullName,
      projectId: githubRepoMapping.projectId,
      projectName: project.name,
      allowedEventsJson: githubRepoMapping.allowedEventsJson,
      status: githubRepoMapping.status,
      createdAt: githubRepoMapping.createdAt,
      createdByUserId: githubRepoMapping.createdByUserId,
      createdByName: creator.name,
      revokedAt: githubRepoMapping.revokedAt,
      revokedByUserId: githubRepoMapping.revokedByUserId,
      revokedByName: revoker.name,
      revokeReason: githubRepoMapping.revokeReason,
      version: githubRepoMapping.version,
    })
    .from(githubRepoMapping)
    .innerJoin(project, eq(project.id, githubRepoMapping.projectId))
    .innerJoin(creator, eq(creator.id, githubRepoMapping.createdByUserId))
    .leftJoin(revoker, eq(revoker.id, githubRepoMapping.revokedByUserId))
    .where(and(eq(githubRepoMapping.id, mappingId), projectVisibility(scope)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  const [delivery] = await db
    .select({
      event: integrationReceipt.eventType,
      outcome: integrationReceipt.outcome,
      receivedAt: integrationReceipt.createdAt,
    })
    .from(integrationReceipt)
    .where(eq(integrationReceipt.mappingId, mappingId))
    .orderBy(desc(integrationReceipt.createdAt), desc(integrationReceipt.id))
    .limit(1);
  const allowed = JSON.parse(row.allowedEventsJson) as unknown[];
  return {
    id: row.id,
    repoFullName: row.repoFullName,
    project: { id: row.projectId, name: row.projectName },
    allowedEvents: GITHUB_EVENTS.filter((event) => allowed.includes(event)),
    status: row.status,
    createdAt: row.createdAt,
    createdBy: { id: row.createdByUserId, name: row.createdByName },
    revokedAt: row.revokedAt,
    revokedBy: row.revokedByUserId === null ? null : { id: row.revokedByUserId, name: row.revokedByName ?? "" },
    revokeReason: row.revokeReason,
    lastDelivery: delivery ?? null,
    version: row.version,
  };
}

function mappingGuardFailure(result: GuardedMutationFailure): PlanFailure {
  // The request is already validated, so an error on the repository column is
  // the unique index: another active mapping has this repository.
  if (
    result.code === "VALIDATION_FAILED" &&
    result.fieldErrors.some((error) => error.field === "values.repo_full_name")
  ) {
    return VERSION_CONFLICT;
  }
  return planGuardFailure(
    result,
    { client_journey_leader: FORBIDDEN, integration_active: rejected(INTEGRATION_REJECTION_REASONS.mappingRevoked) },
    (errors) => guardFieldErrors(errors, { revoke_reason: "reason" }),
  );
}

export type CreateGithubMappingOutcome =
  | { ok: true; mapping: GithubMapping; webhookPath: string; webhookSecret: string; mutationId: string }
  /** The Worker secret is missing or too short; nothing was written. */
  | { ok: false; code: "TEMPORARILY_UNAVAILABLE" }
  | PlanFailure;

/** `POST /api/v1/integrations/github-mappings`; `masterSecret` is the Worker's `GITHUB_WEBHOOK_MASTER_SECRET`. */
export async function createGithubMapping(
  d1: D1Database,
  command: PlanCommandBase & { masterSecret: string | undefined },
): Promise<CreateGithubMappingOutcome> {
  const db = createDb(d1);
  const scope = await mappingLeaderScope(db, command.actorId);
  if (scope === null) {
    return FORBIDDEN;
  }
  const parsed = parsePlanRequest(command, createGithubMappingRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  // A mapping whose secret cannot be shown must not exist, so this is before the write.
  if (usableWebhookMasterSecret(command.masterSecret) === null) {
    return { ok: false, code: "TEMPORARILY_UNAVAILABLE" };
  }
  // The request schema already does this; repeated so the stored name never depends on it.
  const repoFullName = parsed.request.repoFullName.trim().toLowerCase();
  const allowedEvents = GITHUB_EVENTS.filter((event) => parsed.request.allowedEvents.includes(event));
  const { projectId } = parsed.request;
  const result = await runGuardedCreate(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: GITHUB_MAPPING_OPERATIONS.created,
    resourceTable: "github_repo_mapping",
    values: {
      project_id: projectId,
      repo_full_name: repoFullName,
      allowed_events_json: JSON.stringify(allowedEvents),
    },
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
  });
  if (!result.ok) {
    return mappingGuardFailure(result);
  }
  const { resourceId: mappingId, mutationId } = result.result;
  // Visibility again: a replay is answered from the receipt, before the root conditions.
  const mapping = await findGithubMapping(db, scope, mappingId);
  if (mapping === null) {
    return NOT_FOUND;
  }
  if (mapping.status === "revoked") {
    return rejected(INTEGRATION_REJECTION_REASONS.mappingRevoked);
  }
  return {
    ok: true,
    mapping,
    webhookPath: `${GITHUB_WEBHOOK_PATH_PREFIX}${mappingId}`,
    webhookSecret: await deriveWebhookSecret(command.masterSecret, mappingId),
    mutationId,
  };
}

export type RevokeGithubMappingOutcome = { ok: true; mapping: GithubMapping; mutationId: string } | PlanFailure;

/** `POST /api/v1/integrations/github-mappings/:mappingId/revoke`; attached evidence stays (`B05-L2-06`). */
export async function revokeGithubMapping(
  d1: D1Database,
  command: PlanCommandBase & { mappingId: string },
): Promise<RevokeGithubMappingOutcome> {
  const db = createDb(d1);
  const scope = await mappingLeaderScope(db, command.actorId);
  if (scope === null) {
    return FORBIDDEN;
  }
  const stored = isPathId(command.mappingId) ? await findGithubMapping(db, scope, command.mappingId) : null;
  if (stored === null) {
    return NOT_FOUND;
  }
  const parsed = parsePlanRequest(command, revokeGithubMappingRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const { idempotencyKey, request } = parsed;
  const prepared = await prepareGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: GITHUB_MAPPING_OPERATIONS.revoked,
    resourceTable: "github_repo_mapping",
    resourceId: command.mappingId,
    expectedVersion: request.expectedVersion,
    changes: {
      status: "revoked",
      revoked_at: epochMsToInstant(command.now ?? Date.now()),
      revoked_by_user_id: scope.userId,
      revoke_reason: request.reason ?? null,
    },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      { kind: "integration_active" },
    ],
    requestPayload: { request },
  });
  // A retry of the committed revocation replays above; the first stamp and reason stay,
  // also in a race (`integration_active`).
  if (prepared.status === "ready" && stored.status === "revoked") {
    return rejected(INTEGRATION_REJECTION_REASONS.mappingRevoked);
  }
  const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;
  if (!result.ok) {
    return mappingGuardFailure(result);
  }
  const mapping = await findGithubMapping(db, scope, command.mappingId);
  return mapping === null ? NOT_FOUND : { ok: true, mapping, mutationId: result.result.mutationId };
}
