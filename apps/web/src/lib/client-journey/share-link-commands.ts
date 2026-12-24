import { addDays, epochMsToInstant } from "@dotteam/shared";
import {
  CLIENT_JOURNEY_REJECTION_REASONS,
  PUBLIC_JOURNEY_PATH_PREFIX,
  createShareLinkRequestSchema,
  revokeAllShareLinksRequestSchema,
  revokeShareLinkRequestSchema,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { and, eq } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import type { GuardedMutationChanges } from "../../db/guarded-columns";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { shareLink } from "../../db/schema";
import {
  runGuardedComposite,
  runGuardedCreate,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
} from "../guarded-mutation";
import {
  NOT_FOUND,
  isPathId,
  parsePlanRequest,
  rejected,
  settlePlanCommand,
  type PlanFailure,
  type PlanOutcome,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import { authorizeSharing, sharingGuardFailure, type SharingCommand } from "./share-link-project";
import { countLinksRevokedBy, findShareLink } from "./share-link-read";
import { generateShareLinkToken, hashShareLinkToken } from "./share-link-token";

// Share-link commands (TASK-101, `domain.share-links`, AC-09, `B04-L1-03`,
// `B04-L2-08`): create, revoke one, revoke all. The plaintext token exists in
// `createShareLink` and its result only. The guard gets the SHA-256, so audit,
// receipt and outbox never hold the token; the payload digest covers the
// request instead of the random hash, so a retry is recognized. A retry of a
// committed create cannot show the token again and makes no second link
// (`share_link_already_created`). Revocation is never owner-gated and stays
// open while the project is archived; nothing turns a revoked link active.

export const SHARE_LINK_OPERATIONS = {
  created: "share_link.created",
  revoked: "share_link.revoked",
  revokedAll: "share_link.revoked_all",
} as const;

export interface ActiveShareLinkRow {
  id: string;
  version: number;
  status: "active" | "revoked";
  expiresAt: string | null;
  finalHandover: boolean;
}

/** Links with `status = 'active'`, expired or not: the set the limit counts and a revoke-all or archive must list. */
export function activeShareLinksQuery(db: DotteamDb, projectId: string) {
  return db
    .select({
      id: shareLink.id,
      version: shareLink.version,
      status: shareLink.status,
      expiresAt: shareLink.expiresAt,
      finalHandover: shareLink.finalHandover,
    })
    .from(shareLink)
    .where(and(eq(shareLink.projectId, projectId), eq(shareLink.status, "active")))
    .orderBy(shareLink.id);
}

function revocation(actorId: string, now: string, reason?: string): GuardedMutationChanges<"share_link"> {
  return { status: "revoked", revoked_at: now, revoked_by_user_id: actorId, revoke_reason: reason ?? null };
}

/** The composite step that revokes one link read at `link.version`. */
export function revokeLinkStep(
  link: Pick<ActiveShareLinkRow, "id" | "version">,
  actorId: string,
  now: string,
  reason?: string,
): AnyGuardedUpdateCommandStep {
  return {
    resourceTable: "share_link",
    resourceId: link.id,
    expectedVersion: link.version,
    changes: revocation(actorId, now, reason),
  };
}

export type CreateShareLinkOutcome =
  | { ok: true; link: ShareLinkView; token: string; path: string; mutationId: string }
  | PlanFailure;

/** `POST /api/v1/projects/:projectId/share-links`. The only place a token is returned. */
export async function createShareLink(d1: D1Database, command: SharingCommand): Promise<CreateShareLinkOutcome> {
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return access.outcome;
  }
  const { db, scope, project } = access;
  const parsed = parsePlanRequest(command, createShareLinkRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const { idempotencyKey, request } = parsed;
  const nowMs = command.now ?? Date.now();
  const token = generateShareLinkToken();
  const result = await runGuardedCreate(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: SHARE_LINK_OPERATIONS.created,
    resourceTable: "share_link",
    values: {
      project_id: project.id,
      token_hash: await hashShareLinkToken(token),
      label: request.label,
      expires_at: request.expiryDays === undefined ? null : addDays(epochMsToInstant(nowMs), request.expiryDays),
    },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      { kind: "project_not_archived" },
      { kind: "share_link_count_below" },
    ],
    requestPayload: { projectId: project.id, request },
  });
  if (!result.ok) {
    return sharingGuardFailure(result, { label: "label", expires_at: "expiryDays" });
  }
  if (result.replayed) {
    // The new token above was never stored; the committed one is gone.
    return rejected(CLIENT_JOURNEY_REJECTION_REASONS.shareLinkAlreadyCreated);
  }
  const link = await findShareLink(db, project.id, result.result.resourceId, nowMs);
  if (link === null) {
    throw new Error("created share link not found");
  }
  return { ok: true, link, token, path: `${PUBLIC_JOURNEY_PATH_PREFIX}${token}`, mutationId: result.result.mutationId };
}

