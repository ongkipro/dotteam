import { JOB_BATCH_LIMIT, OUTBOX_MAX_ATTEMPTS } from "@dotteam/shared/contracts/jobs";
import { isGuardedResourceTable, type GuardedResourceTable } from "../../db/guarded-columns";
import { UTC_ISO_NOW_SQL_TEXT } from "../../db/utc-timestamp";
import { roomAccessSql } from "../permissions/conversation-access-sql";
import { intakeReadableSql } from "../permissions/intake-visibility-sql";
import { activeMemberSeesProjectSql, type RenderedVisibilitySql } from "../permissions/project-visibility-sql";
import {
  documentDraftReadableSql,
  leaderRoleSql,
  namedScopeSql,
  scopeLedSql,
  scopeReadableSql,
} from "../permissions/scope-visibility-sql";
import type { JobContext, JobOutcome } from "./job-run";

// TASK-080 `outbox_dispatch` (`B03-L1-04`, AC-02, AC-INT-02, AC-INT-12,
// docs/spec/06 §Permissions: queued jobs revalidate the initiating actor when
// executed). Each run takes at most `JOB_BATCH_LIMIT` `pending` events with
// fewer than `OUTBOX_MAX_ATTEMPTS` attempts and dispatches each in its own D1
// `batch()` (one SQLite transaction):
//
// 1. The `outbox_dispatch_receipt` INSERT re-checks the initiating actor's
//    current authority inside the statement and records `dispatched` or
//    `skipped_unauthorized`. `payload_json` is never read: the actor comes
//    from the event's `audit_event` (same `mutation_id`, resource and
//    version) and the project from a live join on `resource_type` /
//    `resource_id`.
// 2. The `outbox_event` UPDATE marks the event `dispatched` only when that
//    receipt exists, so either both rows change or neither does.
//
// The receipt is unique per (event, consumer) and both statements require a
// `pending` event without a receipt, so a repeated or overlapping run adds
// nothing. A batch that throws counts one attempt; the fifth marks the event
// `failed`.

/** Batch 03's only consumer. */
export const IN_APP_CONSUMER = "in_app";

// lazy: Batch 05–08 consumers (email, push, webhooks) each add their effect
// statements to this batch gated on their own `dispatched` receipt, so they
// reuse this same recheck. The in-app consumer has no further effect: its
// notifications were written with the source mutation, so the receipt is the
// whole dispatch and `skipped_unauthorized` changes nothing else.

/** How the initiating actor's authority over one guarded resource is re-checked. */
type OutboxAuthority =
  /** Active member who sees the project `projectIdColumn` (`project-visibility-sql.ts`). */
  | { kind: "project"; joins: string; projectIdColumn: string }
  /** Administrator or member (`HM-R1`) of the room `roomIdColumn` (`conversation-access-sql.ts`). */
  | { kind: "room"; access: "administrator" | "member"; joins: string; roomIdColumn: string }
  /** The right the write needed on a record of Batch 06 (TASK-136), by a `KP-R1` predicate over the row `alias`. */
  | {
      kind: "record";
      joins: string;
      alias: string;
      holds: (alias: string, user: RenderedVisibilitySql, aliasPrefix: string) => RenderedVisibilitySql;
    }
  /** Active `owner`, Director or CTO (the client directory). */
  | { kind: "leader" }
  /** Active workspace `owner` (team and member administration). */
  | { kind: "owner" }
  /** Any active member (the actor's own daily check-in). */
  | { kind: "active_member" };

const EVENT = `"dispatch_event"`;
const RESOURCE = `"dispatch_resource"`;

function projectColumnOf(table: string): OutboxAuthority {
  return {
    kind: "project",
    joins: `LEFT JOIN "${table}" AS ${RESOURCE} ON ${RESOURCE}."id" = ${EVENT}."resource_id"`,
    projectIdColumn: `${RESOURCE}."project_id"`,
  };
}

