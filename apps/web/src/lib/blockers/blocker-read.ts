import type { ProjectLifecycle } from "@dotteam/shared";
import type { Blocker, BlockerListQuery, BlockerStatus } from "@dotteam/shared/contracts/blockers";
import { and, asc, eq, gt, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { DotteamDb } from "../../db/client";
import { blocker, project, task, user } from "../../db/schema";
import type { CursorPosition } from "../api/cursor";
import type { ActorScope } from "../permissions/actor-scope";
import { projectVisibility } from "../permissions/project-visibility";
import { blockerAllowedActions } from "./blocker-authority";

// Blocker reads (TASK-061, `domain.blockers`). Every query joins the
// unaliased `project` table and filters it through the single TASK-050
// `projectVisibility(scope)` predicate, so a blocker is visible exactly when
// its project is, and a hidden blocker or project reads like an absent one.
// Response rows are built from an explicit field allowlist; people carry an
// id and a display name, never an email. `allowedActions` is computed for the
// reading scope from the row and its project lifecycle (TASK-079).

/** Cursor binding of the project blocker list (`api.pagination`). */
export const BLOCKER_LIST_RESOURCE = "project-blockers";
export const BLOCKER_LIST_SORT = "follow_up_date:asc,id:asc";

const ownerUser = alias(user, "blocker_owner_user");
const raiserUser = alias(user, "blocker_raiser_user");
const resolverUser = alias(user, "blocker_resolver_user");

const blockerColumns = {
  id: blocker.id,
  taskId: blocker.taskId,
  taskTitle: task.title,
  projectId: blocker.projectId,
  status: blocker.status,
  impact: blocker.impact,
  nextAction: blocker.nextAction,
  followUpDate: blocker.followUpDate,
  required: blocker.required,
  critical: blocker.critical,
  ownerUserId: blocker.ownerUserId,
  ownerName: ownerUser.name,
  raisedByUserId: blocker.raisedByUserId,
  raisedByName: raiserUser.name,
  resolutionReason: blocker.resolutionReason,
  resolvedByUserId: blocker.resolvedByUserId,
  resolvedByName: resolverUser.name,
  resolvedAt: blocker.resolvedAt,
  createdAt: blocker.createdAt,
  updatedAt: blocker.updatedAt,
  version: blocker.version,
  projectLifecycle: project.lifecycle,
};

interface BlockerRow {
  id: string;
  taskId: string;
  taskTitle: string;
  projectId: string;
  status: BlockerStatus;
  impact: string;
  nextAction: string;
  followUpDate: string;
  required: boolean;
  critical: boolean;
  ownerUserId: string;
  ownerName: string;
  raisedByUserId: string;
  raisedByName: string;
  resolutionReason: string | null;
  resolvedByUserId: string | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  projectLifecycle: ProjectLifecycle;
}

function toBlocker(scope: ActorScope, row: BlockerRow): Blocker {
  return {
    id: row.id,
    task: { id: row.taskId, title: row.taskTitle },
    projectId: row.projectId,
    status: row.status,
    impact: row.impact,
    nextAction: row.nextAction,
    followUpDate: row.followUpDate,
    required: row.required,
    critical: row.critical,
    owner: { id: row.ownerUserId, name: row.ownerName },
    raisedBy: { id: row.raisedByUserId, name: row.raisedByName },
    resolutionReason: row.resolutionReason,
    resolvedBy:
      row.resolvedByUserId === null ? null : { id: row.resolvedByUserId, name: row.resolvedByName ?? "" },
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    version: row.version,
    allowedActions: blockerAllowedActions(scope, {
      status: row.status,
      ownerUserId: row.ownerUserId,
      raisedByUserId: row.raisedByUserId,
      projectLifecycle: row.projectLifecycle,
    }),
  };
}

/** The blocker rows joined with their task, project and people, under the predicate. */
function selectVisibleBlockers(db: DotteamDb, scope: ActorScope, conditions: SQL[]) {
  return db
    .select(blockerColumns)
    .from(blocker)
    .innerJoin(task, eq(task.id, blocker.taskId))
    .innerJoin(project, eq(project.id, blocker.projectId))
    .innerJoin(ownerUser, eq(ownerUser.id, blocker.ownerUserId))
    .innerJoin(raiserUser, eq(raiserUser.id, blocker.raisedByUserId))
    .leftJoin(resolverUser, eq(resolverUser.id, blocker.resolvedByUserId))
    .where(and(projectVisibility(scope), ...conditions));
}

/** The fields a blocker command needs to decide authority and build its guarded write. */
export interface VisibleBlocker {
  id: string;
  taskId: string;
  projectId: string;
  status: BlockerStatus;
  ownerUserId: string;
  raisedByUserId: string;
  required: boolean;
  critical: boolean;
  resolvedAt: string | null;
  version: number;
}

/** One blocker the scope may see, or `null` for a hidden and an absent id alike. */
export async function loadVisibleBlocker(
  db: DotteamDb,
  scope: ActorScope,
  blockerId: string,
): Promise<VisibleBlocker | null> {
  const [row] = await db
    .select({
      id: blocker.id,
      taskId: blocker.taskId,
      projectId: blocker.projectId,
      status: blocker.status,
      ownerUserId: blocker.ownerUserId,
      raisedByUserId: blocker.raisedByUserId,
      required: blocker.required,
      critical: blocker.critical,
      resolvedAt: blocker.resolvedAt,
      version: blocker.version,
    })
    .from(blocker)
    .innerJoin(project, eq(project.id, blocker.projectId))
    .where(and(eq(blocker.id, blockerId), projectVisibility(scope)))
    .limit(1);
  return row ?? null;
}

/** One visible blocker in the response allowlist, or `null` for a hidden and an absent id alike. */
export async function findBlocker(db: DotteamDb, scope: ActorScope, blockerId: string): Promise<Blocker | null> {
  const [row] = await selectVisibleBlockers(db, scope, [eq(blocker.id, blockerId)]).limit(1);
  return row === undefined ? null : toBlocker(scope, row);
}

/** Whether the scope sees `projectId`; a hidden and an absent project are both `false`. */
export async function isProjectVisible(db: DotteamDb, scope: ActorScope, projectId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: project.id })
    .from(project)
    .where(and(eq(project.id, projectId), projectVisibility(scope)))
    .limit(1);
  return row !== undefined;
}

