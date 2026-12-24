import { epochMsToInstant, type Blocker, type TaskStatus } from "@dotteam/shared";
import { CLIENT_PERIOD_KPIS_MAX, CLIENT_RELEASE_LOG_MAX } from "@dotteam/shared/contracts/client-journey";
import type { HealthOverrideView } from "@dotteam/shared/contracts/projects";
import { sql } from "drizzle-orm";
import type { MilestoneStatus } from "../../db/coordination-schema";
import type { FileContentType } from "../../db/files-schema";
import {
  CLIENT_SOURCE_SIGNATURE_FIELDS,
  clientSourceSignatureQuery,
  toClientSourceSignature,
  type ClientSourceSignature,
} from "../../db/guarded-client-conditions";
import { publishableFileRevisionSql } from "../../db/guarded-columns";
import { readScopedRows } from "../coordination/scoped-statements";
import type { ActorScope } from "../permissions/actor-scope";
import { visibilitySqlToDrizzle } from "../permissions/project-visibility-sql";
import {
  clientJourneyAccessQuery,
  toClientJourneyAccess,
  type ClientJourneyAccess,
  type ClientJourneyAccessRow,
} from "./publication-access";

// Every D1 input of a client snapshot, read in one `db.batch()` (one SQLite
// transaction) with the source signature (`B04-L1-06`): a preview can never
// pair old data with a newer signature, and a publish checks the signature of
// exactly the rows it serialized. The health inputs are those of
// `project-snapshot.ts` for one project (`client-publication-publish.test.ts`
// pins both to the same result); they are read again here because that loader runs
// a batch of its own.

export interface SnapshotMilestone {
  id: string;
  name: string;
  status: MilestoneStatus;
  startDate: string | null;
  targetDate: string;
}

export interface SnapshotTaskLink {
  milestoneId: string;
  taskId: string;
  required: boolean;
  status: TaskStatus;
}

export interface SnapshotPeriodKpi {
  name: string;
  periodStart: string;
  periodEnd: string;
  target: number;
  actual: number | null;
  unit: string;
  measurementSource: string;
}

/** A file deliverable of the stored draft that is publishable for this project now. */
export interface SnapshotDeliverableFile {
  revisionId: string;
  fileId: string;
  contentType: FileContentType;
}

export interface SnapshotReleaseLogRow {
  version: number;
  publishedAt: string;
  headline: string;
  summary: string | null;
}

export interface ClientSnapshotSources {
  access: ClientJourneyAccess;
  signature: ClientSourceSignature;
  /** Highest `pub_version` of the project, withdrawn ones included; 0 before the first publish. */
  latestPubVersion: number;
  /** Milestones of the plan in plan order (target date, then id), excluded ones included. */
  milestones: SnapshotMilestone[];
  taskLinks: SnapshotTaskLink[];
  openBlockers: (Blocker & { taskId: string })[];
  lastPostedAt: string | null;
  lastActivatedAt: string | null;
  override: HealthOverrideView | null;
  /** The highest baseline version with its stored weights; empty before `v1`. */
  baseline: { version: number; milestoneId: string; weight: number }[];
  /** Newest period first. */
  periodKpis: SnapshotPeriodKpi[];
  deliverableFiles: Map<string, SnapshotDeliverableFile>;
  /** Earlier non-withdrawn publications, newest first. */
  releaseLog: SnapshotReleaseLogRow[];
}

type SourceRows = [
  ClientJourneyAccessRow[],
  Record<string, unknown>[],
  { latest: number }[],
  SnapshotMilestone[],
  { milestoneId: string; taskId: string; required: number; status: TaskStatus }[],
  { id: string; taskId: string; required: number; critical: number; createdAt: string }[],
  { lastPostedAt: string | null; lastActivatedAt: string | null }[],
  {
    id: string;
    health: HealthOverrideView["health"];
    reason: string;
    actorUserId: string;
    actorName: string;
    actorRole: HealthOverrideView["actorRole"];
    recordedAt: string;
    expiresAt: string;
  }[],
  { version: number; milestoneId: string; weight: number }[],
  SnapshotPeriodKpi[],
  SnapshotDeliverableFile[],
  SnapshotReleaseLogRow[],
];