function projectOfTaskChild(table: string): OutboxAuthority {
  return {
    kind: "project",
    joins: `LEFT JOIN "${table}" AS "dispatch_child" ON "dispatch_child"."id" = ${EVENT}."resource_id"
      LEFT JOIN "task" AS ${RESOURCE} ON ${RESOURCE}."id" = "dispatch_child"."task_id"`,
    projectIdColumn: `${RESOURCE}."project_id"`,
  };
}

const joinResource = (table: string) => `LEFT JOIN "${table}" AS ${RESOURCE} ON ${RESOURCE}."id" = ${EVENT}."resource_id"`;

type RecordRight = Extract<OutboxAuthority, { kind: "record" }>["holds"];
const recordOf = (table: string, holds: RecordRight): OutboxAuthority => ({
  kind: "record",
  joins: joinResource(table),
  alias: "dispatch_resource",
  holds,
});

/** A reader of the scope of the run that a row belongs to; `joins` reach that run. */
const runOf = (joins: string): OutboxAuthority => ({ kind: "record", joins, alias: "dispatch_run", holds: scopeReadableSql });
const RUN_OF_STEP = `LEFT JOIN "workflow_run" AS "dispatch_run" ON "dispatch_run"."id" = "dispatch_step"."run_id"`;

/**
 * Every guarded root table writes outbox events (`guarded-mutation-batch.ts`),
 * so the `Record` makes a new root fail `typecheck` until it is classified.
 */
const OUTBOX_AUTHORITY: Readonly<Record<GuardedResourceTable, OutboxAuthority>> = {
  project: { kind: "project", joins: "", projectIdColumn: `${EVENT}."resource_id"` },
  task: projectColumnOf("task"),
  task_checklist_item: projectOfTaskChild("task_checklist_item"),
  task_evidence: projectOfTaskChild("task_evidence"),
  blocker: projectColumnOf("blocker"),
  comment: projectColumnOf("comment"),
  project_update: projectColumnOf("project_update"),
  milestone: projectColumnOf("milestone"),
  project_period_kpi: projectColumnOf("project_period_kpi"),
  handover: projectColumnOf("handover"),
  comment_assignment: projectColumnOf("comment_assignment"),
  // TASK-097 (`B04-L1-14`): publish, withdraw, link and archive events re-check
  // the actor against the journey's or link's project like any project root;
  // the in-app consumer has no effect for them (no client notifications).
  client_journey: projectColumnOf("client_journey"),
  share_link: projectColumnOf("share_link"),
  // TASK-123: a mapping belongs to its project; tokens are the owner's.
  github_repo_mapping: projectColumnOf("github_repo_mapping"),
  team: { kind: "owner" },
  member: { kind: "owner" },
  personal_access_token: { kind: "owner" },
  daily_checkin: { kind: "active_member" },
  // TASK-188: whoever opened, renamed or archived a room still administers it,
  // and the sender of a message still belongs to its room.
  conversation: { kind: "room", access: "administrator", joins: "", roomIdColumn: `${EVENT}."resource_id"` },
  message: {
    kind: "room",
    access: "member",
    joins: `LEFT JOIN "message" AS ${RESOURCE} ON ${RESOURCE}."id" = ${EVENT}."resource_id"`,
    roomIdColumn: `${RESOURCE}."conversation_id"`,
  },
  // TASK-136 (Register B): who saved a draft must still read drafts, a template
  // or scope change needs a leader, and run work a reader of the run.
  workspace_module: { kind: "owner" },
  document: recordOf("document", documentDraftReadableSql),
  workflow: recordOf("workflow", scopeLedSql),
  workflow_run: runOf(`LEFT JOIN "workflow_run" AS "dispatch_run" ON "dispatch_run"."id" = ${EVENT}."resource_id"`),
  workflow_run_step: runOf(`LEFT JOIN "workflow_run_step" AS "dispatch_step" ON "dispatch_step"."id" = ${EVENT}."resource_id"
      ${RUN_OF_STEP}`),
  workflow_step_evidence: runOf(`${joinResource("workflow_step_evidence")}
      LEFT JOIN "workflow_run_step" AS "dispatch_step" ON "dispatch_step"."id" = ${RESOURCE}."run_step_id"
      ${RUN_OF_STEP}`),
  client: { kind: "leader" },
  client_contact: { kind: "leader" },
  intake_item: recordOf("intake_item", intakeReadableSql),
  scope_change: recordOf("scope_change", (alias, user, prefix) => {
    const scope = namedScopeSql("project", { sql: `"${alias}"."project_id"`, params: [] }, "change_scope");
    const led = scopeLedSql("change_scope", user, prefix);
    return { sql: `EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${led.sql})`, params: led.params };
  }),
  saved_view: recordOf("saved_view", (alias) => ({
    sql: activeMemberSql(` AND "dispatch_actor"."user_id" = "${alias}"."user_id"`),
    params: [],
  })),
};

