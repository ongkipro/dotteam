import { epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { recordExternalApprovalRequestSchema } from "@dotteam/shared/contracts/client-journey";
import {
  NOT_FOUND,
  addFieldError,
  emptyFieldErrors,
  invalid,
  parsePlanRequest,
  settlePlanCommand,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import { loadLeaderAccess } from "./publication-access";
import {
  loadPublicationTarget,
  prepareJourneyCommand,
  type ClientPublicationCommand,
  type ClientPublicationOutcome,
} from "./publication-commands";

// `POST …/client/publications/:publicationId/approvals` (TASK-100, `B04-L2-10`,
// AC-CJ-06): a `Manually recorded external approval` typed by a leader for one
// publication and optionally one of its deliverables. Append-only, stored with
// the recorder apart from the claimed approver, and never a verified client
// action: it changes no task, milestone, project or publication.

export const EXTERNAL_APPROVAL_RECORDED_OPERATION = "client_journey.external_approval_recorded";

export const APPROVAL_IN_FUTURE_MESSAGE = "The approval date cannot be in the future.";
export const APPROVAL_BEFORE_PUBLICATION_MESSAGE = "The approval date cannot be before the publication date.";
export const APPROVAL_ASSET_MESSAGE = "Choose a deliverable of this version.";

/** Checks of an approval; `ready` runs the single guarded write. */
export async function prepareRecordExternalApproval(
  d1: D1Database,
  command: ClientPublicationCommand,
): Promise<PreparedPlanCommand<ClientPublicationOutcome>> {
  const resolved = (outcome: ClientPublicationOutcome) => ({ status: "resolved", outcome }) as const;
  const leader = await loadLeaderAccess(d1, command.actorId, command.projectId);
  if (!leader.ok) {
    return resolved(leader.failure);
  }
  const { access, scope } = leader;
  const { publicationId } = command;
  const target = await loadPublicationTarget(d1, access.projectId, publicationId);
  if (target === null || access.journey === null) {
    return resolved(NOT_FOUND);
  }
  const parsed = parsePlanRequest(command, recordExternalApprovalRequestSchema);
  if (!parsed.ok) {
    return resolved(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  const errors = emptyFieldErrors();
  if (request.approvedOn > toWibCalendarDate(epochMsToInstant(command.now ?? Date.now()))) {
    addFieldError(errors, "approvedOn", APPROVAL_IN_FUTURE_MESSAGE);
  }
  if (request.approvedOn < toWibCalendarDate(target.publishedAt)) {
    addFieldError(errors, "approvedOn", APPROVAL_BEFORE_PUBLICATION_MESSAGE);
  }
  // The guard binds an asset to the project only, so its publication is checked
  // here; `client_publication_asset` rows never change after insert.
  const asset = target.assets.find((entry) => entry.publicId === request.assetId);
  if (request.assetId !== undefined && asset === undefined) {
    addFieldError(errors, "assetId", APPROVAL_ASSET_MESSAGE);
  }
  if (Object.keys(errors).length > 0) {
    return resolved(invalid(errors));
  }
  return prepareJourneyCommand(
    d1,
    access.projectId,
    {
      actorId: scope.userId,
      transport: command.transport,
      idempotencyKey,
      operation: EXTERNAL_APPROVAL_RECORDED_OPERATION,
      resourceTable: "client_journey",
      resourceId: access.journey.id,
      expectedVersion: request.expectedVersion,
      changes: {},
      children: [
        {
          kind: "insert",
          table: "client_external_approval",
          values: {
            publication_id: publicationId,
            asset_id: asset?.id ?? null,
            approver_name: request.approverName,
            channel: request.channel,
            evidence_reference: request.evidenceReference,
            approved_on_date: request.approvedOn,
            note: request.note ?? null,
          },
        },
      ],
      rootConditions: [
        { kind: "actor_sees_project" },
        { kind: "client_journey_leader" },
        { kind: "publication_of_journey", publicationId },
      ],
    },
    () => publicationId,
  );
}

export async function recordExternalApproval(
  d1: D1Database,
  command: ClientPublicationCommand,
): Promise<ClientPublicationOutcome> {
  return settlePlanCommand(await prepareRecordExternalApproval(d1, command));
}
