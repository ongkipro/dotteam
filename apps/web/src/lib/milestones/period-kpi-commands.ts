import {
  PLAN_REJECTION_REASONS,
  createPeriodKpiRequestSchema,
  updatePeriodKpiRequestSchema,
  type PeriodKpi,
} from "@dotteam/shared/contracts/milestones";
import { and, eq } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedMutationChanges } from "../../db/guarded-columns";
import { projectPeriodKpi } from "../../db/schema";
import {
  prepareGuardedCreate,
  prepareGuardedMutation,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope } from "../permissions/actor-scope";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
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
import { isProjectPlanLeader, loadPlanProject, projectAcceptsPlanWrites } from "../projects/plan-project";
import { toPeriodKpi } from "./milestone-progress";

// Retainer period KPIs (`POST`/`PATCH .../period-kpis`, TASK-081,
// `B03-L2-05`, DEC-024): leader-only target and approved actual per period;
// `actual: null` reads `"Unknown"`, never `0`. Finite projects are 422
// `REPORTING_MODE_MISMATCH` (they report weighted milestones). One guarded
// create or update with audit, receipt and outbox; SQL checks
// `actor_sees_project` (404), `eligible_project_owner_of_row` for the actor
// (403, the leader rule on the KPI's project) and
// `project_accepts_task_writes` (422).

export const PERIOD_KPI_OPERATIONS = { created: "period_kpi.created", updated: "period_kpi.updated" } as const;
export const PERIOD_ORDER_MESSAGE = "The period cannot end before it starts.";

export interface CreatePeriodKpiCommand extends PlanCommandBase {
  projectId: string;
}

export interface UpdatePeriodKpiCommand extends CreatePeriodKpiCommand {
  kpiId: string;
}

export type PeriodKpiOutcome = PlanOutcome<{ kpi: PeriodKpi }>;

const KPI_COLUMN_FIELDS = {
  name: "name",
  period_start: "periodStart",
  period_end: "periodEnd",
  target_value: "target",
  actual_value: "actual",
  unit: "unit",
  measurement_source: "measurementSource",
};

async function findKpi(db: DotteamDb, projectId: string, kpiId: string): Promise<PeriodKpi | null> {
  const [row] = await db
    .select({
      id: projectPeriodKpi.id,
      name: projectPeriodKpi.name,
      periodStart: projectPeriodKpi.periodStart,
      periodEnd: projectPeriodKpi.periodEnd,
      targetValue: projectPeriodKpi.targetValue,
      actualValue: projectPeriodKpi.actualValue,
      unit: projectPeriodKpi.unit,
      measurementSource: projectPeriodKpi.measurementSource,
      version: projectPeriodKpi.version,
    })
    .from(projectPeriodKpi)
    .where(and(eq(projectPeriodKpi.id, kpiId), eq(projectPeriodKpi.projectId, projectId)))
    .limit(1);
  return row === undefined ? null : toPeriodKpi(row);
}

async function settle(db: DotteamDb, projectId: string, result: GuardedMutationResult): Promise<PeriodKpiOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        project_accepts_task_writes: rejected(PLAN_REJECTION_REASONS.projectClosed),
      },
      (errors) => guardFieldErrors(errors, KPI_COLUMN_FIELDS),
    );
  }
  const kpi = await findKpi(db, projectId, result.result.resourceId);
  if (kpi === null) {
    return NOT_FOUND;
  }
  return { ok: true, replayed: result.replayed, kpi, version: result.result.version, mutationId: result.result.mutationId };
}

/** Scope (403), the visible project (404), leader authority (403); the project as read. */
async function loadLeaderProject(d1: D1Database, command: CreatePeriodKpiCommand) {
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return { ok: false, outcome: FORBIDDEN } as const;
  }
  const project = isPathId(command.projectId) ? await loadPlanProject(db, scope, command.projectId) : null;
  if (project === null) {
    return { ok: false, outcome: NOT_FOUND } as const;
  }
  if (!isProjectPlanLeader(scope, project.teamIds)) {
    return { ok: false, outcome: FORBIDDEN } as const;
  }
  return { ok: true, db, scope, project } as const;
}

