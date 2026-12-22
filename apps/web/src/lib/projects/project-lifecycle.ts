import { calendarDaysBetween, transitionProjectLifecycle, type ProjectLifecycle } from "@dotteam/shared";
import {
  PROJECT_REJECTION_REASONS,
  projectLifecycleRequestSchema,
  type ProjectDetail,
  type ProjectLifecycleAction,
  type ProjectLifecycleRequest,
} from "@dotteam/shared/contracts/projects";
import { createDb, type DotteamDb } from "../../db/client";
import {
  prepareGuardedComposite,
  prepareGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type GuardedUpdateCommandStep,
  type PreparedGuardedMutation,
} from "../guarded-mutation";
import { wibToday } from "../blockers/blocker-commands";
import { loadCurrentBaseline, type CurrentBaselineMilestone } from "../milestones/milestone-read";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  addFieldError,
  emptyFieldErrors,
  guardFieldErrors,
  invalid,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  settlePlanCommand,
  type PlanCommandBase,
  type PlanOutcome,
  type PreparedPlanCommand,
} from "./plan-command";
import { LIFECYCLE_ACTION_TARGETS, isProjectPlanLeader, loadPlanProject, type PlanProject } from "./plan-project";
import { findProject } from "./project-read";

// Project lifecycle (`POST /api/v1/projects/:projectId/lifecycle`, TASK-081,
// `B03-L2-03`, DEC-022 (5)) through `transitionProjectLifecycle`. Leader-only
// (`Staff` 403). `Start` needs a non-empty brief, and `Start`/`Resume` need
// `needs_owner = 0` (422 `OWNER_REQUIRED` while an offboarded owner awaits
// replacement); `On hold` needs a reason and a WIB review date not in the
// past; `Cancel` needs a reason. A finite `Complete` derives deliverable
// acceptance from the current baseline (at least one milestone, every one
// verified); a retainer `Complete` needs an explicit `deliverablesAccepted:
// true` and a reason. Every completion stores `deliverables_accepted = 1`:
// the service never writes a completion without acceptance (the 0006 CHECK
// alone would allow `0`, the TASK-076 carry).
//
// One guarded write stamps the project (pinned to `expectedVersion`, which
// every owner, needs-owner, team, baseline and lifecycle write bumps, so the
// state checked at that version is the state written over) and inserts the
// `project_lifecycle_event` with audit, receipt and outbox; SQL also checks
// `actor_sees_project` (else 404) and `eligible_project_owner_of_row` for the
// actor (a demoted or team-removed leader is 403). A finite completion is a
// composite that also pins every current-baseline milestone at its read
// version and `verified` (a no-op status write, `milestone_in_statuses`), so
// a milestone reopened (TASK-083) between the check and the write refuses it.

export const PROJECT_LIFECYCLE_OPERATION = "project.lifecycle_changed";

export const LIFECYCLE_REASON_REQUIRED_MESSAGE = "Enter a reason.";
export const LIFECYCLE_REVIEW_DATE_REQUIRED_MESSAGE = "Choose the next review date.";
export const LIFECYCLE_REVIEW_DATE_PAST_MESSAGE = "The next review date cannot be in the past (WIB).";
export const LIFECYCLE_FIELD_NOT_FOR_ACTION_MESSAGE = "This field is not accepted for this action.";
export const DELIVERABLES_ACCEPTANCE_REQUIRED_MESSAGE = "Confirm that the agreed deliverables are accepted.";
export const DELIVERABLES_DERIVED_MESSAGE =
  "A finite project derives deliverable acceptance from its verified milestones.";

export interface ProjectLifecycleCommand extends PlanCommandBase {
  projectId: string;
}

export type ProjectLifecycleOutcome = PlanOutcome<{ project: ProjectDetail }>;

/** The target of `action` from `from`; any target of the action when `from` is not its source. */
function lifecycleTarget(action: ProjectLifecycleAction, from: ProjectLifecycle): ProjectLifecycle {
  const targets = LIFECYCLE_ACTION_TARGETS[action];
  const target = targets[from] ?? Object.values(targets)[0];
  if (target === undefined) {
    throw new Error(`lifecycle action ${action} has no target`);
  }
  return target;
}

