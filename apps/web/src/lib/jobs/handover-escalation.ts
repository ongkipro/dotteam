import { JOB_BATCH_LIMIT } from "@dotteam/shared/contracts/jobs";
import {
  HANDOVER_ESCALATION_WORKING_HOURS,
  addHours,
  isHandoverEscalationDue,
  type Instant,
} from "@dotteam/shared";
import { activeMemberSeesProjectSql } from "../permissions/project-visibility-sql";
import type { JobContext, JobOutcome } from "./job-run";

// TASK-080 `handover_escalation` (`B03-L2-09`, DEC-022): an `offered`
// handover still unacknowledged after more than 24 working hours
// (Mon–Fri 09:00–17:00 WIB, `isHandoverEscalationDue`) at the run's `now` is
// escalated once per offer. Every Offer (the first one and each re-offer
// after `changes_requested`) writes a fresh `offered_at` and opens a new
// window; `escalated_at` persists across offers (0006), so the current offer
// is not yet escalated while `escalated_at` is NULL or older than
// `offered_at` (p1 Lane 2 decision on TASK-080). Per handover one D1
// `batch()`:
//
// 1. `UPDATE handover SET escalated_at = <run now>, last_mutation_id` while it
//    is still `offered` with the same offer instant and the current offer is
//    not yet escalated. The run's `now` passed the 24 working-hour mark, so
//    the stamp is always later than this offer's `offered_at`.
// 2. The actorless `escalated` `handover_event` and
// 3. one `handover_escalated` notification per eligible recipient, both
//    selected from the row only step 1 stamped with this run's mutation id.
//
// A second, overlapping run finds the current offer escalated, stamps nothing
// and so inserts nothing. Recipients are re-checked inside step 3: active
// members who are the workspace `owner`, or a `director` / `cto` of the
// receiving team, and who see the project now. No `audit_event` is written:
// the job has no actor and `audit_event.actor_id` is NOT NULL. `version` is
// unchanged, so the notification's `source_version` is the offer's version;
// every Offer is a guarded write that bumps `version`, so the dedup key
// `handover_escalated:<id>:<version>` is one per offer.

interface OfferedHandover {
  id: string;
  offeredAt: string;
}

const ESCALATION_KIND = "handover_escalated";

/** The current offer has not escalated yet (an older offer's stamp does not count). */
// `<=`: an escalated offer is always stamped > 24 working hours after its
// `offered_at`, so equality only means a re-offer in the stamp's own second.
const CURRENT_OFFER_NOT_ESCALATED_SQL = `("escalated_at" IS NULL OR "escalated_at" <= "offered_at")`;

function stampEscalation(
  d1: D1Database,
  handover: OfferedHandover,
  mutationId: string,
  now: Instant,
): D1PreparedStatement {
  return d1
    .prepare(
      `UPDATE "handover" SET "escalated_at" = ?, "last_mutation_id" = ?
       WHERE "id" = ? AND "status" = 'offered' AND ${CURRENT_OFFER_NOT_ESCALATED_SQL} AND "offered_at" = ?`,
    )
    .bind(now, mutationId, handover.id, handover.offeredAt);
}

function escalationEventInsert(d1: D1Database, handoverId: string, mutationId: string): D1PreparedStatement {
  return d1
    .prepare(
      `INSERT INTO "handover_event" ("id", "handover_id", "kind", "actor_user_id", "reason")
       SELECT ?, "id", 'escalated', NULL, NULL FROM "handover" WHERE "id" = ? AND "last_mutation_id" = ?`,
    )
    .bind(crypto.randomUUID(), handoverId, mutationId);
}

function escalationNotificationsInsert(d1: D1Database, handoverId: string, mutationId: string): D1PreparedStatement {
  const sees = activeMemberSeesProjectSql(
    { sql: `"recipient"."user_id"`, params: [] },
    { sql: `"escalated"."project_id"`, params: [] },
    "escalation",
  );
  return d1
    .prepare(
      `INSERT INTO "notification"
         ("id", "recipient_user_id", "kind", "action_required", "project_id", "handover_id",
          "actor_user_id", "source_version", "dedup_key")
       SELECT lower(hex(randomblob(16))), "recipient"."user_id", ?, 1, "escalated"."project_id", "escalated"."id",
         NULL, "escalated"."version", ? || ':' || "escalated"."id" || ':' || "escalated"."version"
       FROM "handover" AS "escalated"
       INNER JOIN "member" AS "recipient" ON "recipient"."status" = 'active'
       WHERE "escalated"."id" = ? AND "escalated"."last_mutation_id" = ?
         AND ("recipient"."role" = 'owner'
           OR ("recipient"."role" IN ('director', 'cto') AND EXISTS (
             SELECT 1 FROM "team_membership" AS "receiving_membership"
             WHERE "receiving_membership"."team_id" = "escalated"."receiving_team_id"
               AND "receiving_membership"."user_id" = "recipient"."user_id")))
         AND ${sees.sql}`,
    )
    .bind(ESCALATION_KIND, ESCALATION_KIND, handoverId, mutationId, ...sees.params);
}

/** Escalates one bounded page of overdue offers (see the file comment). */
export async function runHandoverEscalation({ d1, now }: JobContext): Promise<JobOutcome> {
  // Working hours never exceed wall-clock hours, so only offers older than 24
  // wall-clock hours can be due. Oldest first: being due is monotonic in the
  // offer instant, so due offers are a prefix of this page.
  const { results: offered } = await d1
    .prepare(
      `SELECT "id", "offered_at" AS "offeredAt" FROM "handover"
       WHERE "status" = 'offered' AND ${CURRENT_OFFER_NOT_ESCALATED_SQL} AND "offered_at" <= ?
       ORDER BY "offered_at", "id" LIMIT ?`,
    )
    .bind(addHours(now, -HANDOVER_ESCALATION_WORKING_HOURS), JOB_BATCH_LIMIT)
    .all<OfferedHandover>();
  let processedCount = 0;
  let failedCount = 0;
  for (const handover of offered) {
    if (!isHandoverEscalationDue(handover.offeredAt, now)) {
      break;
    }
    const mutationId = crypto.randomUUID();
    try {
      const [stamped] = await d1.batch([
        stampEscalation(d1, handover, mutationId, now),
        escalationEventInsert(d1, handover.id, mutationId),
        escalationNotificationsInsert(d1, handover.id, mutationId),
      ]);
      if (stamped?.meta.changes === 1) {
        processedCount += 1;
      }
    } catch (error) {
      console.error("handover escalation failed", handover.id, error instanceof Error ? error.message : "unknown error");
      failedCount += 1;
    }
  }
  return { processedCount, failedCount };
}
