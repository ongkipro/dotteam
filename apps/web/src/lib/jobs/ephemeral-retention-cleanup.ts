import { JOB_BATCH_LIMIT } from "@dotteam/shared/contracts/jobs";
import { purgeExpiredMutationReceipts } from "../../db/guarded-mutation-batch";
import { UTC_ISO_FORMAT_SQL_TEXT } from "../../db/utc-timestamp";
import { purgeExpiredAuthRows } from "../auth/session-purge";
import type { JobContext, JobOutcome } from "./job-run";

// TASK-080 `ephemeral_retention_cleanup` (DEC-027): drops only ephemeral rows
// past their retention window. Sessions expired over 30 days and ended
// rate-limit windows (`purgeExpiredAuthRows`), mutation receipts older than 30
// days (`purgeExpiredMutationReceipts`), and at most `JOB_BATCH_LIMIT`
// `pending` invitations whose expiry passed over 30 days ago. `audit_event`,
// accepted and revoked invitations, and every business row are never
// touched.

/** A `pending` invitation is deleted this long after it expired (DEC-027). */
export const EXPIRED_INVITATION_RETENTION_MODIFIER = "-30 days";

/** Deletes one bounded pass of expired ephemeral rows (see the file comment). */
export async function runEphemeralRetentionCleanup({ d1 }: JobContext): Promise<JobOutcome> {
  const auth = await purgeExpiredAuthRows(d1);
  const receipts = await purgeExpiredMutationReceipts(d1);
  const invitations = await d1
    .prepare(
      `DELETE FROM "invitation" WHERE "id" IN (
         SELECT "id" FROM "invitation"
         WHERE "status" = 'pending' AND "expires_at" < strftime(${UTC_ISO_FORMAT_SQL_TEXT}, 'now', ?)
         ORDER BY "expires_at", "id" LIMIT ?)
       AND "status" = 'pending'`,
    )
    .bind(EXPIRED_INVITATION_RETENTION_MODIFIER, JOB_BATCH_LIMIT)
    .run();
  return {
    processedCount: auth.sessionsDeleted + auth.rateLimitWindowsDeleted + receipts + invitations.meta.changes,
    failedCount: 0,
  };
}
