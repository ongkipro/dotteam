import {
  DELIVERABLE_CANDIDATES_MAX,
  type DeliverableCandidatesResponse,
} from "@dotteam/shared/contracts/client-journey";
import { sql } from "drizzle-orm";
import type { FileContentType } from "../../db/files-schema";
import { noUnacceptedProvenanceSql } from "../../db/guarded-columns";
import { readScopedRows } from "../coordination/scoped-statements";

// `GET /api/v1/projects/:projectId/client/deliverable-candidates` (TASK-100,
// `B04-L2-07`): the file revisions a draft of this project may pin, newest
// evidence first. The filter is the `publishableFileRevisionSql` rule the
// publish enforces, joined here because each row also names its task.

interface CandidateRow {
  fileRevisionId: string;
  fileId: string;
  fileName: string;
  contentType: FileContentType;
  revisionNumber: number;
  taskId: string;
  taskTitle: string;
  addedAt: string;
}

/** Candidates of a project the caller already passed `loadLeaderAccess()` for. */
export async function listDeliverableCandidates(
  d1: D1Database,
  projectId: string,
): Promise<DeliverableCandidatesResponse["items"]> {
  // One row per revision; SQLite takes the other columns from its latest evidence row.
  const [rows] = await readScopedRows<[CandidateRow[]]>(d1, [
    sql`SELECT "revision"."id" AS "fileRevisionId", "revision"."file_object_id" AS "fileId",
        "revision"."original_filename" AS "fileName", "revision"."content_type" AS "contentType",
        "revision"."revision_number" AS "revisionNumber", "owning_task"."id" AS "taskId", "owning_task"."title" AS "taskTitle",
        MAX("evidence"."created_at") AS "addedAt"
      FROM "task" AS "owning_task"
      INNER JOIN "task_evidence" AS "evidence" ON "evidence"."task_id" = "owning_task"."id"
      INNER JOIN "file_revision" AS "revision" ON "revision"."id" = "evidence"."file_revision_id"
      INNER JOIN "file_object" AS "object" ON "object"."id" = "revision"."file_object_id"
      WHERE "owning_task"."project_id" = ${projectId} AND "evidence"."kind" = 'file_revision'
        AND "evidence"."withdrawn_at" IS NULL AND ${sql.raw(noUnacceptedProvenanceSql("evidence"))}
        AND "object"."deleted_at" IS NULL
      GROUP BY "revision"."id" ORDER BY "addedAt" DESC, "revision"."id" LIMIT ${DELIVERABLE_CANDIDATES_MAX}`,
  ]);
  return rows.map((row) => ({
    fileRevisionId: row.fileRevisionId,
    fileId: row.fileId,
    fileName: row.fileName,
    kind: row.contentType === "application/pdf" ? "pdf" : "image",
    revisionNumber: row.revisionNumber,
    task: { id: row.taskId, name: row.taskTitle },
    addedAt: row.addedAt,
  }));
}
