import type {
  Baseline,
  Milestone,
  MilestoneStatus,
  MilestoneTaskLink,
} from "@dotteam/shared/contracts/milestones";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  milestone,
  milestoneTask,
  projectBaseline,
  projectBaselineMilestone,
  projectPeriodKpi,
  task,
  user,
} from "../../db/schema";
import { baselineProgress, type BaselineMilestoneRow, type PeriodKpiRow } from "./milestone-progress";

// Milestone, baseline and period-KPI reads (`domain.milestones`, TASK-081,
// `B03-L2-04`, `B03-L2-05`). Callers first read the project through the
// TASK-050 visibility predicate (`loadPlanProject`), so these reads take a
// project id that is already visible and never widen visibility: every query
// is scoped to that project. Baselines are read-only history: nothing here or
// in the guard updates a `project_baseline` or `project_baseline_milestone` row.

/** A milestone of the current baseline with its stored weight and version. */
export interface CurrentBaselineMilestone extends BaselineMilestoneRow {
  version: number;
}

export interface CurrentBaseline {
  id: string;
  version: number;
  milestones: CurrentBaselineMilestone[];
}

/** The project's highest baseline version with its milestones, or `null` before `v1`. */
export async function loadCurrentBaseline(db: DotteamDb, projectId: string): Promise<CurrentBaseline | null> {
  const [latest] = await db
    .select({ id: projectBaseline.id, version: projectBaseline.baselineVersion })
    .from(projectBaseline)
    .where(eq(projectBaseline.projectId, projectId))
    .orderBy(desc(projectBaseline.baselineVersion))
    .limit(1);
  if (latest === undefined) {
    return null;
  }
  const rows = await db
    .select({
      id: milestone.id,
      name: milestone.name,
      weight: projectBaselineMilestone.weight,
      status: milestone.status,
      targetDate: milestone.targetDate,
      version: milestone.version,
    })
    .from(projectBaselineMilestone)
    .innerJoin(milestone, eq(milestone.id, projectBaselineMilestone.milestoneId))
    .where(eq(projectBaselineMilestone.projectBaselineId, latest.id))
    .orderBy(asc(milestone.targetDate), asc(milestone.id));
  return { id: latest.id, version: latest.version, milestones: rows };
}

/** Every baseline version of the project, newest first, with each version's stored weights. */
export async function listBaselines(db: DotteamDb, projectId: string): Promise<Baseline[]> {
  const [baselineRows, entryRows] = await db.batch([
    db
      .select({
        id: projectBaseline.id,
        version: projectBaseline.baselineVersion,
        reason: projectBaseline.reason,
        createdAt: projectBaseline.createdAt,
        createdById: projectBaseline.createdByUserId,
        createdByName: user.name,
      })
      .from(projectBaseline)
      .innerJoin(user, eq(user.id, projectBaseline.createdByUserId))
      .where(eq(projectBaseline.projectId, projectId))
      .orderBy(desc(projectBaseline.baselineVersion)),
    db
      .select({
        baselineId: projectBaselineMilestone.projectBaselineId,
        milestoneId: milestone.id,
        name: milestone.name,
        weight: projectBaselineMilestone.weight,
        status: milestone.status,
        targetDate: milestone.targetDate,
      })
      .from(projectBaselineMilestone)
      .innerJoin(milestone, eq(milestone.id, projectBaselineMilestone.milestoneId))
      .where(eq(milestone.projectId, projectId))
      .orderBy(asc(milestone.targetDate), asc(milestone.id)),
  ]);
  return baselineRows.map((row) => {
    const milestones = entryRows
      .filter((entry) => entry.baselineId === row.id)
      .map((entry) => ({
        id: entry.milestoneId,
        name: entry.name,
        weight: entry.weight,
        targetDate: entry.targetDate,
        status: entry.status,
      }));
    return {
      id: row.id,
      version: row.version,
      reason: row.reason,
      createdAt: row.createdAt,
      createdBy: { id: row.createdById, name: row.createdByName },
      milestones,
      progress: baselineProgress(milestones),
    };
  });
}

const verifier = alias(user, "verifier");

export interface MilestoneDetailRow {
  id: string;
  name: string;
  criteria: string;
  startDate: string | null;
  targetDate: string;
  status: MilestoneStatus;
  verifiedAt: string | null;
  verifiedById: string | null;
  verifiedByName: string | null;
  version: number;
}

