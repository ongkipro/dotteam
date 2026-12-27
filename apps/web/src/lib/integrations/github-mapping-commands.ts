import { epochMsToInstant } from "@dotteam/shared";
import { GITHUB_EVENTS, GITHUB_WEBHOOK_PATH_PREFIX } from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REJECTION_REASONS,
  createGithubMappingRequestSchema,
  revealGithubMappingSecretRequestSchema,
  revokeGithubMappingRequestSchema,
  type GithubMapping,
} from "@dotteam/shared/contracts/integrations";
import { createDb } from "../../db/client";
import { renderGuardedRootCondition, type GuardedRootCondition } from "../../db/guarded-root-conditions";
import { prepareGuardedMutation, runGuardedCreate, type GuardedMutationFailure } from "../guarded-mutation";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  guardFieldErrors,
  invalid,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  type PlanCommandBase,
  type PlanFailure,
} from "../projects/plan-command";
import { BODY_INVALID_MESSAGE } from "../projects/project-create";
import { findGithubMapping, mappingLeaderScope } from "./github-mapping-read";
import { deriveWebhookSecret, usableWebhookMasterSecret } from "./github-signature";

// GitHub repository mapping commands (TASK-123, `B05-L1-07`, `B05-L2-01`,
// `B05-L2-06`): create and revoke, for an `owner`, Director or CTO who sees the
// project. The guarded write re-checks both in SQL. A repository has at most
// one active mapping; a second one is the same bare 409 whether or not the
// caller can see the other project. The webhook secret is derived, never
// stored, so a retry of a committed create can answer with it again, but only
// while the caller still leads and sees the project and the mapping is active.
// Showing the secret again later (TASK-124) needs the same rights and is
// audited before the secret is returned.

export const GITHUB_MAPPING_OPERATIONS = {
  created: "github_repo_mapping.created",
  revoked: "github_repo_mapping.revoked",
} as const;

/** Audit action of a secret reveal; it changes no row, so it is not a guarded operation. */
export const GITHUB_MAPPING_SECRET_REVEALED_ACTION = "github_mapping.secret_revealed";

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

export type RevealGithubMappingSecretOutcome =
  | { ok: true; webhookSecret: string }
  | { ok: false; code: "TEMPORARILY_UNAVAILABLE" }
  /** The mapping is revoked: a `422 VALIDATION_FAILED` without a field, because no field can fix it. */
  | { ok: false; code: "VALIDATION_FAILED"; reason: typeof INTEGRATION_REJECTION_REASONS.mappingRevoked }
  | PlanFailure;

const REVEAL_REVOKED: RevealGithubMappingSecretOutcome = {
  ok: false,
  code: "VALIDATION_FAILED",
  reason: INTEGRATION_REJECTION_REASONS.mappingRevoked,
};

/** The revoke rules, re-checked by the statement that writes the reveal's audit event. */
const REVEAL_CONDITIONS: readonly GuardedRootCondition[] = [
  { kind: "actor_sees_project" },
  { kind: "client_journey_leader" },
  { kind: "integration_active" },
];

/** An empty body or `{}`: a reveal takes no fields. */
function isRevealBody(bodyText: string): boolean {
  if (bodyText === "") {
    return true;
  }
  try {
    return revealGithubMappingSecretRequestSchema.safeParse(JSON.parse(bodyText)).success;
  } catch {
    return false;
  }
}

/**
 * `POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret`. Every
 * reveal commits its own `audit_event` first, without the secret; it changes
 * no row, so there is no version, receipt or outbox event. The INSERT holds
 * the same conditions as a revoke, so access lost or a mapping revoked after
 * the read writes nothing and shows nothing.
 */
export async function revealGithubMappingSecret(
  d1: D1Database,
  command: Pick<PlanCommandBase, "actorId" | "transport" | "bodyText"> & {
    mappingId: string;
    masterSecret: string | undefined;
  },
): Promise<RevealGithubMappingSecretOutcome> {
  const db = createDb(d1);
  const { actorId, mappingId } = command;
  const scope = await mappingLeaderScope(db, actorId);
  if (scope === null) {
    return FORBIDDEN;
  }
  const mapping = isPathId(mappingId) ? await findGithubMapping(db, scope, mappingId) : null;
  if (mapping === null) {
    return NOT_FOUND;
  }
  if (!isRevealBody(command.bodyText)) {
    return invalid({ body: [BODY_INVALID_MESSAGE] });
  }
  if (mapping.status === "revoked") {
    return REVEAL_REVOKED;
  }
  if (usableWebhookMasterSecret(command.masterSecret) === null) {
    return { ok: false, code: "TEMPORARILY_UNAVAILABLE" };
  }
  const webhookSecret = await deriveWebhookSecret(command.masterSecret, mappingId);
  const conditions = REVEAL_CONDITIONS.map((condition) =>
    renderGuardedRootCondition(condition, actorId, { table: "github_repo_mapping", rowId: mappingId }),
  );
  const audited = await d1
    .prepare(
      `INSERT INTO "audit_event"
         ("id", "actor_id", "transport", "action", "resource_type", "resource_id", "resource_version", "mutation_id", "payload_json")
       SELECT ?, ?, ?, ?, 'github_repo_mapping', "id", "version", ?, '{}'
       FROM "github_repo_mapping" WHERE "id" = ?${conditions.map(({ sql }) => ` AND ${sql}`).join("")}`,
    )
    .bind(
      crypto.randomUUID(),
      actorId,
      command.transport,
      GITHUB_MAPPING_SECRET_REVEALED_ACTION,
      crypto.randomUUID(),
      mappingId,
      ...conditions.flatMap(({ params }) => params),
    )
    .run();
  if (audited.meta.changes === 1) {
    return { ok: true, webhookSecret };
  }
  // Something changed after the read: answer what a new request would get.
  const scopeNow = await mappingLeaderScope(db, actorId);
  if (scopeNow === null) {
    return FORBIDDEN;
  }
  return (await findGithubMapping(db, scopeNow, mappingId)) === null ? NOT_FOUND : REVEAL_REVOKED;
}
