import { addDays, epochMsToInstant } from "@dotteam/shared";
import {
  INTEGRATION_REJECTION_REASONS,
  PAT_SCOPES,
  createPersonalAccessTokenRequestSchema,
  revokePersonalAccessTokenRequestSchema,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import { and, desc, eq, lt, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { createDb, type DotteamDb } from "../../db/client";
import { personalAccessToken, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import { generatePatToken, hashPatToken, parsePatScopes, patDisplayPrefix } from "../auth/pat-token";
import { prepareGuardedMutation, runGuardedCreate, type GuardedMutationFailure } from "../guarded-mutation";
import { loadActorScope } from "../permissions/actor-scope";
import {
  FORBIDDEN,
  NOT_FOUND,
  guardFieldErrors,
  invalid,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  type PlanCommandBase,
  type PlanFailure,
} from "../projects/plan-command";

// Personal access token commands (TASK-123, `identity.pat`, `B05-L1-04`,
// `B05-L1-05`): create and revoke, for the active workspace `owner` only. The
// plaintext exists in `createPersonalAccessToken` and its result only; the
// guard keeps even the hash out of audit, receipt and outbox. The payload
// digest covers the request instead of the random hash, so a retry of a
// committed create is recognized, cannot show the token again and makes no
// second one. The guarded write re-checks in SQL that the actor is the active
// owner and that the token's member is active. Nothing turns a revoked token
// active again. The list (TASK-124) is the owner's too and selects no hash.

export const PAT_OPERATIONS = {
  created: "personal_access_token.created",
  revoked: "personal_access_token.revoked",
} as const;

export const TOKEN_MEMBER_INACTIVE_MESSAGE = "Choose an active member.";

const creator = alias(user, "token_creator");
const revoker = alias(user, "token_revoker");

/** Cursor binding of the token list (`api.pagination`). */
export const PAT_LIST_RESOURCE = "personal-access-tokens";
export const PAT_LIST_SORT = "created_at:desc,id:desc";

/** Up to `limit` tokens under `where`, newest first, without their hash; `expired` is computed at `nowMs`. */
async function selectTokens(
  db: DotteamDb,
  where: SQL | undefined,
  limit: number,
  nowMs: number,
): Promise<PersonalAccessToken[]> {
  const rows = await db
    .select({
      id: personalAccessToken.id,
      label: personalAccessToken.label,
      tokenPrefix: personalAccessToken.tokenPrefix,
      userId: personalAccessToken.userId,
      userName: user.name,
      transportScope: personalAccessToken.transportScope,
      scopesJson: personalAccessToken.scopesJson,
      status: personalAccessToken.status,
      createdAt: personalAccessToken.createdAt,
      createdByUserId: personalAccessToken.createdByUserId,
      createdByName: creator.name,
      expiresAt: personalAccessToken.expiresAt,
      lastUsedAt: personalAccessToken.lastUsedAt,
      revokedAt: personalAccessToken.revokedAt,
      revokedByUserId: personalAccessToken.revokedByUserId,
      revokedByName: revoker.name,
      revokeReason: personalAccessToken.revokeReason,
      version: personalAccessToken.version,
    })
    .from(personalAccessToken)
    .innerJoin(user, eq(user.id, personalAccessToken.userId))
    .innerJoin(creator, eq(creator.id, personalAccessToken.createdByUserId))
    .leftJoin(revoker, eq(revoker.id, personalAccessToken.revokedByUserId))
    .where(where)
    .orderBy(desc(personalAccessToken.createdAt), desc(personalAccessToken.id))
    .limit(limit);
  const now = epochMsToInstant(nowMs);
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    tokenPrefix: row.tokenPrefix,
    user: { id: row.userId, name: row.userName },
    transportScope: row.transportScope,
    scopes: parsePatScopes(row.scopesJson),
    status: row.status === "active" && row.expiresAt <= now ? "expired" : row.status,
    createdAt: row.createdAt,
    createdBy: { id: row.createdByUserId, name: row.createdByName },
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    revokedBy: row.revokedByUserId === null ? null : { id: row.revokedByUserId, name: row.revokedByName ?? "" },
    revokeReason: row.revokeReason,
    version: row.version,
  }));
}

/** One token without its hash, or `null` when there is none. */
export async function findPersonalAccessToken(
  db: DotteamDb,
  tokenId: string,
  nowMs: number,
): Promise<PersonalAccessToken | null> {
  const [found] = await selectTokens(db, eq(personalAccessToken.id, tokenId), 1, nowMs);
  return found ?? null;
}

/**
 * Up to `fetchLimit` tokens after `after`, whose `sortValue` is the previous
 * row's `createdAt`. The caller must have checked that the reader is the `owner`.
 */
export function listPersonalAccessTokens(
  db: DotteamDb,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
  nowMs: number,
): Promise<PersonalAccessToken[]> {
  const { after } = page;
  const where =
    after === null
      ? undefined
      : or(
          lt(personalAccessToken.createdAt, after.sortValue),
          and(eq(personalAccessToken.createdAt, after.sortValue), lt(personalAccessToken.id, after.id)),
        );
  return selectTokens(db, where, page.fetchLimit, nowMs);
}

