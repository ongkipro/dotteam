import type { ResourceScopeType } from "@dotteam/shared/contracts/resource-scope";
import { sqlWords } from "./conversation-access-sql";
import {
  assertScopeSql,
  projectVisibleToUserSql,
  quoteName,
  type RenderedVisibilitySql,
} from "./project-visibility-sql";

// The single SQL text of `KP-R1` (TASK-197, DEC-040, DEC-041) for everything
// that has a scope: who reads and who leads a project, a team or the
// organization, and from it who reads a document, its draft and a workflow
// template, and where a template starts. Requests, which have no scope, are in
// `intake-visibility-sql.ts`. Reads, guard conditions, the file rule and the
// outbox recheck render these texts; none writes a role or team condition of
// its own.
//
// Every predicate judges one row of the enclosing statement, named by its
// alias, and one person, `user`: `?` with its id, or a qualified column of an
// outer row. Status, role and team membership are read inside that statement.
// The user is bound once at most and `params` is exactly `user.params`. A
// Drizzle query takes the same text through `visibilitySqlToDrizzle()`, with
// the plain table name as alias. `aliasPrefix` names every table a predicate
// reads itself.

/** Roles that lead the teams and projects they take part in, and the organization; the `owner` leads every scope. */
const SCOPE_LEADER_ROLES = ["director", "cto"] as const;

type ScopeRight = "read" | "lead";

/**
 * `(EXISTS ...)`: `user` is an active member and `rule` holds, which reads the
 * member row under the alias it is given. An alias of the caller inside the
 * prefix would be captured by a table of the predicate and compare a row with
 * itself, so it throws; SQLite compares aliases without case.
 */
export function activePersonSql(
  user: RenderedVisibilitySql,
  rowAliases: readonly string[],
  aliasPrefix: string,
  rule: (personAlias: string) => string,
): RenderedVisibilitySql {
  assertScopeSql(user, user);
  if ([user.sql, ...rowAliases.map(quoteName)].some((name) => name.toLowerCase().startsWith(`"${aliasPrefix}_`.toLowerCase()))) {
    throw new TypeError(`An outer alias starts with the prefix ${JSON.stringify(aliasPrefix)} of the predicate`);
  }
  const personAlias = `${aliasPrefix}_person`;
  const person = quoteName(personAlias);
  return {
    sql: `(EXISTS (SELECT 1 FROM "member" AS ${person}
      WHERE ${person}."user_id" = ${user.sql} AND ${person}."status" = 'active' AND ${rule(personAlias)}))`,
    params: [...user.params],
  };
}

/** The member row leads the organization: `owner`, Director or CTO. */
export function leaderRoleSql(personAlias: string): string {
  return `${quoteName(personAlias)}."role" IN (${sqlWords(["owner", ...SCOPE_LEADER_ROLES])})`;
}

/**
 * The member row has `right` on the existing project whose id is the column
 * `projectId`. Its accountable owner reads it, but leads it only through a
 * participating team.
 */
export function projectRightSql(right: ScopeRight, projectId: string, personAlias: string, aliasPrefix: string): string {
  const person = quoteName(personAlias);
  const project = quoteName(`${aliasPrefix}_project`);
  const link = quoteName(`${aliasPrefix}_lead_team`);
  const membership = quoteName(`${aliasPrefix}_lead_membership`);
  const others =
    right === "read"
      ? projectVisibleToUserSql(`${aliasPrefix}_project`, `${person}."user_id"`, aliasPrefix)
      : `(${person}."role" IN (${sqlWords(SCOPE_LEADER_ROLES)}) AND EXISTS (SELECT 1 FROM "project_team" AS ${link}
          INNER JOIN "team_membership" AS ${membership} ON ${membership}."team_id" = ${link}."team_id"
          WHERE ${link}."project_id" = ${project}."id" AND ${membership}."user_id" = ${person}."user_id"))`;
  return `EXISTS (SELECT 1 FROM "project" AS ${project}
        WHERE ${project}."id" = ${projectId} AND (${person}."role" = 'owner' OR ${others}))`;
}

/** The member row has `right` on the scope columns of `scopeAlias`; an absent project or team never holds. */
function scopeRightSql(right: ScopeRight, scopeAlias: string, personAlias: string, aliasPrefix: string): string {
  const scope = quoteName(scopeAlias);
  const person = quoteName(personAlias);
  const team = quoteName(`${aliasPrefix}_team`);
  const membership = quoteName(`${aliasPrefix}_member_of`);
  const role = right === "read" ? "" : `${person}."role" IN (${sqlWords(SCOPE_LEADER_ROLES)}) AND `;
  return `((${scope}."scope_type" = 'organization'${right === "read" ? "" : ` AND ${leaderRoleSql(personAlias)}`})
      OR (${scope}."scope_type" = 'team' AND EXISTS (SELECT 1 FROM "team" AS ${team}
        WHERE ${team}."id" = ${scope}."team_id" AND (${person}."role" = 'owner'
          OR (${role}EXISTS (SELECT 1 FROM "team_membership" AS ${membership}
            WHERE ${membership}."team_id" = ${team}."id" AND ${membership}."user_id" = ${person}."user_id")))))
      OR (${scope}."scope_type" = 'project' AND ${projectRightSql(right, `${scope}."project_id"`, personAlias, aliasPrefix)}))`;
}

