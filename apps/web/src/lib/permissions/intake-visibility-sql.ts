import { quoteName, type RenderedVisibilitySql } from "./project-visibility-sql";
import { activePersonSql, leaderRoleSql, projectRightSql } from "./scope-visibility-sql";

// The single SQL text of `KP-R1` for requests (TASK-197, DEC-040, DEC-041),
// built like `scope-visibility-sql.ts`: one row of the enclosing statement by
// its alias, one person bound once or named by a column, everything read now.

/**
 * `user` reads the request: whoever captured it, the readers of its project,
 * and without a project every leader. For somebody who only captured it the
 * project and what hangs on it stay hidden (`projectHidden`); that is decided
 * with `activeMemberSeesProjectSql` on its project.
 */
export function intakeReadableSql(
  intakeAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  const row = quoteName(intakeAlias);
  return activePersonSql(
    user,
    [intakeAlias],
    aliasPrefix,
    (person) => `(${row}."captured_by_user_id" = ${quoteName(person)}."user_id"
        OR (${row}."project_id" IS NULL AND ${leaderRoleSql(person)})
        OR ${projectRightSql("read", `${row}."project_id"`, person, aliasPrefix)})`,
  );
}

/** `user` decides on the request: a leader of its project, or any leader while it has none. */
export function intakeLedSql(
  intakeAlias: string,
  user: RenderedVisibilitySql,
  aliasPrefix: string,
): RenderedVisibilitySql {
  const row = quoteName(intakeAlias);
  return activePersonSql(
    user,
    [intakeAlias],
    aliasPrefix,
    (person) => `((${row}."project_id" IS NULL AND ${leaderRoleSql(person)})
        OR ${projectRightSql("lead", `${row}."project_id"`, person, aliasPrefix)})`,
  );
}
