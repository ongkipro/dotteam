import type { Blocker, HealthMilestone, HealthTask, ProjectLifecycle } from "@dotteam/shared";
import type { NextMilestone } from "@dotteam/shared/contracts/milestones";
import type {
  HealthOverrideView,
  ProjectHealthView,
  ProjectProgressSummary,
  ProjectReportingMode,
} from "@dotteam/shared/contracts/projects";
import { epochMsToInstant } from "@dotteam/shared";
import { and, count, desc, eq, max, ne, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import {
  blocker,
  milestone,
  milestoneTask,
  project,
  projectBaseline,
  projectBaselineMilestone,
  projectHealthOverride,
  projectLifecycleEvent,
  projectPeriodKpi,
  projectUpdate,
  task,
  user,
} from "../../db/schema";
import { buildProjectHealthView } from "../health/project-health";
import { baselineProgress, pickNextMilestone, type BaselineMilestoneRow } from "../milestones/milestone-progress";

// Live per-project health, progress and next milestone for a set of projects
// (TASK-081 list, detail, summary and health reads), from one `db.batch` of
// eight grouped reads whatever the number of projects: every statement takes
// the ids as one JSON-array parameter read through `json_each(?)`, so the
// D1 100-bound-parameter limit never applies. Callers pass only projects they
// already read through the TASK-050 visibility predicate.

export interface SnapshotProject {
  id: string;
  lifecycle: ProjectLifecycle;
  reportingMode: ProjectReportingMode;
  updateCadenceDays: number;
  createdAt: string;
}

export interface ProjectSnapshot {
  health: ProjectHealthView;
  progress: ProjectProgressSummary;
  nextMilestone: NextMilestone;
  /** The current baseline's milestones with their stored weights (empty before `v1`). */
  baselineMilestones: BaselineMilestoneRow[];
}

/** `column IN (the JSON array of ids)`; a single bound parameter. */
function inIdList(column: AnySQLiteColumn, idsJson: string): SQL {
  return sql`${column} IN (SELECT "listed_id"."value" FROM json_each(${idsJson}) AS "listed_id")`;
}

function groupBy<Row, Key>(rows: readonly Row[], key: (row: Row) => Key): Map<Key, Row[]> {
  const groups = new Map<Key, Row[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) {
      groups.set(key(row), [row]);
    } else {
      group.push(row);
    }
  }
  return groups;
}

/** The current baseline version of each project: its highest `baseline_version`. */
const latestBaselineVersion = sql`(SELECT MAX("latest_baseline"."baseline_version") FROM "project_baseline" AS "latest_baseline"
  WHERE "latest_baseline"."project_id" = ${projectBaseline.projectId})`;