/** Keyset condition for `follow_up_date` asc, `id` asc after the cursor row. */
function afterCondition(after: CursorPosition & { sortValue: string }): SQL {
  return or(
    gt(blocker.followUpDate, after.sortValue),
    and(eq(blocker.followUpDate, after.sortValue), gt(blocker.id, after.id)),
  ) as SQL;
}

/**
 * Up to `fetchLimit` blockers of one project the scope sees, ordered by
 * follow-up date then id, after `after` when set (whose `sortValue` is the
 * previous page's last `followUpDate`). The caller answers a project the
 * scope does not see with 404 first (`isProjectVisible`); the predicate here
 * still applies, so a hidden project never lists a row.
 */
export async function listProjectBlockers(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  query: BlockerListQuery,
  page: { after: (CursorPosition & { sortValue: string }) | null; fetchLimit: number },
): Promise<Blocker[]> {
  const conditions: SQL[] = [eq(blocker.projectId, projectId)];
  if (query.status !== undefined) {
    conditions.push(eq(blocker.status, query.status));
  }
  if (page.after !== null) {
    conditions.push(afterCondition(page.after));
  }
  const rows = await selectVisibleBlockers(db, scope, conditions)
    .orderBy(asc(blocker.followUpDate), asc(blocker.id))
    .limit(page.fetchLimit);
  return rows.map((row) => toBlocker(scope, row));
}
