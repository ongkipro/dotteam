import { authorizeSnapshotPublication, epochMsToInstant } from "@dotteam/shared";
import {
  CLIENT_JOURNEY_REJECTION_REASONS,
  publishClientJourneyRequestSchema,
  withdrawClientPublicationRequestSchema,
  type ClientPublicationCommandResponse,
} from "@dotteam/shared/contracts/client-journey";
import type { DotteamDb } from "../../db/client";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import {
  prepareGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  isPathId,
  parsePlanRequest,
  rejected,
  settlePlanCommand,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import { committedPayloadOf, findCommittedCommand, payloadColumn } from "../tasks/task-flow-command";
import {
  SOURCES_CHANGED,
  clientJourneyGuardFailure,
  loadLeaderAccess,
  type ClientJourneyCommandBase,
  type ClientJourneyFailure,
} from "./publication-access";
import { loadPublicationSummary } from "./publication-read";
import { buildClientSnapshot, unavailableDeliverables } from "./snapshot-build";
import { encodeSourceSignature, hasSourceFields, loadClientSnapshotSources } from "./snapshot-sources";

// Publish and withdraw (TASK-100, AC-07, `B04-L1-01`, `B04-L1-06`,
// `B04-L2-06`). Each command is one guarded `client_journey` update pinned to
// `expectedVersion`, with its insert-only children, audit, receipt and outbox
// in the same batch. A publish serializes the stored draft itself (the request
// carries no content) and re-checks in SQL: visibility (404), leadership and
// the owner gate (403), the archive state and every pinned file (422) and the
// source signature (409 `sources_changed`). The service also compares the
// previewed content hash, because the clock alone can change health or a stage
// (same 409). Withdrawals are never owner-gated and stay open on an archived
// project. The digest covers the request, so a retry of a committed command
// replays although the derived write changed.

export const CLIENT_PUBLICATION_OPERATIONS = {
  published: "client_journey.published",
  publicationWithdrawn: "client_journey.publication_withdrawn",
  assetWithdrawn: "client_journey.asset_withdrawn",
} as const;

export type ClientPublicationOutcome = ClientPublicationCommandResponse | ClientJourneyFailure;

export interface ClientPublicationCommand extends ClientJourneyCommandBase {
  publicationId: string;
}

export interface WithdrawClientAssetCommand extends ClientPublicationCommand {
  /** The public deliverable id. */
  assetId: string;
}

type JourneyCommand = GuardedMutationCommand<"client_journey">;

/**
 * Runs a guarded journey command and answers with the publication as stored
 * now. `publicationIdOf` resolves the publication after the write committed or replayed.
 */
export async function prepareJourneyCommand(
  d1: D1Database,
  projectId: string,
  command: JourneyCommand,
  publicationIdOf: () => Promise<string> | string,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  const settle = async (result: GuardedMutationResult): Promise<ClientPublicationOutcome> => {
    if (!result.ok) {
      return clientJourneyGuardFailure(result);
    }
    const publication = await loadPublicationSummary(d1, projectId, await publicationIdOf());
    if (publication === null) {
      throw new Error("committed client-journey command without its publication");
    }
    return { ok: true, publication, version: result.result.version, mutationId: result.result.mutationId };
  };
  const prepared = await prepareGuardedMutation(d1, command);
  return prepared.status === "resolved"
    ? { status: "resolved", outcome: await settle(prepared.result) }
    : { status: "ready", commit: async () => settle(await prepared.commit()) };
}

const resolved = (outcome: ClientPublicationOutcome) => ({ status: "resolved", outcome }) as const;

/** The publication id a committed publish under this key wrote (its audit event keeps the changes). */
async function committedPublicationId(db: DotteamDb, actorId: string, idempotencyKey: string): Promise<string> {
  const payload = committedPayloadOf(
    await findCommittedCommand(db, actorId, idempotencyKey),
    CLIENT_PUBLICATION_OPERATIONS.published,
    "client_journey",
  );
  const publicationId = payloadColumn(payload, "changes", "current_publication_id");
  if (typeof publicationId !== "string") {
    throw new Error("committed publish without its publication id");
  }
  return publicationId;
}

/** Checks of `POST …/client/publications`; `ready` runs the single guarded publish batch. */
export async function preparePublishClientJourney(
  d1: D1Database,
  command: ClientJourneyCommandBase,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  const now = command.now ?? Date.now();
  const leader = await loadLeaderAccess(d1, command.actorId, command.projectId);
  if (!leader.ok) {
    return resolved(leader.failure);
  }
  const { db, scope, access } = leader;
  const actor = { id: scope.userId, role: scope.role, capabilities: [] };
  if (!authorizeSnapshotPublication(actor, access.requiresOwnerApproval).ok) {
    return resolved(FORBIDDEN);
  }
  const parsed = parsePlanRequest(command, publishClientJourneyRequestSchema);
  if (!parsed.ok) {
    return resolved(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (access.journey === null || request.expectedVersion > access.journey.version) {
    return resolved(VERSION_CONFLICT);
  }
  const publishedAt = epochMsToInstant(now);
  const base: JourneyCommand = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: CLIENT_PUBLICATION_OPERATIONS.published,
    resourceTable: "client_journey",
    resourceId: access.journey.id,
    expectedVersion: request.expectedVersion,
    changes: { last_published_at: publishedAt },
    requestPayload: request,
  };
  const replayedPublicationId = () => committedPublicationId(db, scope.userId, idempotencyKey);
  // `version` only grows, so a version behind this read can never commit: the
  // guard replays the stored receipt of a retry or answers the conflict.
  const replayOrConflict = () =>
    prepareJourneyCommand(
      d1,
      access.projectId,
      { ...base, rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }] },
      replayedPublicationId,
    );
  if (request.expectedVersion < access.journey.version) {
    return replayOrConflict();
  }

  const sources = await loadClientSnapshotSources(d1, scope, access.projectId, now);
  if (sources === null) {
    return resolved(NOT_FOUND);
  }
  const { journey } = sources.access;
  if (journey === null || journey.version !== request.expectedVersion) {
    return replayOrConflict();
  }
  if (sources.access.archivedAt !== null) {
    return resolved(rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectArchived));
  }
  const unavailable = unavailableDeliverables(sources);
  if (unavailable !== null) {
    return resolved(unavailable);
  }
  // Before the draft checks: a source that moved since the preview (for
  // example a new blocker that turns health `At risk`) asks for a new preview.
  if (!hasSourceFields(request.expectedSourceSignature, sources.signature)) {
    return resolved(SOURCES_CHANGED);
  }
  const built = await buildClientSnapshot(sources, now);
  if (!built.ok) {
    return resolved(built.failure);
  }
  // Time alone may have changed health or a stage since the preview: only the
  // previewed content is published.
  if (encodeSourceSignature(sources.signature, built.contentHash) !== request.expectedSourceSignature) {
    return resolved(SOURCES_CHANGED);
  }
  const publicationId = crypto.randomUUID();
  const fileRevisionIds = built.assets.flatMap((asset) => (asset.fileRevisionId === null ? [] : [asset.fileRevisionId]));
  // Pointer and publication travel together: a pointer without its row fails only at COMMIT.
  const children: GuardedChildStatement<"client_journey">[] = [
    {
      kind: "insert",
      table: "client_publication",
      values: {
        payload_json: JSON.stringify(built.snapshot),
        content_hash: built.contentHash,
        source_versions_json: JSON.stringify(sources.signature),
        change_note: request.changeNote ?? null,
        previous_publication_id: journey.currentPublicationId,
      },
    },
    ...built.assets.map((asset) => ({
      kind: "insert" as const,
      table: "client_publication_asset" as const,
      values: { public_id: asset.publicId, kind: asset.kind, file_revision_id: asset.fileRevisionId },
    })),
  ];
  return prepareJourneyCommand(
    d1,
    access.projectId,
    {
      ...base,
      changes: { current_publication_id: publicationId, last_published_at: publishedAt },
      children,
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "client_journey_leader" },
        { kind: "project_owner_approval_satisfied" },
        { kind: "project_not_archived" },
        { kind: "client_sources_unchanged", signature: sources.signature },
        ...(fileRevisionIds.length === 0 ? [] : [{ kind: "client_assets_publishable" as const, fileRevisionIds }]),
      ],
    },
    // The same key may have committed between the checks and this write, so the receipt decides.
    replayedPublicationId,
  );
}