/** Request fields that do not belong to the action, and missing ones (422 field errors). */
function lifecycleFieldErrors(
  request: ProjectLifecycleRequest,
  reportingMode: PlanProject["reportingMode"],
  today: string,
) {
  const fieldErrors = emptyFieldErrors();
  const { action } = request;
  if (action !== "pause" && request.nextReviewDate !== undefined) {
    addFieldError(fieldErrors, "nextReviewDate", LIFECYCLE_FIELD_NOT_FOR_ACTION_MESSAGE);
  }
  if (action === "complete" && reportingMode === "finite" && request.deliverablesAccepted !== undefined) {
    addFieldError(fieldErrors, "deliverablesAccepted", DELIVERABLES_DERIVED_MESSAGE);
  }
  if (action !== "complete" && request.deliverablesAccepted !== undefined) {
    addFieldError(fieldErrors, "deliverablesAccepted", LIFECYCLE_FIELD_NOT_FOR_ACTION_MESSAGE);
  }
  const needsReason = action === "pause" || action === "cancel" || (action === "complete" && reportingMode === "retainer");
  if (needsReason && request.reason === undefined) {
    addFieldError(fieldErrors, "reason", LIFECYCLE_REASON_REQUIRED_MESSAGE);
  }
  if (action === "pause") {
    if (request.nextReviewDate === undefined) {
      addFieldError(fieldErrors, "nextReviewDate", LIFECYCLE_REVIEW_DATE_REQUIRED_MESSAGE);
    } else if (calendarDaysBetween(today, request.nextReviewDate) < 0) {
      addFieldError(fieldErrors, "nextReviewDate", LIFECYCLE_REVIEW_DATE_PAST_MESSAGE);
    }
  }
  if (action === "complete" && reportingMode === "retainer" && request.deliverablesAccepted !== true) {
    addFieldError(fieldErrors, "deliverablesAccepted", DELIVERABLES_ACCEPTANCE_REQUIRED_MESSAGE);
  }
  return fieldErrors;
}

/** A finite project's deliverables are accepted when its current baseline has milestones, all verified. */
export function finiteDeliverablesAccepted(milestones: readonly CurrentBaselineMilestone[]): boolean {
  return milestones.length > 0 && milestones.every((milestone) => milestone.status === "verified");
}

interface LifecycleBuildInput {
  actorId: string;
  transport: PlanCommandBase["transport"];
  idempotencyKey: string;
  project: PlanProject;
  request: ProjectLifecycleRequest;
  /** The current baseline's milestones, pinned by a finite completion. */
  baselineMilestones: readonly CurrentBaselineMilestone[];
}

/**
 * The guarded write of a lifecycle request. Its shape depends only on the
 * request and the immutable reporting mode (a finite `complete` is a
 * composite), so a retry digests the same `requestPayload` and replays.
 */
export function buildLifecycleCommand(
  input: LifecycleBuildInput,
): { shape: "update"; command: GuardedMutationCommand<"project"> } | { shape: "composite"; command: GuardedCompositeCommand } {
  const { project, request } = input;
  const target = lifecycleTarget(request.action, project.lifecycle);
  const projectStep: GuardedUpdateCommandStep<"project"> = {
    resourceTable: "project",
    resourceId: project.id,
    expectedVersion: request.expectedVersion,
    changes: {
      lifecycle: target,
      on_hold_review_date: request.action === "pause" ? (request.nextReviewDate ?? null) : null,
    },
    children: [
      {
        kind: "insert",
        table: "project_lifecycle_event",
        values: {
          from_lifecycle: project.lifecycle,
          reason: request.reason ?? null,
          next_review_date: request.action === "pause" ? (request.nextReviewDate ?? null) : null,
          // Every completion records acceptance; nothing else may (TASK-076 carry).
          deliverables_accepted: request.action === "complete" ? 1 : 0,
        },
      },
    ],
    rootConditions: [{ kind: "actor_sees_project" }, { kind: "eligible_project_owner_of_row", userId: input.actorId }],
  };
  const identity = {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: PROJECT_LIFECYCLE_OPERATION,
    requestPayload: { projectId: project.id, request },
  };
  if (request.action === "complete" && project.reportingMode === "finite") {
    const milestoneSteps: AnyGuardedUpdateCommandStep[] = input.baselineMilestones.map((milestone) => ({
      resourceTable: "milestone",
      resourceId: milestone.id,
      expectedVersion: milestone.version,
      changes: { status: "verified" },
      rootConditions: [{ kind: "milestone_in_statuses", statuses: ["verified"] }],
    }));
    return { shape: "composite", command: { ...identity, steps: [projectStep, ...milestoneSteps] } };
  }
  return { shape: "update", command: { ...identity, ...projectStep } };
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  result: GuardedMutationResult,
): Promise<ProjectLifecycleOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        milestone_in_statuses: rejected(PROJECT_REJECTION_REASONS.deliverablesNotVerified),
      },
      (errors) => guardFieldErrors(errors, { on_hold_review_date: "nextReviewDate", reason: "reason" }),
    );
  }
  const current = await findProject(db, scope, projectId);
  if (current === null) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    project: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

