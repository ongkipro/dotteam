import type { ProjectLifecycle } from "@dotteam/shared";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  CLIENT_JOURNEY_CONFLICT_REASONS,
  CLIENT_JOURNEY_REJECTION_REASONS,
  type ClientJourneyRejectionReason,
} from "@dotteam/shared/contracts/client-journey";
import type { ProjectReportingMode } from "@dotteam/shared/contracts/projects";
import { sql, type SQL } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedFieldError } from "../../db/guarded-columns";
import type { GuardedMutationFailure } from "../guarded-mutation";
import { readScopedRows } from "../coordination/scoped-statements";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import { clientJourneyRights } from "../permissions/project-authority";
import { projectVisibility } from "../permissions/project-visibility";
import {
  FORBIDDEN,
  NOT_FOUND,
  guardFieldErrors,
  isPathId,
  planGuardFailure,
  rejected,
  type PlanCommandBase,
  type PlanFailure,
} from "../projects/plan-command";

// Access to a project's client journey (`domain.client-publication`, TASK-100,
// `B04-L2-01`): the visible project with its journey row, the leader check and
// the shared failure mapping of every TASK-100 command. Order of checks: an
// inactive actor (403), a hidden or absent project alike (404), `Staff` and
// the owner gate (403), the key and body (422), then versions and state.

/** The project and journey columns the client-journey reads and commands decide on. */
export interface ClientJourneyAccess {
  projectId: string;
  lifecycle: ProjectLifecycle;
  reportingMode: ProjectReportingMode;
  requiresOwnerApproval: boolean;
  archivedAt: string | null;
  publicationCadenceDays: number;
  updateCadenceDays: number;
  startDate: string | null;
  targetDate: string | null;
  projectCreatedAt: string;
  /** `null` before the first draft save. */
  journey: {
    id: string;
    version: number;
    draftJson: string;
    currentPublicationId: string | null;
    lastPublishedAt: string | null;
  } | null;
}

export interface ClientJourneyAccessRow {
  projectId: string;
  lifecycle: ProjectLifecycle;
  reportingMode: ProjectReportingMode;
  requiresOwnerApproval: number;
  archivedAt: string | null;
  publicationCadenceDays: number;
  updateCadenceDays: number;
  startDate: string | null;
  targetDate: string | null;
  projectCreatedAt: string;
  journeyId: string | null;
  journeyVersion: number | null;
  draftJson: string | null;
  currentPublicationId: string | null;
  lastPublishedAt: string | null;
}

/** One visible project with its journey; no row for a hidden and an absent id alike. Joins a caller's batch. */
export function clientJourneyAccessQuery(scope: ActorScope, projectId: string): SQL {
  return sql`SELECT "project"."id" AS "projectId", "project"."lifecycle" AS "lifecycle",
      "project"."reporting_mode" AS "reportingMode", "project"."requires_owner_approval" AS "requiresOwnerApproval",
      "project"."archived_at" AS "archivedAt", "project"."publication_cadence_days" AS "publicationCadenceDays",
      "project"."update_cadence_days" AS "updateCadenceDays", "project"."start_date" AS "startDate",
      "project"."target_date" AS "targetDate", "project"."created_at" AS "projectCreatedAt",
      "journey"."id" AS "journeyId", "journey"."version" AS "journeyVersion", "journey"."draft_json" AS "draftJson",
      "journey"."current_publication_id" AS "currentPublicationId", "journey"."last_published_at" AS "lastPublishedAt"
    FROM "project" LEFT JOIN "client_journey" AS "journey" ON "journey"."project_id" = "project"."id"
    WHERE "project"."id" = ${projectId} AND ${projectVisibility(scope)}`;
}

export function toClientJourneyAccess(row: ClientJourneyAccessRow | undefined): ClientJourneyAccess | null {
  if (row === undefined) {
    return null;
  }
  return {
    projectId: row.projectId,
    lifecycle: row.lifecycle,
    reportingMode: row.reportingMode,
    requiresOwnerApproval: row.requiresOwnerApproval === 1,
    archivedAt: row.archivedAt,
    publicationCadenceDays: row.publicationCadenceDays,
    updateCadenceDays: row.updateCadenceDays,
    startDate: row.startDate,
    targetDate: row.targetDate,
    projectCreatedAt: row.projectCreatedAt,
    journey:
      row.journeyId === null || row.journeyVersion === null || row.draftJson === null
        ? null
        : {
            id: row.journeyId,
            version: row.journeyVersion,
            draftJson: row.draftJson,
            currentPublicationId: row.currentPublicationId,
            lastPublishedAt: row.lastPublishedAt,
          },
  };
}

export interface ClientJourneyCommandBase extends PlanCommandBase {
  projectId: string;
}

/** A plan failure, or one of the two refinements only client-journey answers carry. */
export type ClientJourneyFailure =
  | PlanFailure
  /** A state rejection that also names the draft fields to fix. */
  | { ok: false; code: "TRANSITION_REJECTED"; reason: ClientJourneyRejectionReason; fieldErrors: FieldErrors }
  /** A source changed since the preview (`B04-L1-06`). */
  | { ok: false; code: "VERSION_CONFLICT"; reason: typeof CLIENT_JOURNEY_CONFLICT_REASONS.sourcesChanged };

export const SOURCES_CHANGED: ClientJourneyFailure = {
  ok: false,
  code: "VERSION_CONFLICT",
  reason: CLIENT_JOURNEY_CONFLICT_REASONS.sourcesChanged,
};

export type LeaderAccess =
  | { ok: true; db: DotteamDb; scope: ActorScope; access: ClientJourneyAccess }
  | { ok: false; failure: PlanFailure };

/** The actor's fresh scope and the visible project, for a leader only (403 inactive, 404, then 403). */
export async function loadLeaderAccess(d1: D1Database, actorId: string, projectId: string): Promise<LeaderAccess> {
  const db = createDb(d1);
  const scope = await loadActorScope(db, actorId);
  if (scope === null) {
    return { ok: false, failure: FORBIDDEN };
  }
  if (!isPathId(projectId)) {
    return { ok: false, failure: NOT_FOUND };
  }
  const [rows] = await readScopedRows<[ClientJourneyAccessRow[]]>(d1, [clientJourneyAccessQuery(scope, projectId)]);
  const access = toClientJourneyAccess(rows[0]);
  if (access === null) {
    return { ok: false, failure: NOT_FOUND };
  }
  if (!clientJourneyRights(scope, access).view) {
    return { ok: false, failure: FORBIDDEN };
  }
  return { ok: true, db, scope, access };
}

/** Maps a failed guarded `client_journey` write; every condition TASK-100 sends is decided here. */
export function clientJourneyGuardFailure(
  result: GuardedMutationFailure,
  fieldErrors: (errors: readonly GuardedFieldError[]) => FieldErrors = (errors) => guardFieldErrors(errors, {}),
): ClientJourneyFailure {
  if (result.code === "PRECONDITION_FAILED" && result.condition === "client_sources_unchanged") {
    return SOURCES_CHANGED;
  }
  return planGuardFailure(
    result,
    {
      client_journey_leader: FORBIDDEN,
      project_owner_approval_satisfied: FORBIDDEN,
      project_not_archived: rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectArchived),
      client_assets_publishable: rejected(CLIENT_JOURNEY_REJECTION_REASONS.assetUnavailable),
      publication_of_journey: rejected(CLIENT_JOURNEY_REJECTION_REASONS.publicationWithdrawn),
    },
    fieldErrors,
  );
}
