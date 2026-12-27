import { sql, type SQL } from "drizzle-orm";
import type { ActorScope } from "./actor-scope";

// The single SQL text of the TASK-050 project visibility predicate (DEC-020,
// AC-01, AC-14, `B03-L1-02`). A user sees a project when the user is the
// workspace `owner`, the project's accountable owner, or a member of a team
// participating in the project; team membership is read from
// `team_membership` at query time. Every read, guarded write, file scope and
// inbox scope renders the predicate from this module, in one of two forms:
//
// - `projectVisibility(scope)`: a Drizzle fragment over the unaliased
//   `project` table for a scope resolved in JavaScript beforehand
//   (`loadActorScope`), used by every list, detail, count and picker read.
// - `activeMemberSeesProjectSql(...)` and `projectVisibleToUserSql(...)`:
//   SQL text that resolves the member's status and role inside the same
//   statement, used by guarded writes (`guarded-root-conditions.ts`), file
//   reads (`file-read-scope.ts`) and inbox read state (`inbox-read-state.ts`),
//   so a suspension, demotion or team removal applies to that very statement.
//
// `perm-visibility-parity.test.ts` pins every form to the same result.
//
// Sole exception: the inverted member picker `memberSeesProject` in
// `src/lib/tasks/task-read.ts` asks the reverse question (which members see
// one given project, correlated on `member`), so it cannot take a project row
// and keeps its own text; `task-api-*` tests cover it.

const SQL_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
/** A bound parameter or a qualified column reference, e.g. `"scope_member"."user_id"`. */
const USER_ID_SQL_PATTERN = /^(?:\?|"[a-z][a-z0-9_]*"\."[a-z][a-z0-9_]*")$/;

/** SQL text with its bound parameters in placeholder order. */
export interface RenderedVisibilitySql {
  sql: string;
  params: readonly (string | null)[];
}

function placeholderCount(text: string): number {
  return text.split("?").length - 1;
}

/** Double-quotes a table alias; anything but a plain lowercase name throws. */
export function quoteName(name: string): string {
  if (!SQL_NAME_PATTERN.test(name)) {
    throw new TypeError(`${JSON.stringify(name)} is not a plain SQL name`);
  }
  return `"${name}"`;
}

/**
 * Non-owner arm of the predicate: the project row aliased `projectAlias` is
 * owned by, or shared through a team with, the user `userIdSql` (`?` or a
 * qualified column). `aliasPrefix` names the two subquery tables
 * (`<prefix>_project_team`, `<prefix>_team_membership`) so the text can nest
 * inside a statement that reads those tables too; `null` keeps them unaliased.
 * Binds nothing itself: a `?` user is bound twice by the caller.
 */
export function projectVisibleToUserSql(projectAlias: string, userIdSql: string, aliasPrefix: string | null): string {
  if (!USER_ID_SQL_PATTERN.test(userIdSql)) {
    throw new TypeError(`${JSON.stringify(userIdSql)} is not a user id placeholder or column`);
  }
  const projectRow = quoteName(projectAlias);
  const [projectTeam, membership] =
    aliasPrefix === null
      ? ['"project_team"', '"team_membership"']
      : [quoteName(`${aliasPrefix}_project_team`), quoteName(`${aliasPrefix}_team_membership`)];
  const fromProjectTeam = aliasPrefix === null ? projectTeam : `"project_team" AS ${projectTeam}`;
  const joinMembership = aliasPrefix === null ? membership : `"team_membership" AS ${membership}`;
  return `(${projectRow}."owner_user_id" = ${userIdSql} OR EXISTS (SELECT 1 FROM ${fromProjectTeam} INNER JOIN ${joinMembership} ON ${membership}."team_id" = ${projectTeam}."team_id" WHERE ${projectTeam}."project_id" = ${projectRow}."id" AND ${membership}."user_id" = ${userIdSql}))`;
}

