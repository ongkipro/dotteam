import {
  PROJECT_LIFECYCLES,
  PROJECT_SUMMARY_TIME_ZONE,
  type ProjectAllowedActions,
  type ProjectArchivedFilter,
  type ProjectDetail,
  type ProjectHealthState,
  type ProjectListItem,
  type ProjectSummaryResponse,
} from "@dotteam/shared/contracts/projects";
import { epochMsToInstant } from "@dotteam/shared";
import { and, count, desc, eq, isNull, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { DotteamDb } from "../../db/client";
import { project, projectTeam, team, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { clientJourneyRights } from "../permissions/project-authority";
import { projectVisibility } from "../permissions/project-visibility";
import {
  canApproveBaselineRevision,
  isProjectPlanLeader,
  lifecycleActionsFrom,
  projectAcceptsPlanWrites,
} from "./plan-project";
import { loadProjectSnapshots, snapshotProjectColumns, type ProjectSnapshot } from "./project-snapshot";

// Project reads (TASK-039, `domain.projects`): list, detail and summary. Every
// query filters the unaliased `project` table through the single TASK-050
// `projectVisibility(scope)` predicate, so a hidden project and an absent one
// look the same, and every response row is built from an explicit field
// allowlist (never a whole-row select). TASK-081 adds live health, progress
// and next milestone to every row (`project-snapshot.ts`, one batch per page),
// a `health` list filter, the detail's `allowedActions` and the summary's
// portfolio health counts. TASK-096 adds the archive stamp `archivedAt` to
// every row and the `clientJourney` actions from `clientJourneyRights()`.
// TASK-101 leaves archived projects out of the list and the summary unless the
// caller asks for them (`archivedCondition`, `B04-L2-09`); the detail still
// serves one.

/** Cursor binding of the project list (`api.pagination`). */
export const PROJECT_LIST_RESOURCE = "projects";
export const PROJECT_LIST_SORT = "updated_at:desc,id:desc";

/** List filters as applied; `q` is already `normalizeName()`d and non-empty. */
export interface ProjectListFilters {
  q?: string;
  lifecycle?: ProjectListItem["lifecycle"];
  teamId?: string;
  needsOwner?: boolean;
  /** Effective live health; applied after the snapshot, so it pages in bounded chunks. */
  health?: ProjectHealthState;
  /** `include` adds archived projects; absent, they are left out. */
  archived?: ProjectArchivedFilter;
}

/** Rows read per chunk while a `health` filter scans past non-matching projects. */
const HEALTH_FILTER_CHUNK = 100;
/** Lifecycles with no live health (`effective: null`); a `health` filter never matches them. */
const HEALTH_CLOSED_LIFECYCLES: ProjectDetail["lifecycle"][] = ["completed", "canceled"];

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
  updateCadenceDays: project.updateCadenceDays,
  createdAt: project.createdAt,
  archivedAt: project.archivedAt,
};

const detailColumns = {
  ...listColumns,
  brief: project.brief,
  publicationCadenceDays: project.publicationCadenceDays,
  onHoldReviewDate: project.onHoldReviewDate,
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
  updateCadenceDays: number;
  createdAt: string;
  archivedAt: string | null;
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

function toListItem(row: ListRow, snapshot: ProjectSnapshot | undefined): ProjectListItem {
  if (snapshot === undefined) {
    throw new Error("project row without a snapshot");
  }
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
    health: snapshot.health,
    progress: snapshot.progress,
    nextMilestone: snapshot.nextMilestone,
    archivedAt: row.archivedAt,
  };
}

async function withSnapshots<Row extends ListRow>(
  db: DotteamDb,
  rows: readonly Row[],
  nowMs: number,
): Promise<{ row: Row; item: ProjectListItem }[]> {
  const snapshots = await loadProjectSnapshots(db, rows, nowMs);
  return rows.map((row) => ({ row, item: toListItem(row, snapshots.get(row.id)) }));
}

/** The one archive rule of the list and the summary counts; `undefined` filters nothing. */
function archivedCondition(filters: Pick<ProjectListFilters, "archived">): SQL | undefined {
  return filters.archived === "include" ? undefined : isNull(project.archivedAt);
}

function filterConditions(filters: ProjectListFilters): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [archivedCondition(filters)];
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

/** The projects `scope` sees whose name holds `q`; `CASE` judges the right before the name, whatever SQLite orders. */
function visibleWithName(scope: ActorScope, q: string | undefined): SQL {
  // `instr` over the stored normalized name: no LIKE pattern, so no
  // wildcard escaping and no D1 LIKE-pattern length limit.
  return q === undefined
    ? projectVisibility(scope)
    : sql`CASE WHEN ${projectVisibility(scope)} THEN instr(${project.nameNormalized}, ${q}) > 0 END`;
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
  const nowMs = Date.now();
  const readChunk = (after: (CursorPosition & { sortValue: string }) | null, limit: number) => {
    const conditions = [visibleWithName(scope, filters.q), ...filterConditions(filters)];
    if (filters.health !== undefined && filters.lifecycle === undefined) {
      conditions.push(notInArray(project.lifecycle, HEALTH_CLOSED_LIFECYCLES));
    }
    if (after !== null) {
      conditions.push(afterCondition(after));
    }
    return db
      .select(listColumns)
      .from(project)
      .innerJoin(user, eq(user.id, project.ownerUserId))
      .where(and(...conditions))
      .orderBy(desc(project.updatedAt), desc(project.id))
      .limit(limit);
  };
  if (filters.health === undefined) {
    const rows = await readChunk(page.after, page.fetchLimit);
    return (await withSnapshots(db, rows, nowMs)).map(({ item }) => item);
  }
  if (filters.lifecycle !== undefined && HEALTH_CLOSED_LIFECYCLES.includes(filters.lifecycle)) {
    return [];
  }
  // Health is computed, not stored: scan the keyset order of open projects in
  // chunks of HEALTH_FILTER_CHUNK and keep matching rows until the page is full
  // or the list ends.
  // lazy: one request may read every visible open project (ceil(n / 100) chunk
  // reads plus one 8-statement snapshot batch each) when few match; fine for a
  // small private workspace's portfolio (hundreds of open projects). Past that,
  // store a derived health column refreshed on writes and filter it in SQL.
  const matches: ProjectListItem[] = [];
  let after = page.after;
  for (;;) {
    const rows = await readChunk(after, HEALTH_FILTER_CHUNK);
    for (const { item } of await withSnapshots(db, rows, nowMs)) {
      if (item.health.effective === filters.health && matches.length < page.fetchLimit) {
        matches.push(item);
      }
    }
    const last = rows.at(-1);
    if (matches.length >= page.fetchLimit || rows.length < HEALTH_FILTER_CHUNK || last === undefined) {
      return matches;
    }
    after = { id: last.id, sortValue: last.updatedAt };
  }
}

/** What `scope` may do on a visible project now (`B03-L2-02`–`07`). */
export function projectAllowedActions(
  scope: ActorScope,
  current: {
    lifecycle: ProjectDetail["lifecycle"];
    reportingMode: ProjectDetail["reportingMode"];
    requiresOwnerApproval: boolean;
    archivedAt: string | null;
  },
  teamIds: readonly string[],
  hasBaseline: boolean,
): ProjectAllowedActions {
  const leader = isProjectPlanLeader(scope, teamIds);
  const open = leader && projectAcceptsPlanWrites(current.lifecycle);
  return {
    lifecycle: leader ? lifecycleActionsFrom(current.lifecycle) : [],
    editTeams: open,
    toggleableTeamIds: !open ? [] : scope.role === "owner" ? null : [...scope.teamIds],
    overrideHealth: open,
    createBaseline:
      open &&
      current.reportingMode === "finite" &&
      (!hasBaseline || canApproveBaselineRevision(scope, current.requiresOwnerApproval)),
    clientJourney: clientJourneyRights(scope, current),
  };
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
  const [{ item }] = (await withSnapshots(db, [row], Date.now())) as [{ row: typeof row; item: ProjectListItem }];
  const hasBaseline = item.progress.reportingMode === "finite" && item.progress.baselineVersion !== null;
  return {
    ...item,
    brief: row.brief,
    publicationCadenceDays: row.publicationCadenceDays,
    updateCadenceDays: row.updateCadenceDays,
    onHoldReviewDate: row.onHoldReviewDate,
    createdAt: row.createdAt,
    allowedActions: projectAllowedActions(
      scope,
      row,
      item.teams.map((teamRef) => teamRef.id),
      hasBaseline,
    ),
  };
}

/**
 * Lifecycle, needs-owner and health counts over the caller's visible projects,
 * under the same visibility and archive predicates as the list.
 */
export async function summarizeProjects(
  db: DotteamDb,
  scope: ActorScope,
  filters: Pick<ProjectListFilters, "archived"> = {},
): Promise<ProjectSummaryResponse["summary"]> {
  const counted = and(projectVisibility(scope), archivedCondition(filters));
  const [rows, openProjects] = await db.batch([
    db
      .select({
        lifecycle: project.lifecycle,
        total: count(),
        needsOwner: sql<number>`COALESCE(SUM(CASE WHEN ${project.needsOwner} = 1 THEN 1 ELSE 0 END), 0)`,
      })
      .from(project)
      .where(counted)
      .groupBy(project.lifecycle),
    db
      .select(snapshotProjectColumns)
      .from(project)
      .where(and(counted, notInArray(project.lifecycle, ["completed", "canceled"]))),
  ]);
  const nowMs = Date.now();
  const snapshots = await loadProjectSnapshots(db, openProjects, nowMs);
  const healthCounts = { on_track: 0, at_risk: 0, off_track: 0, unknown: 0 };
  for (const snapshot of snapshots.values()) {
    if (snapshot.health.effective !== null) {
      healthCounts[snapshot.health.effective] += 1;
    }
  }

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
    healthCounts,
    // Health is computed for this instant; the counts were read just before it.
    computedAt: epochMsToInstant(nowMs),
    timeZone: PROJECT_SUMMARY_TIME_ZONE,
  };
}
