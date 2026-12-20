// Project-scoped file read (TASK-058, `B02-L2-09`, `security.file-access`).
//
// An attachment is readable by an active member who is its creator, the
// `owner`, or who passes the TASK-050 project predicate for a project holding
// a `task_evidence` row on any revision of it (withdrawn rows included:
// withdrawal keeps the row, `B02-L2-08`). Everyone else must get the same
// `404` as an unknown id, so callers put this condition into the one D1
// statement that also finds the file; it never adds a separate lookup.
//
// The project branch duplicates the non-owner arm of `projectVisibility()`
// (`src/lib/permissions/project-visibility.ts`: the project's accountable
// owner, or a member of a participating team, read from `team_membership`
// at query time). That export is a Drizzle fragment over an `ActorScope`
// resolved in JavaScript beforehand; this one resolves the actor's status and
// role inside the same SQLite statement, so a suspension, demotion or team
// removal applies to the very next request without a second read.
// `files-read-scope-parity.test.ts` pins the two predicates to the same result.

/**
 * SQL condition: the active member bound to its single `?` may read the
 * attachment row aliased `fileAlias` (a `file_object` alias in the enclosing
 * statement). Tombstones are not considered: a download adds
 * `deleted_at IS NULL`, while the replace/tombstone gate needs the scope of a
 * tombstoned attachment to replay a stored receipt.
 *
 * Binds exactly one parameter: the actor's user id.
 */
export function fileReadableByActorSql(fileAlias: string): string {
  return `EXISTS (
    SELECT 1 FROM member scope_member
    WHERE scope_member.user_id = ? AND scope_member.status = 'active'
      AND (
        scope_member.role = 'owner'
        OR ${fileAlias}.created_by_user_id = scope_member.user_id
        OR EXISTS (
          SELECT 1 FROM file_revision evidence_revision
          JOIN task_evidence evidence ON evidence.file_revision_id = evidence_revision.id
          JOIN task evidence_task ON evidence_task.id = evidence.task_id
          JOIN project evidence_project ON evidence_project.id = evidence_task.project_id
          WHERE evidence_revision.file_object_id = ${fileAlias}.id
            AND ${projectVisibleToScopeMemberSql("evidence_project")}
        )
      )
  )`;
}

/**
 * Non-owner arm of the TASK-050 predicate over the project row aliased
 * `projectAlias`, for the `scope_member` row of `fileReadableByActorSql`.
 * Binds nothing.
 */
export function projectVisibleToScopeMemberSql(projectAlias: string): string {
  return `(
    ${projectAlias}.owner_user_id = scope_member.user_id
    OR EXISTS (
      SELECT 1 FROM project_team scope_project_team
      JOIN team_membership scope_team_membership
        ON scope_team_membership.team_id = scope_project_team.team_id
      WHERE scope_project_team.project_id = ${projectAlias}.id
        AND scope_team_membership.user_id = scope_member.user_id
    )
  )`;
}
