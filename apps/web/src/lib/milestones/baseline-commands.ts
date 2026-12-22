import { createBaselineRevision, createInitialBaseline, type Baseline as DomainBaseline } from "@dotteam/shared";
import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  BASELINE_MILESTONES_MAX,
  PLAN_REJECTION_REASONS,
  createBaselineRequestSchema,
  type Baseline,
  type CreateBaselineRequest,
} from "@dotteam/shared/contracts/milestones";
import { PROJECT_REJECTION_REASONS } from "@dotteam/shared/contracts/projects";
import { and, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { auditEvent } from "../../db/schema";
import {
  prepareGuardedComposite,
  prepareGuardedMutation,
  type AnyGuardedUpdateCommandStep,
  type GuardedCompositeCommand,
  type GuardedMutationCommand,
  type GuardedMutationResult,
  type GuardedUpdateCommandStep,
} from "../guarded-mutation";
import { loadActorScope } from "../permissions/actor-scope";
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
} from "../projects/plan-command";
import {
  canApproveBaselineRevision,
  isProjectPlanLeader,
  loadPlanProject,
  projectAcceptsPlanWrites,
} from "../projects/plan-project";
import { listBaselines, loadCurrentBaseline, type CurrentBaseline } from "./milestone-read";

// Immutable baselines (`POST /api/v1/projects/:projectId/baselines`, TASK-081,
// `B03-L2-04`, AC-05, DEC-020). A project-plan leader creates `v1` from at
// least one positive-weight milestone (`createInitialBaseline`, no reason);
// every later version is `createBaselineRevision` over the current one (add
// and exclude milestones, mandatory reason) and, on a `requiresOwnerApproval`
// project, `owner`-only (`Director`/`CTO` 403). Finite projects only (a
// retainer reports period KPIs, 422 `REPORTING_MODE_MISMATCH`); a
// `completed`/`canceled` project is 422 `PROJECT_CLOSED`.
//
// One guarded project update inserts the `project_baseline` row (its version
// is `MAX + 1` computed in SQL, and the 0006 CHECK ties a reason to every
// `v2+`), the new `milestone` rows and one `project_baseline_milestone` row
// per milestone of the new version with its weight; with exclusions it is a
// composite whose later steps move each excluded milestone to `excluded` at
// its read version. Earlier versions are never written: the guard can only
// insert baseline rows. SQL also checks `actor_sees_project` (404),
// `eligible_project_owner_of_row` for the actor (403),
// `project_accepts_task_writes` (422) and, on a revision,
// `project_owner_approval_satisfied` (403), all in the write's transaction.

export const BASELINE_OPERATION = "project.baseline_created";

export const FIRST_BASELINE_REASON_MESSAGE = "The first baseline has no revision reason.";
export const REVISION_REASON_REQUIRED_MESSAGE = "A baseline revision requires a reason.";
export const FIRST_BASELINE_MILESTONES_MESSAGE = "Add at least one milestone to the first baseline.";
export const FIRST_BASELINE_EXCLUDE_MESSAGE = "The first baseline has nothing to exclude.";
export const REVISION_EMPTY_MESSAGE = "Add or exclude at least one milestone.";
export const BASELINE_SIZE_MESSAGE = `A baseline keeps 1-${BASELINE_MILESTONES_MAX} milestones.`;

export interface CreateBaselineCommand extends PlanCommandBase {
  projectId: string;
}

export type CreateBaselineOutcome = PlanOutcome<{ baseline: Baseline }>;

/** A new milestone of the request with its generated id. */
interface NewMilestone {
  id: string;
  input: CreateBaselineRequest["addMilestones"][number];
}

interface BaselineWrite {
  baselineId: string;
  newMilestones: NewMilestone[];
  /** Every milestone of the new version with its weight. */
  nextMilestones: { id: string; weight: number }[];
  /** Excluded milestones of the current version at their read versions. */
  excluded: { id: string; version: number }[];
}

/**
 * The guarded write of a baseline request. Its shape (composite when the
 * request excludes milestones) depends only on the request, and its digest
 * covers the request, so a retry replays although generated ids differ.
 */