/** The snapshot sources of one visible project, or `null` for a hidden and an absent id alike. */
export async function loadClientSnapshotSources(
  d1: D1Database,
  scope: ActorScope,
  projectId: string,
  nowMs: number,
): Promise<ClientSnapshotSources | null> {
  const publishable = sql.raw(publishableFileRevisionSql(`"draft_revision"."id"`, `"draft_journey"."project_id"`));
  const [
    accessRows,
    signatureRows,
    versionRows,
    milestones,
    linkRows,
    blockerRows,
    clockRows,
    overrideRows,
    baseline,
    periodKpis,
    fileRows,
    releaseLog,
  ] = await readScopedRows<SourceRows>(d1, [
    clientJourneyAccessQuery(scope, projectId),
    visibilitySqlToDrizzle(clientSourceSignatureQuery(projectId)),
    sql`SELECT COALESCE(MAX("pub_version"), 0) AS "latest" FROM "client_publication" WHERE "project_id" = ${projectId}`,
    sql`SELECT "id", "name", "status", "start_date" AS "startDate", "target_date" AS "targetDate"
      FROM "milestone" WHERE "project_id" = ${projectId} ORDER BY "target_date", "id"`,
    sql`SELECT "link"."milestone_id" AS "milestoneId", "linked"."id" AS "taskId", "link"."required" AS "required",
        "linked"."status" AS "status"
      FROM "milestone_task" AS "link" INNER JOIN "task" AS "linked" ON "linked"."id" = "link"."task_id"
      WHERE "linked"."project_id" = ${projectId}`,
    sql`SELECT "id", "task_id" AS "taskId", "required", "critical", "created_at" AS "createdAt"
      FROM "blocker" WHERE "project_id" = ${projectId} AND "status" <> 'resolved'`,
    sql`SELECT (SELECT MAX("posted_at") FROM "project_update"
          WHERE "project_id" = ${projectId} AND "status" = 'posted') AS "lastPostedAt",
        (SELECT MAX("created_at") FROM "project_lifecycle_event"
          WHERE "project_id" = ${projectId} AND "to_lifecycle" = 'active') AS "lastActivatedAt"`,
    sql`SELECT "override"."id" AS "id", "override"."health" AS "health", "override"."reason" AS "reason",
        "override"."actor_user_id" AS "actorUserId", "actor"."name" AS "actorName", "override"."actor_role" AS "actorRole",
        "override"."created_at" AS "recordedAt", "override"."expires_at" AS "expiresAt"
      FROM "project_health_override" AS "override" INNER JOIN "user" AS "actor" ON "actor"."id" = "override"."actor_user_id"
      WHERE "override"."project_id" = ${projectId} AND "override"."expires_at" > ${epochMsToInstant(nowMs)}
      ORDER BY "override"."created_at" DESC, "override"."rowid" DESC LIMIT 1`,
    sql`SELECT "baseline"."baseline_version" AS "version", "entry"."milestone_id" AS "milestoneId", "entry"."weight" AS "weight"
      FROM "project_baseline" AS "baseline"
      INNER JOIN "project_baseline_milestone" AS "entry" ON "entry"."project_baseline_id" = "baseline"."id"
      WHERE "baseline"."project_id" = ${projectId} AND "baseline"."baseline_version" =
        (SELECT MAX("latest"."baseline_version") FROM "project_baseline" AS "latest" WHERE "latest"."project_id" = ${projectId})`,
    sql`SELECT "name", "period_start" AS "periodStart", "period_end" AS "periodEnd", "target_value" AS "target",
        "actual_value" AS "actual", "unit", "measurement_source" AS "measurementSource"
      FROM "project_period_kpi" WHERE "project_id" = ${projectId}
      ORDER BY "period_start" DESC, "id" LIMIT ${CLIENT_PERIOD_KPIS_MAX}`,
    sql`SELECT "draft_revision"."id" AS "revisionId", "draft_revision"."file_object_id" AS "fileId",
        "draft_revision"."content_type" AS "contentType"
      FROM "client_journey" AS "draft_journey", json_each("draft_journey"."draft_json", '$.deliverables') AS "draft_item"
      INNER JOIN "file_revision" AS "draft_revision"
        ON "draft_revision"."id" = json_extract("draft_item"."value", '$.fileRevisionId')
      WHERE "draft_journey"."project_id" = ${projectId} AND ${publishable}`,
    sql`SELECT "earlier"."pub_version" AS "version", "earlier"."published_at" AS "publishedAt",
        json_extract("earlier"."payload_json", '$.headline') AS "headline",
        json_extract("earlier"."payload_json", '$.latestUpdate.summary') AS "summary"
      FROM "client_publication" AS "earlier"
      WHERE "earlier"."project_id" = ${projectId} AND NOT EXISTS (SELECT 1 FROM "client_publication_withdrawal" AS "withdrawal"
        WHERE "withdrawal"."publication_id" = "earlier"."id")
      ORDER BY "earlier"."pub_version" DESC LIMIT ${CLIENT_RELEASE_LOG_MAX}`,
  ]);

  const access = toClientJourneyAccess(accessRows[0]);
  if (access === null) {
    return null;
  }
  const signature = toClientSourceSignature(signatureRows[0]);
  if (signature === null) {
    throw new Error("visible project without a client source signature");
  }
  const [override] = overrideRows;
  return {
    access,
    signature,
    latestPubVersion: versionRows[0]?.latest ?? 0,
    milestones,
    taskLinks: linkRows.map((row) => ({ ...row, required: row.required === 1 })),
    openBlockers: blockerRows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      required: row.required === 1,
      critical: row.critical === 1,
      opened_at: row.createdAt,
      resolved_at: null,
    })),
    lastPostedAt: clockRows[0]?.lastPostedAt ?? null,
    lastActivatedAt: clockRows[0]?.lastActivatedAt ?? null,
    override:
      override === undefined
        ? null
        : {
            id: override.id,
            health: override.health,
            reason: override.reason,
            actor: { id: override.actorUserId, name: override.actorName },
            actorRole: override.actorRole,
            recordedAt: override.recordedAt,
            expiresAt: override.expiresAt,
          },
    baseline,
    periodKpis,
    deliverableFiles: new Map(fileRows.map((row) => [row.revisionId, row])),
    releaseLog,
  };
}

/** The source part of a `sourceSignature`: format version, then every signature field in order. */
function encodeSourceFields(signature: ClientSourceSignature): string {
  return ["s1", ...CLIENT_SOURCE_SIGNATURE_FIELDS.map((field) => String(signature[field]))].join(".");
}

/**
 * The opaque `sourceSignature` a preview returns and a publish sends back: the
 * source fields, then the previewed `contentHash`. The hash catches what time
 * alone changes while no source row moves (an expired health override, a
 * passed cadence, a new WIB date). Compared as text only, never parsed.
 */
export function encodeSourceSignature(signature: ClientSourceSignature, contentHash: string): string {
  return `${encodeSourceFields(signature)}.${contentHash}`;
}

/** Whether `encoded` was read from the same source rows; its content hash is not compared. */
export function hasSourceFields(encoded: string, signature: ClientSourceSignature): boolean {
  return encoded.startsWith(`${encodeSourceFields(signature)}.`);
}
