import { computePublicationFreshness, epochMsToInstant } from "@dotteam/shared";
import {
  CLIENT_HISTORY_MAX,
  type ClientExternalApproval,
  type ClientJourneyResponse,
  type ClientPublicationSummary,
  type ClientSnapshotDeliverable,
} from "@dotteam/shared/contracts/client-journey";
import { sql, type SQL } from "drizzle-orm";
import { readScopedRows } from "../coordination/scoped-statements";
import type { ActorScope } from "../permissions/actor-scope";
import { clientJourneyRights } from "../permissions/project-authority";
import {
  clientJourneyAccessQuery,
  toClientJourneyAccess,
  type ClientJourneyAccessRow,
} from "./publication-access";
import { storedClientDraft } from "./snapshot-build";

// Internal client-journey state (`UI-10`, TASK-100): the draft with its
// version, the current publication and its freshness, and the publication
// history with withdrawals and external approvals. Rows are built from an
// explicit allowlist; no answer carries a stored payload, the source
// signature of a publication or the guard's audit and outbox values.

interface PublicationRow {
  id: string;
  pubVersion: number;
  publishedAt: string;
  publisherId: string;
  publisherName: string;
  changeNote: string | null;
  contentHash: string;
  isCurrent: number;
  deliverablesJson: string;
  withdrawalReason: string | null;
  withdrawnAt: string | null;
  withdrawerId: string | null;
  withdrawerName: string | null;
}

interface AssetWithdrawalRow {
  publicationId: string;
  assetId: string;
  reason: string;
  withdrawnAt: string;
  withdrawerId: string;
  withdrawerName: string;
}

interface ApprovalRow {
  id: string;
  publicationId: string;
  assetId: string | null;
  approverName: string;
  channel: ClientExternalApproval["channel"];
  evidenceReference: string;
  approvedOn: string;
  note: string | null;
  recorderId: string;
  recorderName: string;
  recordedAt: string;
}

type HistoryRows = [PublicationRow[], AssetWithdrawalRow[], ApprovalRow[]];

/** The newest publications of a project, or only `publicationId`, with their withdrawals and approvals. */
function historyQueries(projectId: string, publicationId: string | null): [SQL, SQL, SQL] {
  const listed = sql`SELECT "listed"."id" FROM "client_publication" AS "listed" WHERE "listed"."project_id" = ${projectId}
    ${publicationId === null ? sql`` : sql`AND "listed"."id" = ${publicationId}`}
    ORDER BY "listed"."pub_version" DESC LIMIT ${CLIENT_HISTORY_MAX}`;
  return [
    sql`SELECT "publication"."id" AS "id", "publication"."pub_version" AS "pubVersion",
        "publication"."published_at" AS "publishedAt", "publisher"."id" AS "publisherId", "publisher"."name" AS "publisherName",
        "publication"."change_note" AS "changeNote", "publication"."content_hash" AS "contentHash",
        "journey"."current_publication_id" IS "publication"."id" AS "isCurrent",
        json_extract("publication"."payload_json", '$.deliverables') AS "deliverablesJson",
        "withdrawal"."reason" AS "withdrawalReason", "withdrawal"."created_at" AS "withdrawnAt",
        "withdrawer"."id" AS "withdrawerId", "withdrawer"."name" AS "withdrawerName"
      FROM "client_publication" AS "publication"
      INNER JOIN "client_journey" AS "journey" ON "journey"."project_id" = "publication"."project_id"
      INNER JOIN "user" AS "publisher" ON "publisher"."id" = "publication"."published_by_user_id"
      LEFT JOIN "client_publication_withdrawal" AS "withdrawal" ON "withdrawal"."publication_id" = "publication"."id"
      LEFT JOIN "user" AS "withdrawer" ON "withdrawer"."id" = "withdrawal"."withdrawn_by_user_id"
      WHERE "publication"."id" IN (${listed}) ORDER BY "publication"."pub_version" DESC`,
    sql`SELECT "asset"."publication_id" AS "publicationId", "asset"."public_id" AS "assetId",
        "withdrawal"."reason" AS "reason", "withdrawal"."created_at" AS "withdrawnAt",
        "withdrawer"."id" AS "withdrawerId", "withdrawer"."name" AS "withdrawerName"
      FROM "client_publication_asset" AS "asset"
      INNER JOIN "client_asset_withdrawal" AS "withdrawal" ON "withdrawal"."asset_id" = "asset"."id"
      INNER JOIN "user" AS "withdrawer" ON "withdrawer"."id" = "withdrawal"."withdrawn_by_user_id"
      WHERE "asset"."publication_id" IN (${listed})`,
    sql`SELECT "approval"."id" AS "id", "approval"."publication_id" AS "publicationId", "asset"."public_id" AS "assetId",
        "approval"."approver_name" AS "approverName", "approval"."channel" AS "channel",
        "approval"."evidence_reference" AS "evidenceReference", "approval"."approved_on_date" AS "approvedOn",
        "approval"."note" AS "note", "recorder"."id" AS "recorderId", "recorder"."name" AS "recorderName",
        "approval"."created_at" AS "recordedAt"
      FROM "client_external_approval" AS "approval"
      INNER JOIN "user" AS "recorder" ON "recorder"."id" = "approval"."recorded_by_user_id"
      LEFT JOIN "client_publication_asset" AS "asset" ON "asset"."id" = "approval"."asset_id"
      WHERE "approval"."publication_id" IN (${listed}) ORDER BY "approval"."created_at", "approval"."rowid"`,
  ];
}

