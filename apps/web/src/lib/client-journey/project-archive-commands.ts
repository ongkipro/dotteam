import { applyArchiveShareLinkDisposition, epochMsToInstant } from "@dotteam/shared";
import {
  CLIENT_JOURNEY_REJECTION_REASONS,
  archiveProjectRequestSchema,
  unarchiveProjectRequestSchema,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { and, eq, isNull } from "drizzle-orm";
import { clientJourney, clientPublicationWithdrawal } from "../../db/schema";
import {
  runGuardedComposite,
  runGuardedMutation,
  type AnyGuardedUpdateCommandStep,
} from "../guarded-mutation";
import { ARCHIVABLE_PROJECT_LIFECYCLES } from "../permissions/project-authority";
import {
  FORBIDDEN,
  VERSION_CONFLICT,
  invalid,
  parsePlanRequest,
  rejected,
  settlePlanCommand,
  type PlanFailure,
  type PlanOutcome,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import { activeShareLinksQuery, revokeLinkStep } from "./share-link-commands";
import {
  authorizeSharing,
  settleProjectWrite,
  type ProjectSharingOutcome,
  type SharingCommand,
} from "./share-link-project";
import { countLinksRevokedBy, findShareLink } from "./share-link-read";

// Project archive and unarchive (TASK-101, `domain.project-archive`, AC-15,
// `B04-L1-10`, `B04-L2-09`). Archive is one guarded composite: the project
// stamp, then one step per active link. `applyArchiveShareLinkDisposition`
// decides each link: all are revoked unless one is retained as
// `Final Handover`, pinned to the current publication with an expiry of 1-90
// days. Step 0 (the project) carries every project condition, the exact list
// of active links and, when a link is retained, the owner gate: composite
// failures are reported in step order, so a Director on a strategic project
// gets 403 before any 422. A link created, or a publication replaced or
// withdrawn, between the read and the write fails the whole batch (409).
// Unarchive clears the stamp and touches no link.

export const PROJECT_ARCHIVE_OPERATIONS = {
  archived: "project.archived",
  unarchived: "project.unarchived",
} as const;

export type ArchiveProjectOutcome = PlanOutcome<{
  project: ProjectDetail;
  revokedLinkCount: number;
  finalHandoverLink: ShareLinkView | null;
}>;

/** Checks of `POST /api/v1/projects/:projectId/archive`; `ready` runs the one guarded composite. */
export async function prepareProjectArchive(
  d1: D1Database,
  command: SharingCommand,
): Promise<PreparedPlanCommand<ArchiveProjectOutcome>> {
  const decided = (outcome: PlanFailure) => ({ status: "resolved", outcome }) as const;
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return decided(access.outcome);
  }
  const { db, scope, project } = access;
  const parsed = parsePlanRequest(command, archiveProjectRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const { expectedVersion, finalHandover } = request;
  const nowMs = command.now ?? Date.now();
  const now = epochMsToInstant(nowMs);

  const [links, currentPublications] = await db.batch([
    activeShareLinksQuery(db, project.id),
    db
      .select({ id: clientJourney.currentPublicationId })
      .from(clientJourney)
      .leftJoin(
        clientPublicationWithdrawal,
        eq(clientPublicationWithdrawal.publicationId, clientJourney.currentPublicationId),
      )
      .where(and(eq(clientJourney.projectId, project.id), isNull(clientPublicationWithdrawal.id)))
      .limit(1),
  ]);
  const publicationId = currentPublications[0]?.id ?? null;
  const disposition = applyArchiveShareLinkDisposition({
    actor: { id: scope.userId, role: scope.role, capabilities: [] },
    requiresOwnerApproval: project.requiresOwnerApproval,
    links: links.map((link) => ({
      id: link.id,
      status: link.status,
      expires_at: link.expiresAt,
      final_handover: link.finalHandover,
    })),
    now,
    final_handover:
      finalHandover === undefined ? undefined : { link_id: finalHandover.linkId, expiry_days: finalHandover.expiryDays },
  });
  if (!disposition.ok && disposition.error.code === "FORBIDDEN") {
    return decided(FORBIDDEN);
  }
  if (expectedVersion > project.version) {
    // Never sent to the guard: the project could reach this version before the
    // write, which would then archive it with no link step.
    return decided(VERSION_CONFLICT);
  }

  const linkSteps: AnyGuardedUpdateCommandStep[] = [];
  // An older version cannot commit: the guard replays its receipt or answers
  // 409, and the links read now say nothing about that request.
  if (expectedVersion === project.version) {
    if (project.archivedAt !== null) {
      return decided(rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectArchived));
    }
    if (!(ARCHIVABLE_PROJECT_LIFECYCLES as readonly string[]).includes(project.lifecycle)) {
      return decided(rejected(CLIENT_JOURNEY_REJECTION_REASONS.projectNotClosed));
    }
    if (!disposition.ok) {
      return decided(invalid({ finalHandover: [disposition.error.message] }));
    }
    const versions = new Map(links.map((link) => [link.id, link.version]));
    for (const next of disposition.value) {
      const link = { id: next.id, version: versions.get(next.id) ?? 0 };
      if (next.status === "revoked") {
        linkSteps.push(revokeLinkStep(link, scope.userId, now));
        continue;
      }
      if (publicationId === null) {
        return decided(rejected(CLIENT_JOURNEY_REJECTION_REASONS.noCurrentPublication));
      }
      linkSteps.push({
        resourceTable: "share_link",
        resourceId: link.id,
        expectedVersion: link.version,
        changes: { final_handover: 1, pinned_publication_id: publicationId, expires_at: next.expires_at },
        rootConditions: [{ kind: "publication_is_current", publicationId }],
      });
    }
  }

  const projectStep: AnyGuardedUpdateCommandStep = {
    resourceTable: "project",
    resourceId: project.id,
    expectedVersion,
    changes: { archived_at: now, archived_by_user_id: scope.userId },
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      ...(finalHandover === undefined ? [] : [{ kind: "project_owner_approval_satisfied" } as const]),
      { kind: "project_not_archived" },
      { kind: "project_closed" },
      { kind: "project_active_share_links_listed", linkIds: links.map((link) => link.id) },
    ],
  };
  return {
    status: "ready",
    commit: async () => {
      const result = await runGuardedComposite(d1, {
        actorId: scope.userId,
        transport: command.transport,
        idempotencyKey,
        operation: PROJECT_ARCHIVE_OPERATIONS.archived,
        steps: [projectStep, ...linkSteps],
        requestPayload: { projectId: project.id, request },
      });
      const settled = await settleProjectWrite(db, scope, project.id, result);
      if (!settled.ok) {
        return settled;
      }
      return {
        ...settled,
        revokedLinkCount: await countLinksRevokedBy(db, project.id, settled.mutationId),
        finalHandoverLink:
          finalHandover === undefined ? null : await findShareLink(db, project.id, finalHandover.linkId, nowMs),
      };
    },
  };
}

export async function archiveProject(d1: D1Database, command: SharingCommand): Promise<ArchiveProjectOutcome> {
  return settlePlanCommand(await prepareProjectArchive(d1, command));
}

/** `POST /api/v1/projects/:projectId/unarchive`: clears the stamp; revoked links stay revoked. */
export async function unarchiveProject(d1: D1Database, command: SharingCommand): Promise<ProjectSharingOutcome> {
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return access.outcome;
  }
  const { db, scope, project } = access;
  const parsed = parsePlanRequest(command, unarchiveProjectRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: PROJECT_ARCHIVE_OPERATIONS.unarchived,
    resourceTable: "project",
    resourceId: project.id,
    expectedVersion: parsed.request.expectedVersion,
    changes: { archived_at: null, archived_by_user_id: null },
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }, { kind: "project_archived" }],
  });
  return settleProjectWrite(db, scope, project.id, result);
}
