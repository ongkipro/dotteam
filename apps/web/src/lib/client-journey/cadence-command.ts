import { publicationCadenceRequestSchema } from "@dotteam/shared/contracts/client-journey";
import { runGuardedMutation } from "../guarded-mutation";
import { parsePlanRequest } from "../projects/plan-command";
import {
  authorizeSharing,
  settleProjectWrite,
  type ProjectSharingOutcome,
  type SharingCommand,
} from "./share-link-project";

export const PUBLICATION_CADENCE_OPERATION = "project.publication_cadence_changed";

/**
 * `PUT /api/v1/projects/:projectId/publication-cadence` (TASK-101,
 * `B04-L2-04`): the 1-30 day freshness window `/p/*` reads at render time.
 * Refused while archived; nothing is published by this write.
 */
export async function setPublicationCadence(d1: D1Database, command: SharingCommand): Promise<ProjectSharingOutcome> {
  const access = await authorizeSharing(d1, command.actorId, command.projectId);
  if (!access.ok) {
    return access.outcome;
  }
  const { db, scope, project } = access;
  const parsed = parsePlanRequest(command, publicationCadenceRequestSchema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  const result = await runGuardedMutation(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: PUBLICATION_CADENCE_OPERATION,
    resourceTable: "project",
    resourceId: project.id,
    expectedVersion: parsed.request.expectedVersion,
    changes: { publication_cadence_days: parsed.request.cadenceDays },
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "client_journey_leader" }, { kind: "project_not_archived" }],
  });
  return settleProjectWrite(db, scope, project.id, result, { publication_cadence_days: "cadenceDays" });
}