/** Checks of `POST /api/v1/projects/:projectId/period-kpis`. */
export async function prepareCreatePeriodKpi(
  d1: D1Database,
  command: CreatePeriodKpiCommand,
): Promise<PreparedPlanCommand<PeriodKpiOutcome>> {
  const loaded = await loadLeaderProject(d1, command);
  if (!loaded.ok) {
    return { status: "resolved", outcome: loaded.outcome };
  }
  const { db, scope, project } = loaded;
  const parsed = parsePlanRequest(command, createPeriodKpiRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  if (project.reportingMode !== "retainer") {
    return { status: "resolved", outcome: rejected(PLAN_REJECTION_REASONS.reportingModeMismatch) };
  }
  if (!projectAcceptsPlanWrites(project.lifecycle)) {
    // A committed create replays even after the project closed.
    const prepared = await prepareGuardedCreate(d1, createCommand());
    if (prepared.status === "resolved" && prepared.result.ok && prepared.result.replayed) {
      return { status: "resolved", outcome: await settle(db, project.id, prepared.result) };
    }
    return { status: "resolved", outcome: rejected(PLAN_REJECTION_REASONS.projectClosed) };
  }
  return {
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuardedCreate(d1, createCommand());
      return settle(db, project.id, prepared.status === "resolved" ? prepared.result : await prepared.commit());
    },
  };

  function createCommand() {
    return {
      actorId: scope.userId,
      transport: command.transport,
      idempotencyKey,
      operation: PERIOD_KPI_OPERATIONS.created,
      resourceTable: "project_period_kpi" as const,
      values: {
        project_id: project.id,
        name: request.name,
        period_start: request.periodStart,
        period_end: request.periodEnd,
        target_value: request.target,
        actual_value: request.actual,
        unit: request.unit,
        measurement_source: request.measurementSource,
      },
      rootConditions: [
        { kind: "actor_sees_project" as const },
        { kind: "eligible_project_owner_of_row" as const, userId: scope.userId },
        { kind: "project_accepts_task_writes" as const },
      ],
    };
  }
}

/** `POST /api/v1/projects/:projectId/period-kpis`. */
export async function createPeriodKpi(d1: D1Database, command: CreatePeriodKpiCommand): Promise<PeriodKpiOutcome> {
  return settlePlanCommand(await prepareCreatePeriodKpi(d1, command));
}

/** Checks of `PATCH /api/v1/projects/:projectId/period-kpis/:kpiId`. */
export async function prepareUpdatePeriodKpi(
  d1: D1Database,
  command: UpdatePeriodKpiCommand,
): Promise<PreparedPlanCommand<PeriodKpiOutcome>> {
  const loaded = await loadLeaderProject(d1, command);
  if (!loaded.ok) {
    return { status: "resolved", outcome: loaded.outcome };
  }
  const { db, scope, project } = loaded;
  const current = isPathId(command.kpiId) ? await findKpi(db, project.id, command.kpiId) : null;
  if (current === null) {
    return { status: "resolved", outcome: NOT_FOUND };
  }
  const parsed = parsePlanRequest(command, updatePeriodKpiRequestSchema);
  if (!parsed.ok) {
    return { status: "resolved", outcome: parsed.outcome };
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > current.version) {
    return { status: "resolved", outcome: VERSION_CONFLICT };
  }
  if (request.expectedVersion === current.version) {
    if (!projectAcceptsPlanWrites(project.lifecycle)) {
      return { status: "resolved", outcome: rejected(PLAN_REJECTION_REASONS.projectClosed) };
    }
    const start = request.periodStart ?? current.periodStart;
    const end = request.periodEnd ?? current.periodEnd;
    if (start > end) {
      return { status: "resolved", outcome: invalid({ periodEnd: [PERIOD_ORDER_MESSAGE] }) };
    }
  }
  const changes: GuardedMutationChanges<"project_period_kpi"> = {};
  if (request.name !== undefined) changes.name = request.name;
  if (request.periodStart !== undefined) changes.period_start = request.periodStart;
  if (request.periodEnd !== undefined) changes.period_end = request.periodEnd;
  if (request.target !== undefined) changes.target_value = request.target;
  if (request.actual !== undefined) changes.actual_value = request.actual;
  if (request.unit !== undefined) changes.unit = request.unit;
  if (request.measurementSource !== undefined) changes.measurement_source = request.measurementSource;
  return {
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuardedMutation(d1, {
        actorId: scope.userId,
        transport: command.transport,
        idempotencyKey,
        operation: PERIOD_KPI_OPERATIONS.updated,
        resourceTable: "project_period_kpi",
        resourceId: current.id,
        expectedVersion: request.expectedVersion,
        changes,
        rootConditions: [
          { kind: "actor_sees_project" },
          { kind: "eligible_project_owner_of_row", userId: scope.userId },
          { kind: "project_accepts_task_writes" },
        ],
      });
      return settle(db, project.id, prepared.status === "resolved" ? prepared.result : await prepared.commit());
    },
  };
}

/** `PATCH /api/v1/projects/:projectId/period-kpis/:kpiId`. */
export async function updatePeriodKpi(d1: D1Database, command: UpdatePeriodKpiCommand): Promise<PeriodKpiOutcome> {
  return settlePlanCommand(await prepareUpdatePeriodKpi(d1, command));
}