async function isActiveOwner(db: DotteamDb, actorId: string): Promise<boolean> {
  return (await loadActorScope(db, actorId))?.role === "owner";
}

function patGuardFailure(result: GuardedMutationFailure): PlanFailure {
  return planGuardFailure(
    result,
    {
      actor_is_owner: FORBIDDEN,
      active_member: invalid({ userId: [TOKEN_MEMBER_INACTIVE_MESSAGE] }),
      integration_active: rejected(INTEGRATION_REJECTION_REASONS.tokenRevoked),
    },
    (errors) => guardFieldErrors(errors, { label: "label", expires_at: "expiresInDays", revoke_reason: "reason" }),
  );
}

export type CreatePersonalAccessTokenOutcome =
  | { ok: true; personalAccessToken: PersonalAccessToken; token: string; mutationId: string }
  | PlanFailure;

/** `POST /api/v1/integrations/tokens`. The only place a token is returned. */
export async function createPersonalAccessToken(
  d1: D1Database,
  command: PlanCommandBase,
): Promise<CreatePersonalAccessTokenOutcome> {
  const db = createDb(d1);
  if (!(await isActiveOwner(db, command.actorId))) {
    return FORBIDDEN;
  }
  const parsed = parsePlanRequest(command, createPersonalAccessTokenRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  // The same scopes in another order are the same request.
  const request = {
    ...parsed.request,
    scopes: PAT_SCOPES.filter((scope) => parsed.request.scopes.includes(scope)),
  };
  const nowMs = command.now ?? Date.now();
  const token = generatePatToken();
  const result = await runGuardedCreate(d1, {
    actorId: command.actorId,
    transport: command.transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: PAT_OPERATIONS.created,
    resourceTable: "personal_access_token",
    values: {
      token_hash: await hashPatToken(token),
      token_prefix: patDisplayPrefix(token),
      label: request.label,
      user_id: request.userId,
      transport_scope: request.transportScope,
      scopes_json: JSON.stringify(request.scopes),
      expires_at: addDays(epochMsToInstant(nowMs), request.expiresInDays),
    },
    rootConditions: [{ kind: "actor_is_owner" }, { kind: "active_member", userId: request.userId }],
    requestPayload: { request },
  });
  if (!result.ok) {
    return patGuardFailure(result);
  }
  if (result.replayed) {
    // The new token above was never stored; the committed one is gone.
    return rejected(INTEGRATION_REJECTION_REASONS.tokenAlreadyCreated);
  }
  const created = await findPersonalAccessToken(db, result.result.resourceId, nowMs);
  if (created === null) {
    throw new Error("created personal access token not found");
  }
  return { ok: true, personalAccessToken: created, token, mutationId: result.result.mutationId };
}

export type RevokePersonalAccessTokenOutcome =
  | { ok: true; personalAccessToken: PersonalAccessToken; mutationId: string }
  | PlanFailure;

/** `POST /api/v1/integrations/tokens/:tokenId/revoke`: the token's next request is refused. */
export async function revokePersonalAccessToken(
  d1: D1Database,
  command: PlanCommandBase & { tokenId: string },
): Promise<RevokePersonalAccessTokenOutcome> {
  const db = createDb(d1);
  if (!(await isActiveOwner(db, command.actorId))) {
    return FORBIDDEN;
  }
  const nowMs = command.now ?? Date.now();
  const stored = isPathId(command.tokenId) ? await findPersonalAccessToken(db, command.tokenId, nowMs) : null;
  if (stored === null) {
    return NOT_FOUND;
  }
  const parsed = parsePlanRequest(command, revokePersonalAccessTokenRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const { idempotencyKey, request } = parsed;
  const prepared = await prepareGuardedMutation(d1, {
    actorId: command.actorId,
    transport: command.transport,
    idempotencyKey,
    operation: PAT_OPERATIONS.revoked,
    resourceTable: "personal_access_token",
    resourceId: command.tokenId,
    expectedVersion: request.expectedVersion,
    changes: {
      status: "revoked",
      revoked_at: epochMsToInstant(nowMs),
      revoked_by_user_id: command.actorId,
      revoke_reason: request.reason,
    },
    rootConditions: [{ kind: "actor_is_owner" }, { kind: "integration_active" }],
    requestPayload: { request },
  });
  // A retry of the committed revocation replays above. Any other revoke of a
  // revoked token is refused, also one that raced it (`integration_active`),
  // so the first stamp and reason stay.
  if (prepared.status === "ready" && stored.status === "revoked") {
    return rejected(INTEGRATION_REJECTION_REASONS.tokenRevoked);
  }
  const result = prepared.status === "ready" ? await prepared.commit() : prepared.result;
  if (!result.ok) {
    return patGuardFailure(result);
  }
  const revoked = await findPersonalAccessToken(db, command.tokenId, nowMs);
  return revoked === null
    ? NOT_FOUND
    : { ok: true, personalAccessToken: revoked, mutationId: result.result.mutationId };
}