export async function loadProjectSnapshots(
  db: DotteamDb,
  projects: readonly SnapshotProject[],
  nowMs: number,
): Promise<Map<string, ProjectSnapshot>> {
  const snapshots = new Map<string, ProjectSnapshot>();
  if (projects.length === 0) {
    return snapshots;
  }
  const idsJson = JSON.stringify(projects.map((row) => row.id));
  const now = epochMsToInstant(nowMs);
  const [milestoneRows, linkRows, blockerRows, updateRows, activationRows, overrideRows, baselineRows, kpiRows] =
    await db.batch([
      db
        .select({
          projectId: milestone.projectId,
          id: milestone.id,
          name: milestone.name,
          status: milestone.status,
          targetDate: milestone.targetDate,
        })
        .from(milestone)
        .where(inIdList(milestone.projectId, idsJson)),
      db
        .select({ milestoneId: milestoneTask.milestoneId, required: milestoneTask.required, taskStatus: task.status })
        .from(milestoneTask)
        .innerJoin(task, eq(task.id, milestoneTask.taskId))
        .where(inIdList(task.projectId, idsJson)),
      db
        .select({
          projectId: blocker.projectId,
          id: blocker.id,
          required: blocker.required,
          critical: blocker.critical,
          createdAt: blocker.createdAt,
        })
        .from(blocker)
        .where(and(inIdList(blocker.projectId, idsJson), ne(blocker.status, "resolved"))),
      db
        .select({ projectId: projectUpdate.projectId, lastPostedAt: max(projectUpdate.postedAt) })
        .from(projectUpdate)
        .where(and(inIdList(projectUpdate.projectId, idsJson), eq(projectUpdate.status, "posted")))
        .groupBy(projectUpdate.projectId),
      db
        .select({ projectId: projectLifecycleEvent.projectId, lastActivatedAt: max(projectLifecycleEvent.createdAt) })
        .from(projectLifecycleEvent)
        .where(and(inIdList(projectLifecycleEvent.projectId, idsJson), eq(projectLifecycleEvent.toLifecycle, "active")))
        .groupBy(projectLifecycleEvent.projectId),
      db
        .select({
          id: projectHealthOverride.id,
          projectId: projectHealthOverride.projectId,
          health: projectHealthOverride.health,
          reason: projectHealthOverride.reason,
          actorUserId: projectHealthOverride.actorUserId,
          actorName: user.name,
          actorRole: projectHealthOverride.actorRole,
          recordedAt: projectHealthOverride.createdAt,
          expiresAt: projectHealthOverride.expiresAt,
        })
        .from(projectHealthOverride)
        .innerJoin(user, eq(user.id, projectHealthOverride.actorUserId))
        .where(and(inIdList(projectHealthOverride.projectId, idsJson), sql`${projectHealthOverride.expiresAt} > ${now}`))
        .orderBy(desc(projectHealthOverride.createdAt), desc(sql`"project_health_override"."rowid"`)),
      db
        .select({
          projectId: projectBaseline.projectId,
          baselineVersion: projectBaseline.baselineVersion,
          milestoneId: projectBaselineMilestone.milestoneId,
          weight: projectBaselineMilestone.weight,
        })
        .from(projectBaseline)
        .innerJoin(projectBaselineMilestone, eq(projectBaselineMilestone.projectBaselineId, projectBaseline.id))
        .where(
          and(inIdList(projectBaseline.projectId, idsJson), sql`${projectBaseline.baselineVersion} = ${latestBaselineVersion}`),
        ),
      db
        .select({
          projectId: projectPeriodKpi.projectId,
          total: count(),
          unknownActuals: sql<number>`COALESCE(SUM(CASE WHEN ${projectPeriodKpi.actualValue} IS NULL THEN 1 ELSE 0 END), 0)`,
        })
        .from(projectPeriodKpi)
        .where(inIdList(projectPeriodKpi.projectId, idsJson))
        .groupBy(projectPeriodKpi.projectId),
    ]);

  const milestonesByProject = groupBy(milestoneRows, (row) => row.projectId);
  const milestoneById = new Map(milestoneRows.map((row) => [row.id, row]));
  const blockersByProject = groupBy(blockerRows, (row) => row.projectId);
  const lastPosted = new Map(updateRows.map((row) => [row.projectId, row.lastPostedAt]));
  const lastActivated = new Map(activationRows.map((row) => [row.projectId, row.lastActivatedAt]));
  const baselineByProject = groupBy(baselineRows, (row) => row.projectId);
  const kpisByProject = new Map(kpiRows.map((row) => [row.projectId, row]));
  const overrideByProject = new Map<string, HealthOverrideView>();
  for (const row of overrideRows) {
    if (!overrideByProject.has(row.projectId)) {
      overrideByProject.set(row.projectId, {
        id: row.id,
        health: row.health,
        reason: row.reason,
        actor: { id: row.actorUserId, name: row.actorName },
        actorRole: row.actorRole,
        recordedAt: row.recordedAt,
        expiresAt: row.expiresAt,
      });
    }
  }
  const tasksByProject = new Map<string, HealthTask[]>();
  for (const link of linkRows) {
    const linked = milestoneById.get(link.milestoneId);
    if (linked === undefined) {
      continue;
    }
    const tasks = tasksByProject.get(linked.projectId) ?? [];
    tasks.push({ milestone_id: link.milestoneId, required: link.required, status: link.taskStatus });
    tasksByProject.set(linked.projectId, tasks);
  }

  for (const row of projects) {
    const milestones: HealthMilestone[] = (milestonesByProject.get(row.id) ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      state: item.status,
      target_date: item.targetDate,
    }));
    const openBlockers: Blocker[] = (blockersByProject.get(row.id) ?? []).map((item) => ({
      id: item.id,
      required: item.required,
      critical: item.critical,
      opened_at: item.createdAt,
      resolved_at: null,
    }));
    const clockStarts = [row.createdAt, lastPosted.get(row.id), lastActivated.get(row.id)].filter(
      (value): value is string => typeof value === "string",
    );
    const health = buildProjectHealthView(
      {
        lifecycle: row.lifecycle,
        milestones,
        tasks: tasksByProject.get(row.id) ?? [],
        openBlockers,
        updateCadenceDays: row.updateCadenceDays,
        lastUpdateAt: clockStarts.sort().at(-1) ?? row.createdAt,
        override: overrideByProject.get(row.id) ?? null,
      },
      nowMs,
    );
    const baselineMilestones: BaselineMilestoneRow[] = [];
    for (const entry of baselineByProject.get(row.id) ?? []) {
      const stored = milestoneById.get(entry.milestoneId);
      if (stored !== undefined) {
        baselineMilestones.push({
          id: stored.id,
          name: stored.name,
          weight: entry.weight,
          status: stored.status,
          targetDate: stored.targetDate,
        });
      }
    }
    // Deterministic order, as `loadCurrentBaseline`: target date, then id.
    baselineMilestones.sort((left, right) =>
      left.targetDate === right.targetDate
        ? left.id < right.id
          ? -1
          : left.id > right.id
            ? 1
            : 0
        : left.targetDate < right.targetDate
          ? -1
          : 1,
    );
    const baselineVersion = baselineByProject.get(row.id)?.[0]?.baselineVersion ?? null;
    const kpis = kpisByProject.get(row.id);
    const progress: ProjectProgressSummary =
      row.reportingMode === "retainer"
        ? {
            reportingMode: "retainer",
            periodKpiCount: kpis?.total ?? 0,
            unknownActualCount: Number(kpis?.unknownActuals ?? 0),
          }
        : {
            reportingMode: "finite",
            baselineVersion,
            progress:
              baselineVersion === null ? { kind: "unknown", reason: "no_baseline" } : baselineProgress(baselineMilestones),
          };
    snapshots.set(row.id, {
      health,
      progress,
      nextMilestone: row.reportingMode === "finite" ? pickNextMilestone(baselineMilestones) : null,
      baselineMilestones,
    });
  }
  return snapshots;
}

/** Snapshot columns of the unaliased `project` table, for callers that read projects themselves. */
export const snapshotProjectColumns = {
  id: project.id,
  lifecycle: project.lifecycle,
  reportingMode: project.reportingMode,
  updateCadenceDays: project.updateCadenceDays,
  createdAt: project.createdAt,
};