export type RevokeShareLinkOutcome = { ok: true; link: ShareLinkView; mutationId: string } | PlanFailure;

/** `POST /api/v1/projects/:projectId/share-links/:linkId/revoke`. */
export async function revokeShareLink(
  d1: D1Database,
  command: SharingCommand & { linkId: string },
): Promise<RevokeShareLinkOutcome> {
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return access.outcome;
  }
  const { db, scope, project } = access;
  const nowMs = command.now ?? Date.now();
  const [stored] = isPathId(command.linkId)
    ? await db
        .select({ version: shareLink.version, status: shareLink.status, lastMutationId: shareLink.lastMutationId })
        .from(shareLink)
        .where(and(eq(shareLink.projectId, project.id), eq(shareLink.id, command.linkId)))
        .limit(1)
    : [];
  if (stored === undefined) {
    return NOT_FOUND;
  }
  const parsed = parsePlanRequest(command, revokeShareLinkRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const { idempotencyKey, request } = parsed;
  let mutationId: string;
  if (stored.status === "revoked" && stored.version === request.expectedVersion && stored.lastMutationId !== null) {
    // Already revoked at the version the caller saw: keep the first revocation's stamp and reason.
    mutationId = stored.lastMutationId;
  } else {
    const result = await runGuardedMutation(d1, {
      actorId: scope.userId,
      transport: command.transport,
      idempotencyKey,
      operation: SHARE_LINK_OPERATIONS.revoked,
      resourceTable: "share_link",
      resourceId: command.linkId,
      expectedVersion: request.expectedVersion,
      changes: revocation(scope.userId, epochMsToInstant(nowMs), request.reason),
      rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }],
      requestPayload: { request },
    });
    if (!result.ok) {
      return sharingGuardFailure(result, { revoke_reason: "reason" });
    }
    mutationId = result.result.mutationId;
  }
  const link = await findShareLink(db, project.id, command.linkId, nowMs);
  return link === null ? NOT_FOUND : { ok: true, link, mutationId };
}

export type RevokeAllShareLinksOutcome = PlanOutcome<{ revokedCount: number }>;

/**
 * Checks of `POST /api/v1/projects/:projectId/share-links/revocations`;
 * `ready` runs the one guarded composite. Its first step asserts the exact
 * list of active links, so a link created after this read fails the whole
 * batch (409, `B04-L1-10`).
 */
export async function prepareRevokeAllShareLinks(
  d1: D1Database,
  command: SharingCommand,
): Promise<PreparedPlanCommand<RevokeAllShareLinksOutcome>> {
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return { status: "resolved", outcome: access.outcome };
  }
  const { db, scope, project } = access;
  const parsed = parsePlanRequest(command, revokeAllShareLinksRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  const now = epochMsToInstant(command.now ?? Date.now());
  const links = await activeShareLinksQuery(db, project.id);
  const conditions: GuardedRootCondition[] = [
    { kind: "actor_sees_project" },
    { kind: "client_journey_leader" },
    { kind: "project_active_share_links_listed", linkIds: links.map((link) => link.id) },
  ];
  const [first, ...rest] = links.map((link) => revokeLinkStep(link, scope.userId, now, request.reason));
  const steps: AnyGuardedUpdateCommandStep[] =
    first === undefined
      ? [
          // No active link (also a retry of a committed revoke-all): one
          // project step that keeps every value carries the conditions, the audit
          // row and the receipt. It still bumps the project version, as every
          // guarded step does; a retry replays the receipt and bumps nothing.
          {
            resourceTable: "project",
            resourceId: project.id,
            expectedVersion: project.version,
            changes: { publication_cadence_days: project.publicationCadenceDays },
            rootConditions: conditions,
          },
        ]
      : [{ ...first, rootConditions: conditions } as AnyGuardedUpdateCommandStep, ...rest];
  return {
    status: "ready",
    commit: async () => {
      const result = await runGuardedComposite(d1, {
        actorId: scope.userId,
        transport: command.transport,
        idempotencyKey,
        operation: SHARE_LINK_OPERATIONS.revokedAll,
        steps,
        requestPayload: { projectId: project.id, request },
      });
      if (!result.ok) {
        return sharingGuardFailure(result);
      }
      const { mutationId, version } = result.result;
      return {
        ok: true,
        replayed: result.replayed,
        version,
        mutationId,
        revokedCount: await countLinksRevokedBy(db, project.id, mutationId),
      };
    },
  };
}

export async function revokeAllShareLinks(d1: D1Database, command: SharingCommand): Promise<RevokeAllShareLinksOutcome> {
  return settlePlanCommand(await prepareRevokeAllShareLinks(d1, command));
}