export async function publishClientJourney(
  d1: D1Database,
  command: ClientJourneyCommandBase,
): Promise<ClientPublicationOutcome> {
  return settlePlanCommand(await preparePublishClientJourney(d1, command));
}

export interface PublicationTarget {
  /** Internal `client_publication_asset.id` by public id. */
  assets: { id: string; publicId: string; withdrawn: boolean }[];
  publishedAt: string;
}

/** A publication of the project with its assets, or `null` for another project's and an absent id alike. */
export async function loadPublicationTarget(
  d1: D1Database,
  projectId: string,
  publicationId: string,
): Promise<PublicationTarget | null> {
  if (!isPathId(publicationId)) {
    return null;
  }
  const [publicationResult, assetResult] = await d1.batch([
    d1
      .prepare(
        "SELECT p.published_at AS publishedAt FROM client_publication p WHERE p.id = ? AND p.project_id = ?",
      )
      .bind(publicationId, projectId),
    d1
      .prepare(
        `SELECT a.id AS id, a.public_id AS publicId,
                EXISTS (SELECT 1 FROM client_asset_withdrawal w WHERE w.asset_id = a.id) AS withdrawn
         FROM client_publication_asset a WHERE a.publication_id = ? AND a.project_id = ?`,
      )
      .bind(publicationId, projectId),
  ]);
  const [publication] = (publicationResult?.results ?? []) as { publishedAt: string }[];
  if (publication === undefined) {
    return null;
  }
  const assets = (assetResult?.results ?? []) as { id: string; publicId: string; withdrawn: number }[];
  return {
    publishedAt: publication.publishedAt,
    assets: assets.map((asset) => ({ id: asset.id, publicId: asset.publicId, withdrawn: asset.withdrawn === 1 })),
  };
}