/**
 * A scope that no stored row has yet, as a `FROM` source with the scope columns
 * under `alias`: the scope a create names, or the project of a record without
 * scope columns. `id` is `?` with its value or a qualified column, and `null`
 * for the organization. Binds `id.params`.
 */
export function namedScopeSql(
  scopeType: ResourceScopeType,
  id: RenderedVisibilitySql | null,
  alias: string,
): RenderedVisibilitySql {
  if ((id === null) !== (scopeType === "organization")) {
    throw new TypeError("A project or team scope has an id, the organization has none");
  }
  if (id !== null) {
    assertScopeSql(id, id);
  }
  const idFor = (type: ResourceScopeType) => (id !== null && scopeType === type ? id.sql : "NULL");
  return {
    sql: `(SELECT ${sqlWords([scopeType])} AS "scope_type", ${idFor("project")} AS "project_id", ${idFor("team")} AS "team_id") AS ${quoteName(alias)}`,
    params: id?.params ?? [],
  };
}

/** `user` reads the scope of the row: sees the project now, is in the team or the `owner`, or is any active member for the organization. */
export function scopeReadableSql(
  scopeAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  return activePersonSql(user, [scopeAlias], aliasPrefix, (person) =>
    scopeRightSql("read", scopeAlias, person, aliasPrefix),
  );
}

/** `user` leads the scope of the row: the `owner`, or a Director or CTO in the team, in a participating team, or for the organization. */
export function scopeLedSql(
  scopeAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  return activePersonSql(user, [scopeAlias], aliasPrefix, (person) =>
    scopeRightSql("lead", scopeAlias, person, aliasPrefix),
  );
}

function documentRightSql(
  documentAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
  organizationReaders: string,
): RenderedVisibilitySql {
  const row = quoteName(documentAlias);
  return activePersonSql(
    user,
    [documentAlias],
    aliasPrefix,
    (person) => `${scopeRightSql("read", documentAlias, person, aliasPrefix)}
      AND (${row}."scope_type" <> 'organization' OR ${organizationReaders}${row}."owner_user_id" = ${quoteName(person)}."user_id"
        OR ${scopeRightSql("lead", documentAlias, person, aliasPrefix)})`,
  );
}

/** `user` reads the document: its scope, and for the organization only once it is published, unless they read the draft. */
export function documentReadableSql(
  documentAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  return documentRightSql(documentAlias, user, aliasPrefix, `${quoteName(documentAlias)}."published_version" IS NOT NULL OR `);
}

/** `user` reads the working text of the document: every reader of its project or team, for the organization its leaders and the document owner. */
export function documentDraftReadableSql(
  documentAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  return documentRightSql(documentAlias, user, aliasPrefix, "");
}

/** `user` reads the template: a reader of its scope once a version is published, a leader of its scope always. */
export function workflowReadableSql(
  workflowAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  return activePersonSql(
    user,
    [workflowAlias],
    aliasPrefix,
    (person) => `((${quoteName(workflowAlias)}."latest_version" > 0 AND ${scopeRightSql("read", workflowAlias, person, aliasPrefix)})
        OR ${scopeRightSql("lead", workflowAlias, person, aliasPrefix)})`,
  );
}

/**
 * `user` may start the template in the scope of `scopeAlias`, a row or a
 * {@link namedScopeSql} source: they read both, the template is published and
 * not archived, and a team template stays in its team and the projects of that
 * team. That a run of the organization needs a leader is a right of its own,
 * {@link scopeLedSql}.
 */
export function workflowUsableInScopeSql(
  workflowAlias: string,
  scopeAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  const template = quoteName(workflowAlias);
  const scope = quoteName(scopeAlias);
  const link = quoteName(`${aliasPrefix}_template_team`);
  return activePersonSql(
    user,
    [workflowAlias, scopeAlias],
    aliasPrefix,
    (person) => `${template}."latest_version" > 0 AND ${template}."archived_at" IS NULL
      AND ${scopeRightSql("read", workflowAlias, person, aliasPrefix)}
      AND ${scopeRightSql("read", scopeAlias, person, aliasPrefix)}
      AND (${template}."scope_type" = 'organization'
        OR (${scope}."scope_type" = 'team' AND ${scope}."team_id" = ${template}."team_id")
        OR (${scope}."scope_type" = 'project' AND EXISTS (SELECT 1 FROM "project_team" AS ${link}
          WHERE ${link}."project_id" = ${scope}."project_id" AND ${link}."team_id" = ${template}."team_id")))`,
  );
}