function prepareGuarded(
  d1: D1Database,
  built: ReturnType<typeof buildLifecycleCommand>,
): Promise<PreparedGuardedMutation> {
  return built.shape === "composite"
    ? prepareGuardedComposite(d1, built.command)
    : prepareGuardedMutation(d1, built.command);
}

/** Checks of `POST /api/v1/projects/:projectId/lifecycle`; `ready` runs the single guarded write. */
export async function prepareProjectLifecycle(
  d1: D1Database,
  command: ProjectLifecycleCommand,
): Promise<PreparedPlanCommand<ProjectLifecycleOutcome>> {
  const decided = (outcome: ProjectLifecycleOutcome) => ({ status: "resolved", outcome }) as const;
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return decided(FORBIDDEN);
  }
  const project = isPathId(command.projectId) ? await loadPlanProject(db, scope, command.projectId) : null;
  if (project === null) {
    return decided(NOT_FOUND);
  }
  if (!isProjectPlanLeader(scope, project.teamIds)) {
    return decided(FORBIDDEN);
  }
  const parsed = parsePlanRequest(command, projectLifecycleRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > project.version) {
    return decided(VERSION_CONFLICT);
  }
  const baseline =
    request.action === "complete" && project.reportingMode === "finite" ? await loadCurrentBaseline(db, project.id) : null;
  const built = buildLifecycleCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    project,
    request,
    baselineMilestones: baseline?.milestones ?? [],
  });
  const ready = (): PreparedPlanCommand<ProjectLifecycleOutcome> => ({
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuarded(d1, built);
      return settle(db, scope, project.id, prepared.status === "resolved" ? prepared.result : await prepared.commit());
    },
  });
  // An older version goes to the guard, which replays its receipt or answers 409.
  if (request.expectedVersion < project.version) {
    return ready();
  }

  const refusal = lifecycleStateRefusal(project, request, baseline?.milestones ?? []);
  if (refusal !== null) {
    return decided(refusal);
  }
  const fieldErrors = lifecycleFieldErrors(request, project.reportingMode, wibToday(command.now ?? Date.now()));
  if (Object.keys(fieldErrors).length > 0) {
    // A pause whose review date passed since a committed request replays it.
    const prepared = await prepareGuarded(d1, built);
    if (prepared.status === "resolved" && prepared.result.ok && prepared.result.replayed) {
      return decided(await settle(db, scope, project.id, prepared.result));
    }
    return decided(invalid(fieldErrors));
  }
  const domain = transitionProjectLifecycle({
    from: project.lifecycle,
    to: lifecycleTarget(request.action, project.lifecycle),
    actor: { id: scope.userId, role: scope.role, capabilities: [] },
    owner_id: project.needsOwner ? null : project.ownerUserId,
    brief_confirmed: project.brief.trim().length > 0,
    deliverables_accepted: request.action === "complete" ? true : undefined,
    reason: request.reason,
    next_review_date: request.nextReviewDate,
    today: wibToday(command.now ?? Date.now()),
  });
  if (!domain.ok) {
    return decided(
      domain.error.code === "FORBIDDEN"
        ? FORBIDDEN
        : domain.error.code === "TRANSITION_REJECTED"
          ? rejected(PROJECT_REJECTION_REASONS.transitionNotAllowed)
          : invalid({ body: [domain.error.message] }),
    );
  }
  return ready();
}

/** State rules at the version read: the transition, owner, brief and deliverables (422). */
function lifecycleStateRefusal(
  project: PlanProject,
  request: ProjectLifecycleRequest,
  baselineMilestones: readonly CurrentBaselineMilestone[],
): ProjectLifecycleOutcome | null {
  if (LIFECYCLE_ACTION_TARGETS[request.action][project.lifecycle] === undefined) {
    return rejected(
      project.lifecycle === "completed" || project.lifecycle === "canceled"
        ? PROJECT_REJECTION_REASONS.projectClosed
        : PROJECT_REJECTION_REASONS.transitionNotAllowed,
    );
  }
  if ((request.action === "start" || request.action === "resume") && project.needsOwner) {
    return rejected(PROJECT_REJECTION_REASONS.ownerRequired);
  }
  if (request.action === "start" && project.brief.trim().length === 0) {
    return rejected(PROJECT_REJECTION_REASONS.briefRequired);
  }
  if (
    request.action === "complete" &&
    project.reportingMode === "finite" &&
    !finiteDeliverablesAccepted(baselineMilestones)
  ) {
    return rejected(PROJECT_REJECTION_REASONS.deliverablesNotVerified);
  }
  return null;
}

/** `POST /api/v1/projects/:projectId/lifecycle`. */
export async function changeProjectLifecycle(
  d1: D1Database,
  command: ProjectLifecycleCommand,
): Promise<ProjectLifecycleOutcome> {
  return settlePlanCommand(await prepareProjectLifecycle(d1, command));
}