/** Checks of `POST …/publications/:publicationId/withdraw`; `ready` runs the single guarded write. */
export async function prepareWithdrawClientPublication(
  d1: D1Database,
  command: ClientPublicationCommand,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  return prepareWithdrawal(d1, command, null);
}

/** Checks of `POST …/publications/:publicationId/assets/:assetId/withdraw`; `ready` runs the single guarded write. */
export async function prepareWithdrawClientAsset(
  d1: D1Database,
  command: WithdrawClientAssetCommand,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  return prepareWithdrawal(d1, command, command.assetId);
}

async function prepareWithdrawal(
  d1: D1Database,
  command: ClientPublicationCommand,
  assetPublicId: string | null,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  const leader = await loadLeaderAccess(d1, command.actorId, command.projectId);
  if (!leader.ok) {
    return resolved(leader.failure);
  }
  const { access, scope } = leader;
  const { publicationId } = command;
  const target = await loadPublicationTarget(d1, access.projectId, publicationId);
  const asset = target?.assets.find((entry) => entry.publicId === assetPublicId);
  if (target === null || access.journey === null || (assetPublicId !== null && asset === undefined)) {
    return resolved(NOT_FOUND);
  }
  const parsed = parsePlanRequest(command, withdrawClientPublicationRequestSchema);
  if (!parsed.ok) {
    return resolved(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  // At an older version the write may be a retry, so the guard decides replay or
  // conflict; it also refuses a withdrawn publication (`publication_of_journey`).
  if (request.expectedVersion === access.journey.version && asset?.withdrawn === true) {
    return resolved(rejected(CLIENT_JOURNEY_REJECTION_REASONS.assetUnavailable));
  }
  const { reason } = request;
  const child: GuardedChildStatement<"client_journey"> =
    asset === undefined
      ? { kind: "insert", table: "client_publication_withdrawal", values: { publication_id: publicationId, reason } }
      : { kind: "insert", table: "client_asset_withdrawal", values: { asset_id: asset.id, reason } };
  // Withdrawing the current publication clears the pointer; nothing takes its place (`B04-L2-06`).
  const clearsPointer = asset === undefined && access.journey.currentPublicationId === publicationId;
  return prepareJourneyCommand(
    d1,
    access.projectId,
    {
      actorId: scope.userId,
      transport: command.transport,
      idempotencyKey,
      operation:
        asset === undefined
          ? CLIENT_PUBLICATION_OPERATIONS.publicationWithdrawn
          : CLIENT_PUBLICATION_OPERATIONS.assetWithdrawn,
      resourceTable: "client_journey",
      resourceId: access.journey.id,
      expectedVersion: request.expectedVersion,
      changes: clearsPointer ? { current_publication_id: null } : {},
      children: [child],
      requestPayload: { publicationId, assetId: assetPublicId, request },
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "client_journey_leader" },
        { kind: "publication_of_journey", publicationId },
      ],
    },
    () => publicationId,
  );
}

export async function withdrawClientPublication(
  d1: D1Database,
  command: ClientPublicationCommand,
): Promise<ClientPublicationOutcome> {
  return settlePlanCommand(await prepareWithdrawClientPublication(d1, command));
}

export async function withdrawClientAsset(
  d1: D1Database,
  command: WithdrawClientAssetCommand,
): Promise<ClientPublicationOutcome> {
  return settlePlanCommand(await prepareWithdrawClientAsset(d1, command));
}
