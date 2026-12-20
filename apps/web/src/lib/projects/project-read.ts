import {
  PROJECT_LIFECYCLES,
  PROJECT_SUMMARY_TIME_ZONE,
  type ProjectDetail,
  type ProjectListItem,
  type ProjectSummaryResponse,
} from "@dotteam/shared/contracts/projects";
import { epochMsToInstant } from "@dotteam/shared";
import { and, count, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { project, projectTeam, team, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";

// Project reads (TASK-039, `domain.projects`): list, detail and summary. Every
// query filters the unaliased `project` table through the single TASK-050
// `projectVisibility(scope)` predicate, so a hidden project and an absent one
// look the same, and every response row is built from an explicit field
// allowlist (never a whole-row select).

/** Cursor binding of the project list (`api.pagination`). */
export const PROJECT_LIST_RESOURCE = "projects";
export const PROJECT_LIST_SORT = "updated_at:desc,id:desc";

/** List filters as applied; `q` is already `normalizeName()`d and non-empty. */
export interface ProjectListFilters {
  q?: string;
  lifecycle?: ProjectListItem["lifecycle"];
  teamId?: string;
  needsOwner?: boolean;
}

/**
 * Participating teams of the current `project` row as a JSON array of
 * `{ id, name }`, read by a correlated subquery so one statement serves the
 * page (no per-row query, no bound-parameter list of page ids).
 */
const teamsJsonSql = sql<string>`(SELECT json_group_array(json_object('id', ${team.id}, 'name', ${team.name})) FROM ${projectTeam} INNER JOIN ${team} ON ${team.id} = ${projectTeam.teamId} WHERE ${projectTeam.projectId} = ${project.id})`;

const listColumns = {
  id: project.id,
  name: project.name,
  lifecycle: project.lifecycle,
  reportingMode: project.reportingMode,
  needsOwner: project.needsOwner,
  requiresOwnerApproval: project.requiresOwnerApproval,
  ownerUserId: project.ownerUserId,
  ownerName: user.name,
  teamsJson: teamsJsonSql,
  startDate: project.startDate,
  targetDate: project.targetDate,
  updatedAt: project.updatedAt,
  version: project.version,
};

const detailColumns = {
  ...listColumns,
  brief: project.brief,
  publicationCadenceDays: project.publicationCadenceDays,
  createdAt: project.createdAt,
};

interface ListRow {
  id: string;
  name: string;
  lifecycle: ProjectListItem["lifecycle"];
  reportingMode: ProjectListItem["reportingMode"];
  needsOwner: boolean;
  requiresOwnerApproval: boolean;
  ownerUserId: string;
  ownerName: string;
  teamsJson: string;
  startDate: string | null;
  targetDate: string | null;
  updatedAt: string;
  version: number;
}

function parseTeams(json: string): ProjectListItem["teams"] {
  const teams = JSON.parse(json) as { id: string; name: string }[];
  return teams
    .map(({ id, name }) => ({ id, name }))
    .sort((left, right) =>
      left.name === right.name ? compareText(left.id, right.id) : compareText(left.name, right.name),
    );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toListItem(row: ListRow): ProjectListItem {
  return {
    id: row.id,
    name: row.name,
    lifecycle: row.lifecycle,
    reportingMode: row.reportingMode,
    needsOwner: row.needsOwner,
    requiresOwnerApproval: row.requiresOwnerApproval,
    owner: { id: row.ownerUserId, name: row.ownerName },
    teams: parseTeams(row.teamsJson),
    startDate: row.startDate,
    targetDate: row.targetDate,
    updatedAt: row.updatedAt,
    version: row.version,
  };
}

function filterConditions(filters: ProjectListFilters): SQL[] {
  const conditions: SQL[] = [];
  if (filters.q !== undefined) {
    // `instr` over the stored normalized name: no LIKE pattern, so no
    // wildcard escaping and no D1 LIKE-pattern length limit.
    conditions.push(sql`instr(${project.nameNormalized}, ${filters.q}) > 0`);
  }
  if (filters.lifecycle !== undefined) {
    conditions.push(eq(project.lifecycle, filters.lifecycle));
  }
  if (filters.teamId !== undefined) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM ${projectTeam} WHERE ${projectTeam.projectId} = ${project.id} AND ${projectTeam.teamId} = ${filters.teamId})`,
    );
  }
  if (filters.needsOwner !== undefined) {
    conditions.push(eq(project.needsOwner, filters.needsOwner));
  }
  return conditions;
}

/** Keyset condition for `updated_at` desc, `id` desc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    lt(project.updatedAt, after.sortValue),
    and(eq(project.updatedAt, after.sortValue), lt(project.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` visible projects ordered by `updated_at` desc, then `id`
 * desc, after `after` when set. `after.sortValue` must be the `updatedAt` of
 * the previous page's last row.
 */
export async function listProjects(
  db: DotteamDb,
  scope: ActorScope,
  filters: ProjectListFilters,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<ProjectListItem[]> {
  const conditions = [projectVisibility(scope), ...filterConditions(filters)];
  if (page.after !== null) {
    conditions.push(afterCondition(page.after));
  }
  const rows = await db
    .select(listColumns)
    .from(project)
    .innerJoin(user, eq(user.id, project.ownerUserId))
    .where(and(...conditions))
    .orderBy(desc(project.updatedAt), desc(project.id))
    .limit(page.fetchLimit);
  return rows.map(toListItem);
}

/** One visible project, or `null` for a hidden and an absent id alike. */
export async function findProject(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
): Promise<ProjectDetail | null> {
  const [row] = await db
    .select(detailColumns)
    .from(project)
    .innerJoin(user, eq(user.id, project.ownerUserId))
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  if (row === undefined) {
    return null;
  }
  return {
    ...toListItem(row),
    brief: row.brief,
    publicationCadenceDays: row.publicationCadenceDays,
    createdAt: row.createdAt,
  };
}

/**
 * Lifecycle and needs-owner counts over the caller's visible projects, from
 * one grouped query under the same predicate as the list.
 */
export async function summarizeProjects(
  db: DotteamDb,
  scope: ActorScope,
): Promise<ProjectSummaryResponse["summary"]> {
  const rows = await db
    .select({
      lifecycle: project.lifecycle,
      total: count(),
      needsOwner: sql<number>`COALESCE(SUM(CASE WHEN ${project.needsOwner} = 1 THEN 1 ELSE 0 END), 0)`,
    })
    .from(project)
    .where(projectVisibility(scope))
    .groupBy(project.lifecycle);

  const lifecycleCounts = Object.fromEntries(
    PROJECT_LIFECYCLES.map((lifecycle) => [lifecycle, 0]),
  ) as ProjectSummaryResponse["summary"]["lifecycleCounts"];
  let total = 0;
  let needsOwner = 0;
  for (const row of rows) {
    lifecycleCounts[row.lifecycle] = row.total;
    total += row.total;
    needsOwner += Number(row.needsOwner);
  }
  return {
    total,
    lifecycleCounts,
    needsOwner,
    // Workers advance the clock after I/O, so this is the time the counts were read.
    computedAt: epochMsToInstant(Date.now()),
    timeZone: PROJECT_SUMMARY_TIME_ZONE,
  };
}