/**
 * The project of an event row aliased `"dispatch_event"` (columns
 * `resource_type`, `resource_id`), as one scalar SQL expression without a
 * parameter; `null` for a type whose authority is not a project. The activity
 * log (TASK-124) scopes `audit_event` rows with it, so both read one map.
 */
export function eventProjectSql(resourceType: string): string | null {
  const authority = isGuardedResourceTable(resourceType) ? OUTBOX_AUTHORITY[resourceType] : null;
  return authority?.kind === "project"
    ? `(SELECT ${authority.projectIdColumn} FROM (SELECT 1) AS "dispatch_one" ${authority.joins})`
    : null;
}

const ACTOR = `"dispatch_audit"."actor_id"`;

function activeMemberSql(roleCondition: string): string {
  return `EXISTS (SELECT 1 FROM "member" AS "dispatch_actor" WHERE "dispatch_actor"."user_id" = ${ACTOR} AND "dispatch_actor"."status" = 'active'${roleCondition})`;
}

/** SQL that holds only while the event's actor may still cause it. */
function authorizedSql(authority: OutboxAuthority): { joins: string; predicate: string } {
  switch (authority.kind) {
    case "project":
      return {
        joins: authority.joins,
        // The visibility module binds nothing for two column references.
        predicate: activeMemberSeesProjectSql(
          { sql: ACTOR, params: [] },
          { sql: authority.projectIdColumn, params: [] },
          "dispatch",
        ).sql,
      };
    case "room":
      return {
        joins: authority.joins,
        predicate: roomAccessSql(
          authority.access,
          { sql: ACTOR, params: [] },
          { sql: authority.roomIdColumn, params: [] },
          "dispatch",
        ).sql,
      };
    case "record":
      return {
        joins: authority.joins,
        predicate: authority.holds(authority.alias, { sql: ACTOR, params: [] }, "recheck").sql,
      };
    case "leader":
      return { joins: "", predicate: activeMemberSql(` AND ${leaderRoleSql("dispatch_actor")}`) };
    case "owner":
      return { joins: "", predicate: activeMemberSql(` AND "dispatch_actor"."role" = 'owner'`) };
    case "active_member":
      return { joins: "", predicate: activeMemberSql("") };
  }
}