export function buildBaselineCommand(input: {
  actorId: string;
  transport: PlanCommandBase["transport"];
  idempotencyKey: string;
  projectId: string;
  request: CreateBaselineRequest;
  write: BaselineWrite;
}):
  | { shape: "update"; command: GuardedMutationCommand<"project"> }
  | { shape: "composite"; command: GuardedCompositeCommand } {
  const { request, write } = input;
  const children: GuardedChildStatement<"project">[] = [
    { kind: "insert", table: "project_baseline", values: { id: write.baselineId, reason: request.reason } },
    ...write.newMilestones.map(
      ({ id, input: milestone }): GuardedChildStatement<"project"> => ({
        kind: "insert",
        table: "milestone",
        values: {
          id,
          name: milestone.name,
          name_normalized: normalizeName(milestone.name),
          criteria: milestone.criteria,
          weight: milestone.weight,
          start_date: milestone.startDate,
          target_date: milestone.targetDate,
        },
      }),
    ),
    ...write.nextMilestones.map(
      ({ id, weight }): GuardedChildStatement<"project"> => ({
        kind: "insert",
        table: "project_baseline_milestone",
        values: { project_baseline_id: write.baselineId, milestone_id: id, weight },
      }),
    ),
  ];
  const rootConditions: GuardedRootCondition[] = [
    { kind: "actor_sees_project" },
    { kind: "eligible_project_owner_of_row", userId: input.actorId },
    { kind: "project_accepts_task_writes" },
  ];
  if (request.reason !== null) {
    rootConditions.push({ kind: "project_owner_approval_satisfied" });
  }
  const projectStep: GuardedUpdateCommandStep<"project"> = {
    resourceTable: "project",
    resourceId: input.projectId,
    expectedVersion: request.expectedVersion,
    changes: {},
    children,
    rootConditions,
  };
  const identity = {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: BASELINE_OPERATION,
    requestPayload: { projectId: input.projectId, request },
  };
  if (request.excludeMilestoneIds.length > 0) {
    const steps: AnyGuardedUpdateCommandStep[] = [
      projectStep,
      ...write.excluded.map(
        ({ id, version }): AnyGuardedUpdateCommandStep => ({
          resourceTable: "milestone",
          resourceId: id,
          expectedVersion: version,
          // Clear verification columns when excluding a previously verified milestone (`milestone_verification_check`).
          changes: { status: "excluded", verified_at: null, verified_by_user_id: null },
          rootConditions: [
            { kind: "eligible_project_owner_of_row", userId: input.actorId },
            { kind: "milestone_in_statuses", statuses: ["active", "verified"] },
          ],
        }),
      ),
    ];
    return { shape: "composite", command: { ...identity, steps } };
  }
  return { shape: "update", command: { ...identity, ...projectStep } };
}

function domainBaseline(current: CurrentBaseline): DomainBaseline {
  return {
    baseline_version: current.version,
    revision_reason: null,
    milestones: current.milestones.map((milestone) => ({
      id: milestone.id,
      name: milestone.name,
      weight: milestone.weight,
      verified_fraction: milestone.status === "verified" ? 1 : 0,
    })),
  };
}

/**
 * The next version through `createInitialBaseline` or `createBaselineRevision`
 * at the version read, or the request's field errors (422).
 */
function composeBaseline(
  current: CurrentBaseline | null,
  request: CreateBaselineRequest,
): { ok: true; write: BaselineWrite } | { ok: false; outcome: CreateBaselineOutcome } {
  const fieldErrors = emptyFieldErrors();
  const newMilestones = request.addMilestones.map((milestone) => ({ id: crypto.randomUUID(), input: milestone }));
  const domainNew = newMilestones.map(({ id, input: milestone }) => ({
    id,
    name: milestone.name,
    weight: milestone.weight,
    verified_fraction: 0,
  }));
  let next: DomainBaseline;
  if (current === null) {
    if (request.reason !== null) addFieldError(fieldErrors, "reason", FIRST_BASELINE_REASON_MESSAGE);
    if (request.addMilestones.length === 0) addFieldError(fieldErrors, "addMilestones", FIRST_BASELINE_MILESTONES_MESSAGE);
    if (request.excludeMilestoneIds.length > 0) {
      addFieldError(fieldErrors, "excludeMilestoneIds", FIRST_BASELINE_EXCLUDE_MESSAGE);
    }
    if (Object.keys(fieldErrors).length > 0) return { ok: false, outcome: invalid(fieldErrors) };
    next = createInitialBaseline(domainNew);
  } else {
    if (request.reason === null) addFieldError(fieldErrors, "reason", REVISION_REASON_REQUIRED_MESSAGE);
    if (request.addMilestones.length + request.excludeMilestoneIds.length === 0) {
      addFieldError(fieldErrors, "addMilestones", REVISION_EMPTY_MESSAGE);
    }
    if (Object.keys(fieldErrors).length > 0 || request.reason === null) return { ok: false, outcome: invalid(fieldErrors) };
    const revised = createBaselineRevision(domainBaseline(current), {
      add_milestones: domainNew,
      exclude_milestone_ids: request.excludeMilestoneIds,
      reason: request.reason,
    });
    if (!revised.ok) {
      return { ok: false, outcome: invalid({ excludeMilestoneIds: [revised.error.message] }) };
    }
    next = revised.value;
  }
  if (next.milestones.length < 1 || next.milestones.length > BASELINE_MILESTONES_MAX) {
    return { ok: false, outcome: invalid({ addMilestones: [BASELINE_SIZE_MESSAGE] }) };
  }
  const excluded = new Set(request.excludeMilestoneIds);
  return {
    ok: true,
    write: {
      baselineId: crypto.randomUUID(),
      newMilestones,
      nextMilestones: next.milestones.map((milestone) => ({ id: milestone.id, weight: milestone.weight })),
      excluded: (current?.milestones ?? [])
        .filter((milestone) => excluded.has(milestone.id))
        .map((milestone) => ({ id: milestone.id, version: milestone.version })),
    },
  };
}

