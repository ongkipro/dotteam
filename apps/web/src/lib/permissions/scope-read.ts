import { normalizeName } from "@dotteam/shared/contracts/common";
import {
  RESOURCE_SCOPE_LIST_MAX,
  type ResourceScopeListQuery,
  type ResourceScopeListResponse,
  type ResourceScopeMember,
  type ResourceScopePeopleQuery,
  type ResourceScopeType,
} from "@dotteam/shared/contracts/resource-scope";
import { sql, type SQL } from "drizzle-orm";
import type { CursorPosition } from "../api/cursor";
import { readScopedRows } from "../coordination/scoped-statements";
import { openProjectSql } from "./conversation-access-sql";
import { visibilitySqlToDrizzle, type RenderedVisibilitySql } from "./project-visibility-sql";
import { namedScopeSql, scopeLedSql, scopeReadableSql } from "./scope-visibility-sql";

// Scope and people lists of the pickers (TASK-205, `api.resource-scopes`,
// AC-14, DEC-028, `KP-R1`, `KP-R3`). Who reads and who leads a scope is decided
// inside each statement by the predicates of TASK-197 over the current rows,
// so a picker offers exactly the scopes and people a write accepts. Each list
// is one D1 batch that starts with an access probe, and binds a fixed number of
// parameters whatever the number of teams, projects or people.

/** Cursor binding of the people list (`api.pagination`). */
export const SCOPE_PEOPLE_RESOURCE = "resource-scope-people";
export const SCOPE_PEOPLE_SORT = "name:asc,id:asc";

const bound = (value: string): RenderedVisibilitySql => ({ sql: "?", params: [value] });
const column = (name: string): RenderedVisibilitySql => ({ sql: name, params: [] });

/** `user` reads, or leads, the scope that only its type and `id` name. */
function hasRight(
  right: typeof scopeReadableSql | typeof scopeLedSql,
  user: RenderedVisibilitySql,
  scopeType: ResourceScopeType,
  id: RenderedVisibilitySql | null,
): SQL {
  const scope = namedScopeSql(scopeType, id, "target_scope");
  const rule = right("target_scope", user, "reader");
  return visibilitySqlToDrizzle({
    sql: `EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${rule.sql})`,
    params: [...scope.params, ...rule.params],
  });
}

type ScopeOption = ResourceScopeListResponse["teams"][number];
interface ScopeOptionRow {
  id: string;
  name: string;
  can_lead: number;
  accepts_writes: number;
}

/** The teams or projects `actorId` reads that match, one more than the list holds. */
function scopeOptionsSql(actorId: string, table: "team" | "project", { q, teamId }: ResourceScopeListQuery): SQL {
  const actor = bound(actorId);
  const id = column(`"listed"."id"`);
  const conditions = [hasRight(scopeReadableSql, actor, table, id)];
  if (q !== undefined) {
    conditions.push(sql`instr("listed"."name_normalized", ${normalizeName(q)}) > 0`);
  }
  if (teamId !== undefined && table === "team") {
    conditions.push(sql`"listed"."id" = ${teamId}`);
  }
  if (teamId !== undefined && table === "project") {
    // A hidden team gives nothing, although the actor may read a project it takes part in.
    conditions.push(
      sql`EXISTS (SELECT 1 FROM "project_team" AS "taking_part"
        WHERE "taking_part"."project_id" = "listed"."id" AND "taking_part"."team_id" = ${teamId})`,
      hasRight(scopeReadableSql, actor, "team", bound(teamId)),
    );
  }
  return sql`SELECT "listed"."id", "listed"."name", ${hasRight(scopeLedSql, actor, table, id)} AS "can_lead",
      ${sql.raw(table === "project" ? openProjectSql("listed") : "1")} AS "accepts_writes"
    FROM ${sql.raw(`"${table}"`)} AS "listed" WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY "listed"."name_normalized", "listed"."id" LIMIT ${RESOURCE_SCOPE_LIST_MAX + 1}`;
}

/** The scopes `actorId` reads now, by name; `null` for somebody who is no active member any more. */
export async function listResourceScopes(
  d1: D1Database,
  actorId: string,
  query: ResourceScopeListQuery,
): Promise<ResourceScopeListResponse | null> {
  const actor = bound(actorId);
  const [[organization], teams, projects] = await readScopedRows<
    [{ readable: number; can_lead: number }[], ScopeOptionRow[], ScopeOptionRow[]]
  >(d1, [
    sql`SELECT ${hasRight(scopeReadableSql, actor, "organization", null)} AS "readable",
      ${hasRight(scopeLedSql, actor, "organization", null)} AS "can_lead"`,
    scopeOptionsSql(actorId, "team", query),
    scopeOptionsSql(actorId, "project", query),
  ]);
  if (organization?.readable !== 1) {
    return null;
  }
  const options = (rows: ScopeOptionRow[]): ScopeOption[] =>
    rows.slice(0, RESOURCE_SCOPE_LIST_MAX).map((row) => ({
      id: row.id,
      name: row.name,
      canLead: row.can_lead === 1,
      acceptsWrites: row.accepts_writes === 1,
    }));
  return {
    ok: true,
    organization: query.teamId === undefined ? { canLead: organization.can_lead === 1, acceptsWrites: true } : null,
    teams: options(teams),
    projects: options(projects),
    truncated: teams.length > RESOURCE_SCOPE_LIST_MAX || projects.length > RESOURCE_SCOPE_LIST_MAX,
  };
}

export interface ScopePeoplePage {
  after: (CursorPosition & { sortValue: string }) | null;
  fetchLimit: number;
}

/**
 * The active readers of one scope after `after`, by name then id, never with
 * an email: up to `fetchLimit`, or with `q` every match, which the page request
 * cuts; `null` when `actorId` cannot read the scope or it is absent.
 */
export async function listScopePeople(
  d1: D1Database,
  actorId: string,
  { scopeType, teamId, projectId, q }: ResourceScopePeopleQuery,
  { after, fetchLimit }: ScopePeoplePage,
): Promise<ResourceScopeMember[] | null> {
  const scopeId = { team: teamId, project: projectId, organization: undefined }[scopeType];
  const id = scopeId === undefined ? null : bound(scopeId);
  const keyset = after === null ? sql`` : sql`AND ("person"."name", "person"."id") > (${after.sortValue}, ${after.id})`;
  // A person has no stored comparison key and SQLite folds ASCII only, so `q` is matched below.
  // lazy: reads every reader of the scope for a search; add a `name_normalized` column when a workspace has thousands of members.
  const limit = q === undefined ? sql`LIMIT ${fetchLimit}` : sql``;
  const [probe, people] = await readScopedRows<[unknown[], ResourceScopeMember[]]>(d1, [
    sql`SELECT 1 AS "readable" WHERE ${hasRight(scopeReadableSql, bound(actorId), scopeType, id)}`,
    sql`SELECT "person"."id", "person"."name", "membership"."role"
      FROM "member" AS "membership" INNER JOIN "user" AS "person" ON "person"."id" = "membership"."user_id"
      WHERE ${hasRight(scopeReadableSql, column(`"membership"."user_id"`), scopeType, id)} ${keyset}
      ORDER BY "person"."name", "person"."id" ${limit}`,
  ]);
  if (probe.length === 0) {
    return null;
  }
  if (q === undefined) {
    return people;
  }
  const key = normalizeName(q);
  return people.filter(({ name }) => normalizeName(name).includes(key));
}