/** Milestones of the project by id with their linked tasks (one batch). */
export async function loadMilestoneDetails(
  db: DotteamDb,
  projectId: string,
  milestoneIds: readonly string[],
): Promise<Map<string, { row: MilestoneDetailRow; tasks: MilestoneTaskLink[] }>> {
  const details = new Map<string, { row: MilestoneDetailRow; tasks: MilestoneTaskLink[] }>();
  if (milestoneIds.length === 0) {
    return details;
  }
  const idsJson = JSON.stringify(milestoneIds);
  const inIds = sql`IN (SELECT "listed_id"."value" FROM json_each(${idsJson}) AS "listed_id")`;
  const [rows, links] = await db.batch([
    db
      .select({
        id: milestone.id,
        name: milestone.name,
        criteria: milestone.criteria,
        startDate: milestone.startDate,
        targetDate: milestone.targetDate,
        status: milestone.status,
        verifiedAt: milestone.verifiedAt,
        verifiedById: milestone.verifiedByUserId,
        // Aliased: `milestone.name` is selected too, and a batch keys rows by column name.
        verifiedByName: sql<string | null>`${verifier.name}`.as("verified_by_name"),
        version: milestone.version,
      })
      .from(milestone)
      .leftJoin(verifier, eq(verifier.id, milestone.verifiedByUserId))
      .where(and(eq(milestone.projectId, projectId), sql`${milestone.id} ${inIds}`)),
    db
      .select({
        milestoneId: milestoneTask.milestoneId,
        taskId: task.id,
        title: task.title,
        taskStatus: task.status,
        required: milestoneTask.required,
      })
      .from(milestoneTask)
      .innerJoin(task, eq(task.id, milestoneTask.taskId))
      .where(and(eq(task.projectId, projectId), sql`${milestoneTask.milestoneId} ${inIds}`))
      .orderBy(asc(task.title), asc(task.id)),
  ]);
  for (const row of rows) {
    details.set(row.id, { row, tasks: [] });
  }
  for (const link of links) {
    details.get(link.milestoneId)?.tasks.push({
      taskId: link.taskId,
      title: link.title,
      status: link.taskStatus,
      required: link.required,
    });
  }
  return details;
}

/** One milestone of the project with its weight in the current baseline (the stored one when excluded). */
export async function findMilestoneOfProject(
  db: DotteamDb,
  projectId: string,
  milestoneId: string,
): Promise<{ id: string; status: MilestoneStatus; version: number; weight: number } | null> {
  const [row] = await db
    .select({ id: milestone.id, status: milestone.status, version: milestone.version, weight: milestone.weight })
    .from(milestone)
    .where(and(eq(milestone.id, milestoneId), eq(milestone.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

export function toMilestone(
  detail: { row: MilestoneDetailRow; tasks: MilestoneTaskLink[] },
  weight: number,
  allowedActions: Milestone["allowedActions"],
): Milestone {
  const { row } = detail;
  return {
    id: row.id,
    name: row.name,
    criteria: row.criteria,
    weight,
    startDate: row.startDate,
    targetDate: row.targetDate,
    status: row.status,
    verifiedAt: row.verifiedAt,
    verifiedBy:
      row.verifiedById === null ? null : { id: row.verifiedById, name: row.verifiedByName ?? row.verifiedById },
    tasks: detail.tasks,
    version: row.version,
    allowedActions,
  };
}

/** The project's period KPIs, newest period first. */
export async function listPeriodKpis(db: DotteamDb, projectId: string): Promise<PeriodKpiRow[]> {
  return db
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
    .where(eq(projectPeriodKpi.projectId, projectId))
    .orderBy(desc(projectPeriodKpi.periodStart), asc(projectPeriodKpi.id));
}

/** Milestone ids of the project that already link each task (a task has at most one milestone). */
export async function loadTaskMilestoneLinks(
  db: DotteamDb,
  projectId: string,
  taskIds: readonly string[],
): Promise<{ projectTaskIds: Set<string>; linkedMilestone: Map<string, string> }> {
  if (taskIds.length === 0) {
    return { projectTaskIds: new Set(), linkedMilestone: new Map() };
  }
  const idsJson = JSON.stringify(taskIds);
  const rows = await db
    .select({ taskId: task.id, milestoneId: milestoneTask.milestoneId })
    .from(task)
    .leftJoin(milestoneTask, eq(milestoneTask.taskId, task.id))
    .where(
      and(
        eq(task.projectId, projectId),
        sql`${task.id} IN (SELECT "listed_id"."value" FROM json_each(${idsJson}) AS "listed_id")`,
      ),
    );
  return {
    projectTaskIds: new Set(rows.map((row) => row.taskId)),
    linkedMilestone: new Map(
      rows.flatMap((row) => (row.milestoneId === null ? [] : [[row.taskId, row.milestoneId] as [string, string]])),
    ),
  };
}
