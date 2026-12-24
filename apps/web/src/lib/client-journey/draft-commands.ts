import {
  saveClientDraftRequestSchema,
  type ClientJourneyDraft,
  type SaveClientDraftResponse,
} from "@dotteam/shared/contracts/client-journey";
import type { FieldErrors } from "@dotteam/shared/contracts/common";
import { z } from "zod";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import {
  VERSION_CONFLICT,
  addFieldError,
  emptyFieldErrors,
  invalid,
  parsePlanRequest,
  settlePlanCommand,
  type PreparedPlanCommand,
} from "../projects/plan-command";
import { UNKNOWN_FIELD_MESSAGE } from "../projects/project-create";
import {
  clientJourneyGuardFailure,
  loadLeaderAccess,
  type ClientJourneyCommandBase,
  type ClientJourneyFailure,
} from "./publication-access";

// `PUT /api/v1/projects/:projectId/client/draft` (TASK-100, `B04-L2-02`): the
// whole shared draft on every save. The first save (`expectedVersion: null`)
// creates the journey, every later one updates it at `expectedVersion`; both
// are one guarded write that re-checks visibility, leadership and the archive
// state in SQL. Field errors use dotted request paths
// (`draft.nextAction.dueDate`), so the editor shows them inline.

export const CLIENT_DRAFT_OPERATIONS = {
  created: "client_journey.draft_created",
  saved: "client_journey.draft_saved",
} as const;

export const DUPLICATE_DELIVERABLE_MESSAGE = "This deliverable is already listed.";

export type SaveClientDraftOutcome = SaveClientDraftResponse | ClientJourneyFailure;

function requestFieldErrors(error: z.ZodError): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  for (const issue of error.issues) {
    const path = issue.path.map(String);
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        addFieldError(fieldErrors, [...path, key].join("."), UNKNOWN_FIELD_MESSAGE);
      }
      continue;
    }
    addFieldError(fieldErrors, path.length === 0 ? "body" : path.join("."), issue.message);
  }
  return fieldErrors;
}

/** A file revision or link listed twice would share one public deliverable id. */
function duplicateDeliverableErrors(draft: ClientJourneyDraft): FieldErrors {
  const fieldErrors = emptyFieldErrors();
  const seen = new Set<string>();
  draft.deliverables.forEach((item, index) => {
    const [field, reference] = item.kind === "file" ? ["fileRevisionId", item.fileRevisionId] : ["url", item.url];
    const key = `${item.kind}:${reference}`;
    if (seen.has(key)) {
      addFieldError(fieldErrors, `draft.deliverables.${index}.${field}`, DUPLICATE_DELIVERABLE_MESSAGE);
    }
    seen.add(key);
  });
  return fieldErrors;
}

function settle(result: GuardedMutationResult, draft: ClientJourneyDraft): SaveClientDraftOutcome {
  if (result.ok) {
    return { ok: true, draft, version: result.result.version, mutationId: result.result.mutationId };
  }
  // A concurrent first save already created the project's one journey.
  if (result.code === "VALIDATION_FAILED" && result.fieldErrors.some((error) => error.field === "values.project_id")) {
    return VERSION_CONFLICT;
  }
  return clientJourneyGuardFailure(result);
}

/** Checks of a draft save; `ready` runs the single guarded write. */
export async function prepareSaveClientDraft(
  d1: D1Database,
  command: ClientJourneyCommandBase,
): Promise<PreparedPlanCommand<SaveClientDraftOutcome>> {
  const resolved = (outcome: SaveClientDraftOutcome) => ({ status: "resolved", outcome }) as const;
  const leader = await loadLeaderAccess(d1, command.actorId, command.projectId);
  if (!leader.ok) {
    return resolved(leader.failure);
  }
  const body = parsePlanRequest(command, z.unknown());
  if (!body.ok) {
    return resolved(body.outcome);
  }
  const parsed = saveClientDraftRequestSchema.safeParse(body.request);
  if (!parsed.success) {
    return resolved(invalid(requestFieldErrors(parsed.error)));
  }
  const { draft, expectedVersion } = parsed.data;
  const duplicates = duplicateDeliverableErrors(draft);
  if (Object.keys(duplicates).length > 0) {
    return resolved(invalid(duplicates));
  }
  const { access, scope } = leader;
  const base = {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey: body.idempotencyKey,
    resourceTable: "client_journey",
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "client_journey_leader" },
      { kind: "project_not_archived" },
    ] satisfies GuardedRootCondition[],
  } as const;
  const draftJson = JSON.stringify(draft);
  let prepared: PreparedGuardedMutation;
  if (expectedVersion === null) {
    prepared = await prepareGuardedCreate(d1, {
      ...base,
      operation: CLIENT_DRAFT_OPERATIONS.created,
      values: { project_id: access.projectId, draft_json: draftJson },
    });
  } else if (access.journey === null) {
    return resolved(VERSION_CONFLICT);
  } else {
    prepared = await prepareGuardedMutation(d1, {
      ...base,
      operation: CLIENT_DRAFT_OPERATIONS.saved,
      resourceId: access.journey.id,
      expectedVersion,
      changes: { draft_json: draftJson },
    });
  }
  return prepared.status === "resolved"
    ? resolved(settle(prepared.result, draft))
    : { status: "ready", commit: async () => settle(await prepared.commit(), draft) };
}

export async function saveClientDraft(d1: D1Database, command: ClientJourneyCommandBase): Promise<SaveClientDraftOutcome> {
  return settlePlanCommand(await prepareSaveClientDraft(d1, command));
}