function toHistory([publications, assetWithdrawals, approvals]: HistoryRows): ClientPublicationSummary[] {
  return publications.map((row) => ({
    id: row.id,
    pubVersion: row.pubVersion,
    publishedAt: row.publishedAt,
    publishedBy: { id: row.publisherId, name: row.publisherName },
    changeNote: row.changeNote,
    contentHash: row.contentHash,
    status: row.withdrawnAt !== null ? "withdrawn" : row.isCurrent === 1 ? "current" : "superseded",
    withdrawal:
      row.withdrawalReason === null || row.withdrawnAt === null || row.withdrawerId === null
        ? null
        : {
            reason: row.withdrawalReason,
            withdrawnAt: row.withdrawnAt,
            withdrawnBy: { id: row.withdrawerId, name: row.withdrawerName ?? "" },
          },
    deliverables: (JSON.parse(row.deliverablesJson) as ClientSnapshotDeliverable[]).map((deliverable) => {
      const withdrawn = assetWithdrawals.find(
        (entry) => entry.publicationId === row.id && entry.assetId === deliverable.assetId,
      );
      return {
        assetId: deliverable.assetId,
        kind: deliverable.kind,
        title: deliverable.title,
        withdrawal:
          withdrawn === undefined
            ? null
            : {
                reason: withdrawn.reason,
                withdrawnAt: withdrawn.withdrawnAt,
                withdrawnBy: { id: withdrawn.withdrawerId, name: withdrawn.withdrawerName },
              },
      };
    }),
    approvals: approvals
      .filter((entry) => entry.publicationId === row.id)
      .map((entry) => ({
        id: entry.id,
        assetId: entry.assetId,
        approverName: entry.approverName,
        channel: entry.channel,
        evidenceReference: entry.evidenceReference,
        approvedOn: entry.approvedOn,
        note: entry.note,
        recordedBy: { id: entry.recorderId, name: entry.recorderName },
        recordedAt: entry.recordedAt,
      })),
  }));
}

/** One publication of the project as the history lists it, or `null` when the project has no such publication. */
export async function loadPublicationSummary(
  d1: D1Database,
  projectId: string,
  publicationId: string,
): Promise<ClientPublicationSummary | null> {
  const rows = await readScopedRows<HistoryRows>(d1, historyQueries(projectId, publicationId));
  return toHistory(rows)[0] ?? null;
}

/** `GET /api/v1/projects/:projectId/client` for a leader, or `null` for a project they no longer see. */
export async function readClientJourney(
  d1: D1Database,
  scope: ActorScope,
  projectId: string,
  nowMs: number = Date.now(),
): Promise<ClientJourneyResponse["journey"] | null> {
  const [accessRows, ...historyRows] = await readScopedRows<[ClientJourneyAccessRow[], ...HistoryRows]>(d1, [
    clientJourneyAccessQuery(scope, projectId),
    ...historyQueries(projectId, null),
  ]);
  const access = toClientJourneyAccess(accessRows[0]);
  if (access === null) {
    return null;
  }
  const history = toHistory(historyRows);
  const current = history.find((entry) => entry.status === "current");
  const freshness =
    current === undefined
      ? null
      : computePublicationFreshness(current.publishedAt, epochMsToInstant(nowMs), access.publicationCadenceDays);
  return {
    draft: storedClientDraft(access),
    draftVersion: access.journey?.version ?? null,
    currentPublicationId: access.journey?.currentPublicationId ?? null,
    lastPublishedAt: access.journey?.lastPublishedAt ?? null,
    freshness:
      freshness === null
        ? null
        : {
            state: freshness.state,
            daysSincePublication: freshness.days_since_publication,
            cadenceDays: freshness.cadence_days,
            label: freshness.label,
          },
    archivedAt: access.archivedAt,
    history,
    allowedActions: clientJourneyRights(scope, access),
  };
}
