import { JOB_BATCH_LIMIT } from "@dotteam/shared/contracts/jobs";
import { UTC_ISO_FORMAT_SQL_TEXT, UTC_ISO_NOW_SQL_TEXT } from "../../db/utc-timestamp";
import type { JobContext, JobOutcome } from "./job-run";

// TASK-080 `orphan_upload_cleanup` (DEC-027, docs/spec/06 §File lifecycle): an
// `uploading` or `failed` `upload_reservation` older than 24 hours never
// became an attachment, so its staging R2 object and the reservation go.
// Per run at most `JOB_BATCH_LIMIT` reservations:
//
// 1. Fence: a stale `uploading` reservation becomes `failed`
//    (`UPLOAD_INTERRUPTED`), so a late attach (which needs `uploading`) can
//    no longer turn it into a revision.
// 2. Delete each staging R2 key, then the reservation row. R2 goes first, so
//    a failed R2 delete keeps the row for the next run, and a repeated R2
//    delete of a gone key is a no-op.
//
// Never a `file_revision` key: every read and the D1 delete require that no
// revision uses the reservation's id or object key. A reservation that
// failed with `OBJECT_KEY_TAKEN` found an object this upload did not write,
// so only its row goes and that object is never touched.

/** Age after which an unattached reservation is orphaned (DEC-027). */
export const ORPHAN_UPLOAD_AGE_MODIFIER = "-24 hours";

const NO_REVISION_SQL = `NOT EXISTS (SELECT 1 FROM "file_revision"
  WHERE "file_revision"."id" = "upload_reservation"."id"
     OR "file_revision"."object_key" = "upload_reservation"."object_key")`;

const STALE_SQL = `"upload_reservation"."created_at" < strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?)`;

interface OrphanReservation {
  id: string;
  objectKey: string;
  failureReason: string | null;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** Deletes one bounded page of orphaned uploads (see the file comment). */
export async function runOrphanUploadCleanup({ d1, bucket }: JobContext): Promise<JobOutcome> {
  const { results: candidates } = await d1
    .prepare(
      `SELECT "id" FROM "upload_reservation"
       WHERE "status" IN ('uploading', 'failed') AND ${STALE_SQL} AND ${NO_REVISION_SQL}
       ORDER BY "created_at", "id" LIMIT ?`,
    )
    .bind(ORPHAN_UPLOAD_AGE_MODIFIER, JOB_BATCH_LIMIT)
    .all<{ id: string }>();
  if (candidates.length === 0) {
    return { processedCount: 0, failedCount: 0 };
  }
  const ids = candidates.map((candidate) => candidate.id);
  const [, fenced] = await d1.batch<OrphanReservation>([
    d1
      .prepare(
        `UPDATE "upload_reservation"
         SET "status" = 'failed', "failure_reason" = 'UPLOAD_INTERRUPTED', "updated_at" = ${UTC_ISO_NOW_SQL_TEXT}
         WHERE "id" IN (${placeholders(ids.length)}) AND "status" = 'uploading'`,
      )
      .bind(...ids),
    d1
      .prepare(
        `SELECT "id", "object_key" AS "objectKey", "failure_reason" AS "failureReason" FROM "upload_reservation"
         WHERE "id" IN (${placeholders(ids.length)}) AND "status" = 'failed' AND ${NO_REVISION_SQL}`,
      )
      .bind(...ids),
  ]);
  const orphans = fenced?.results ?? [];
  const deletions = await Promise.allSettled(
    orphans.map(async (orphan) => {
      if (orphan.failureReason !== "OBJECT_KEY_TAKEN") {
        await bucket.delete(orphan.objectKey);
      }
      return orphan.id;
    }),
  );
  const removableIds = deletions.flatMap((deletion) => (deletion.status === "fulfilled" ? [deletion.value] : []));
  const failedCount = deletions.length - removableIds.length;
  if (failedCount > 0) {
    console.error(`orphan cleanup: ${failedCount} R2 delete(s) failed; reservations kept for the next run`);
  }
  if (removableIds.length === 0) {
    return { processedCount: 0, failedCount };
  }
  const deleted = await d1
    .prepare(
      `DELETE FROM "upload_reservation"
       WHERE "id" IN (${placeholders(removableIds.length)}) AND "status" = 'failed' AND ${NO_REVISION_SQL}`,
    )
    .bind(...removableIds)
    .run();
  return { processedCount: deleted.meta.changes, failedCount };
}