function receiptInsert(d1: D1Database, eventId: string, resourceType: GuardedResourceTable): D1PreparedStatement {
  const { joins, predicate } = authorizedSql(OUTBOX_AUTHORITY[resourceType]);
  return d1
    .prepare(
      `INSERT INTO "outbox_dispatch_receipt" ("id", "outbox_event_id", "consumer_name", "outcome")
       SELECT ?, ${EVENT}."id", ?,
         CASE WHEN ${ACTOR} IS NOT NULL AND ${predicate} THEN 'dispatched' ELSE 'skipped_unauthorized' END
       FROM "outbox_event" AS ${EVENT}
       LEFT JOIN "audit_event" AS "dispatch_audit" ON "dispatch_audit"."id" = (
         SELECT "source_audit"."id" FROM "audit_event" AS "source_audit"
         WHERE "source_audit"."mutation_id" = ${EVENT}."mutation_id"
           AND "source_audit"."resource_type" = ${EVENT}."resource_type"
           AND "source_audit"."resource_id" = ${EVENT}."resource_id"
           AND "source_audit"."resource_version" = ${EVENT}."resource_version"
         ORDER BY "source_audit"."id" LIMIT 1)
       ${joins}
       WHERE ${EVENT}."id" = ? AND ${EVENT}."resource_type" = ?
         AND ${EVENT}."status" = 'pending' AND ${EVENT}."attempt_count" < ?
         AND NOT EXISTS (SELECT 1 FROM "outbox_dispatch_receipt" AS "dispatch_receipt"
           WHERE "dispatch_receipt"."outbox_event_id" = ${EVENT}."id" AND "dispatch_receipt"."consumer_name" = ?)`,
    )
    .bind(crypto.randomUUID(), IN_APP_CONSUMER, eventId, resourceType, OUTBOX_MAX_ATTEMPTS, IN_APP_CONSUMER);
}

function markDispatched(d1: D1Database, eventId: string): D1PreparedStatement {
  return d1
    .prepare(
      `UPDATE "outbox_event"
       SET "status" = 'dispatched', "dispatched_at" = ${UTC_ISO_NOW_SQL_TEXT}, "attempt_count" = "attempt_count" + 1
       WHERE "id" = ? AND "status" = 'pending'
         AND EXISTS (SELECT 1 FROM "outbox_dispatch_receipt"
           WHERE "outbox_event_id" = ? AND "consumer_name" = ?)`,
    )
    .bind(eventId, eventId, IN_APP_CONSUMER);
}

/** One failed attempt; the last allowed attempt marks the event `failed`. */
async function recordFailedAttempt(d1: D1Database, eventId: string): Promise<void> {
  await d1
    .prepare(
      `UPDATE "outbox_event"
       SET "attempt_count" = "attempt_count" + 1,
           "status" = CASE WHEN "attempt_count" + 1 >= ? THEN 'failed' ELSE 'pending' END
       WHERE "id" = ? AND "status" = 'pending'`,
    )
    .bind(OUTBOX_MAX_ATTEMPTS, eventId)
    .run();
}

interface PendingOutboxEvent {
  id: string;
  resourceType: string;
}

/** Dispatches one bounded page of pending outbox events (see the file comment). */
export async function runOutboxDispatch({ d1 }: JobContext): Promise<JobOutcome> {
  const { results: events } = await d1
    .prepare(
      `SELECT "id", "resource_type" AS "resourceType" FROM "outbox_event"
       WHERE "status" = 'pending' AND "attempt_count" < ?
       ORDER BY "created_at", "id" LIMIT ?`,
    )
    .bind(OUTBOX_MAX_ATTEMPTS, JOB_BATCH_LIMIT)
    .all<PendingOutboxEvent>();
  let processedCount = 0;
  let failedCount = 0;
  for (const event of events) {
    if (!isGuardedResourceTable(event.resourceType)) {
      // No guarded write produces this type: nobody can be re-checked for it,
      // so it is never dispatched.
      console.error("outbox event with an unknown resource type", event.id);
      await recordFailedAttempt(d1, event.id);
      failedCount += 1;
      continue;
    }
    try {
      const [, marked] = await d1.batch([receiptInsert(d1, event.id, event.resourceType), markDispatched(d1, event.id)]);
      if (marked?.meta.changes === 1) {
        processedCount += 1;
      }
    } catch (error) {
      console.error("outbox dispatch failed", event.id, error instanceof Error ? error.message : "unknown error");
      await recordFailedAttempt(d1, event.id);
      failedCount += 1;
    }
  }
  return { processedCount, failedCount };
}