/**
 * The baseline this mutation inserted, read back from its audited project
 * payload (the generated id is not part of the digest, so a replay finds the
 * original row the same way).
 */
async function baselineOfMutation(db: DotteamDb, projectId: string, mutationId: string): Promise<Baseline | null> {
  const [audit] = await db
    .select({ payloadJson: auditEvent.payloadJson })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.mutationId, mutationId),
        eq(auditEvent.resourceType, "project"),
        eq(auditEvent.resourceId, projectId),
      ),
    )
    .limit(1);
  if (audit === undefined) {
    return null;
  }
  const payload = JSON.parse(audit.payloadJson) as {
    children?: { kind?: string; table?: string; values?: { id?: unknown } }[];
  };
  const baselineId = payload.children?.find((child) => child.table === "project_baseline")?.values?.id;
  return (await listBaselines(db, projectId)).find((baseline) => baseline.id === baselineId) ?? null;
}

async function settle(db: DotteamDb, projectId: string, result: GuardedMutationResult): Promise<CreateBaselineOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        project_owner_approval_satisfied: FORBIDDEN,
        project_accepts_task_writes: rejected(PROJECT_REJECTION_REASONS.projectClosed),
        milestone_in_statuses: invalid({ excludeMilestoneIds: ["Exclude only milestones of the current baseline."] }),
      },
      (errors) => guardFieldErrors(errors, {}, "addMilestones"),
    );
  }
  const baseline = await baselineOfMutation(db, projectId, result.result.mutationId);
  if (baseline === null) {
    throw new Error("committed baseline without its audit row");
  }
  return {
    ok: true,
    replayed: result.replayed,
    baseline,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** Checks of `POST /api/v1/projects/:projectId/baselines`; `ready` runs the single guarded write. */
export async function prepareCreateBaseline(
  d1: D1Database,
  command: CreateBaselineCommand,
): Promise<PreparedPlanCommand<CreateBaselineOutcome>> {
  const decided = (outcome: CreateBaselineOutcome) => ({ status: "resolved", outcome }) as const;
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
  const current = await loadCurrentBaseline(db, project.id);
  const parsed = parsePlanRequest(command, createBaselineRequestSchema);
  // A revision on a strategic project is owner-only (DEC-020), before body errors,
  // except an idempotent replay of the actor's own committed v1 create.
  if (current !== null && !canApproveBaselineRevision(scope, project.requiresOwnerApproval)) {
    if (parsed.ok && parsed.request.expectedVersion < project.version && parsed.request.reason === null) {
      const replayBuilt = buildBaselineCommand({
        actorId: scope.userId,
        transport: command.transport,
        idempotencyKey: parsed.idempotencyKey,
        projectId: project.id,
        request: parsed.request,
        write: {
          baselineId: crypto.randomUUID(),
          newMilestones: parsed.request.addMilestones.map((milestone) => ({
            id: crypto.randomUUID(),
            input: milestone,
          })),
          nextMilestones: [],
          excluded: [],
        },
      });
      const prepared =
        replayBuilt.shape === "composite"
          ? await prepareGuardedComposite(d1, replayBuilt.command)
          : await prepareGuardedMutation(d1, replayBuilt.command);
      if (prepared.status === "resolved" && prepared.result.ok && prepared.result.replayed) {
        return decided(await settle(db, project.id, prepared.result));
      }
    }
    return decided(FORBIDDEN);
  }
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > project.version) {
    return decided(VERSION_CONFLICT);
  }
  if (project.reportingMode !== "finite") {
    return decided(rejected(PLAN_REJECTION_REASONS.reportingModeMismatch));
  }
  const atVersion = request.expectedVersion === project.version;
  if (atVersion && !projectAcceptsPlanWrites(project.lifecycle)) {
    return decided(rejected(PROJECT_REJECTION_REASONS.projectClosed));
  }
  const composed = composeBaseline(current, request);
  let write: BaselineWrite;
  if (composed.ok) {
    write = composed.write;
  } else if (atVersion) {
    return decided(composed.outcome);
  } else {
    // At an older version the composition is unknown; the guard replays or answers 409.
    const newMilestones = request.addMilestones.map((milestone) => ({ id: crypto.randomUUID(), input: milestone }));
    write = {
      baselineId: crypto.randomUUID(),
      newMilestones,
      nextMilestones: newMilestones.map(({ id, input: milestone }) => ({ id, weight: milestone.weight })),
      excluded: request.excludeMilestoneIds.map((id) => ({ id, version: 1 })),
    };
  }
  const built = buildBaselineCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    projectId: project.id,
    request,
    write,
  });
  return {
    status: "ready",
    commit: async () => {
      const prepared =
        built.shape === "composite"
          ? await prepareGuardedComposite(d1, built.command)
          : await prepareGuardedMutation(d1, built.command);
      return settle(db, project.id, prepared.status === "resolved" ? prepared.result : await prepared.commit());
    },
  };
}

/** `POST /api/v1/projects/:projectId/baselines`. */
export async function createBaseline(d1: D1Database, command: CreateBaselineCommand): Promise<CreateBaselineOutcome> {
  return settlePlanCommand(await prepareCreateBaseline(d1, command));
}