/**
 * `user.sql` is `?` or a qualified column, `rowId.sql` a qualified column or
 * text that binds its value, and each binds exactly as many parameters as it
 * has `?`, so raw text can never stand in for a bound value.
 */
export function assertScopeSql(user: RenderedVisibilitySql, rowId: RenderedVisibilitySql): void {
  if (!USER_ID_SQL_PATTERN.test(user.sql)) {
    throw new TypeError(`${JSON.stringify(user.sql)} is not a user id placeholder or column`);
  }
  if (rowId.params.length === 0 && !USER_ID_SQL_PATTERN.test(rowId.sql)) {
    throw new TypeError(`${JSON.stringify(rowId.sql)} is not a row id column`);
  }
  if (placeholderCount(user.sql) !== user.params.length || placeholderCount(rowId.sql) !== rowId.params.length) {
    throw new TypeError("visibility SQL placeholders and parameters differ");
  }
}

/**
 * The whole predicate resolved inside one statement: `user` is an active
 * `member` (status read now) who sees the project whose id is `projectId`.
 * An absent project or member never holds. `aliasPrefix` names every table
 * this text reads (`<prefix>_project`, `<prefix>_member`, and the arm's
 * tables). `user.sql` is `?` or a qualified column, like `userIdSql` above;
 * `projectId.sql` is a qualified column or binds its value (a guard anchor
 * subquery), and each fragment binds exactly as many parameters as it has
 * `?`, so raw text can never stand in for a bound value. Binds
 * `user.params`, then `projectId.params`.
 */
export function activeMemberSeesProjectSql(
  user: RenderedVisibilitySql,
  projectId: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  assertScopeSql(user, projectId);
  const projectRow = quoteName(`${aliasPrefix}_project`);
  const memberRow = quoteName(`${aliasPrefix}_member`);
  return {
    sql: `(EXISTS (SELECT 1 FROM "project" AS ${projectRow}
      INNER JOIN "member" AS ${memberRow} ON ${memberRow}."user_id" = ${user.sql} AND ${memberRow}."status" = 'active'
      WHERE ${projectRow}."id" = ${projectId.sql}
        AND (${memberRow}."role" = 'owner'
          OR ${projectVisibleToUserSql(`${aliasPrefix}_project`, `${memberRow}."user_id"`, aliasPrefix)})))`,
    params: [...user.params, ...projectId.params],
  };
}

/**
 * Turns rendered text into a Drizzle fragment, binding each `?` to the next
 * parameter. Every `?` in this module's text is a placeholder (its fixed text
 * and checked names contain none), so the split is exact.
 */
export function visibilitySqlToDrizzle(rendered: RenderedVisibilitySql): SQL {
  const parts = rendered.sql.split("?");
  if (placeholderCount(rendered.sql) !== rendered.params.length) {
    throw new TypeError("visibility SQL placeholders and parameters differ");
  }
  return sql.join(
    parts.flatMap((part, index) => {
      const chunks = [sql.raw(part)];
      if (index < rendered.params.length) {
        chunks.push(sql`${rendered.params[index]}`);
      }
      return chunks;
    }),
  );
}

/**
 * The project read predicate for a scope loaded on this request (TASK-050).
 * Every project detail, list, count and picker query adds this fragment to
 * its WHERE clause over the unaliased `project` table, so a hidden project
 * and an absent one return the same empty result.
 *
 * - No scope (missing or non-active member): matches nothing.
 * - `owner`: matches every project.
 * - Others: the non-owner arm, binding the actor's user id twice whatever the
 *   number of teams (no per-team parameters).
 */
export function projectVisibility(scope: ActorScope | null): SQL {
  if (scope === null) {
    return sql`0 = 1`;
  }
  if (scope.role === "owner") {
    return sql`1 = 1`;
  }
  return visibilitySqlToDrizzle({
    sql: projectVisibleToUserSql("project", "?", null),
    params: [scope.userId, scope.userId],
  });
}
