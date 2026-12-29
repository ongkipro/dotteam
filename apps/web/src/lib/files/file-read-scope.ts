import { noUnacceptedProvenanceSql } from "../../db/guarded-columns";
import { projectVisibleToUserSql, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import { documentReadableSql, scopeReadableSql } from "../permissions/scope-visibility-sql";

// Project-scoped file read (TASK-058, `B02-L2-09`, `security.file-access`).
//
// An attachment is readable by an active member who is its creator, the
// `owner`, or who passes the TASK-050 project predicate for a project holding
// a `task_evidence` row on any revision of it (withdrawn rows included:
// withdrawal keeps the row, `B02-L2-08`; GitHub evidence no person accepted
// yet opens nothing, `B05-L1-07`), or who reads a document it is attached to
// or a run it is proof of, withdrawn proof included (TASK-201, `KP-R1`).
// Everyone else must get the same `404` as an unknown id, so callers put this
// condition into the one D1 statement that also finds the file; it never adds
// a separate lookup.
//
// The project branch is the non-owner arm of the TASK-050 predicate from
// `src/lib/permissions/project-visibility-sql.ts` (`B03-L1-02`), correlated on
// the `scope_member` row this condition resolves inside the same SQLite
// statement (status and role read now), so a suspension, demotion or team
// removal applies to the very next request without a second read.
// `perm-visibility-parity.test.ts` and `files-read-scope-parity.test.ts` pin
// it to `projectVisibility()`.
//
// The document and run branches render the `KP-R1` predicates of
// `scope-visibility-sql.ts` for the same `scope_member` row. An attachment of
// an unpublished organization document opens to its draft readers only. A
// module that is off closes its routes, never a file, so no branch reads
// `workspace_module`.

/** The actor's `member` row resolved by `fileReadableByActorSql`. */
const SCOPE_MEMBER_USER_ID_SQL = `"scope_member"."user_id"`;
const SCOPE_MEMBER: RenderedVisibilitySql = { sql: SCOPE_MEMBER_USER_ID_SQL, params: [] };

/**
 * SQL condition: the active member bound to its single `?` may read the
 * attachment row aliased `fileAlias` (a `file_object` alias in the enclosing
 * statement). Tombstones are not considered: a download adds
 * `deleted_at IS NULL`, while the replace/tombstone gate needs the scope of a
 * tombstoned attachment to replay a stored receipt.
 *
 * Binds exactly one parameter: the actor's user id.
 *
 * D1 refuses an expression deeper than 100, and SQLite adds the depth of a
 * nested `WHERE` to that of every statement around it, but not across a `FROM`
 * subquery. So the rule and its two `KP-R1` branches each stand in
 * `EXISTS (SELECT 1 FROM (...))`; without it a removal needs a depth of 117.
 */
export function fileReadableByActorSql(fileAlias: string): string {
  return `EXISTS (SELECT 1 FROM (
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
            AND ${noUnacceptedProvenanceSql("evidence")}
            AND ${projectVisibleToUserSql("evidence_project", SCOPE_MEMBER_USER_ID_SQL, "scope")}
        )
        OR EXISTS (SELECT 1 FROM (
          SELECT 1 FROM file_revision attached_revision
          JOIN document_attachment attachment ON attachment.file_revision_id = attached_revision.id
          JOIN document attached_document ON attached_document.id = attachment.document_id
          WHERE attached_revision.file_object_id = ${fileAlias}.id
            AND ${documentReadableSql("attached_document", SCOPE_MEMBER, "file_scope").sql}
        ))
        OR EXISTS (SELECT 1 FROM (
          SELECT 1 FROM file_revision proof_revision
          JOIN workflow_step_evidence proof ON proof.file_revision_id = proof_revision.id
          JOIN workflow_run_step proof_step ON proof_step.id = proof.run_step_id
          JOIN workflow_run proof_run ON proof_run.id = proof_step.run_id
          WHERE proof_revision.file_object_id = ${fileAlias}.id
            AND ${scopeReadableSql("proof_run", SCOPE_MEMBER, "file_scope").sql}
        ))
      )
  ))`;
}
