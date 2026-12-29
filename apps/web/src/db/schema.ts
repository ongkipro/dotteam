import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// Mutation ledger tables (TASK-005, TASK-006): idempotency receipts, audit and
// outbox. `actor_id` references `user.id` since TASK-033 retired the spike
// tables. Identity tables (Better Auth core plus app-owned membership and rate
// limit, TASK-007) live in ./auth-schema; the invitation lifecycle (TASK-008)
// lives in ./invitation-schema; the private R2 upload lifecycle tables
// (TASK-009) live in ./files-schema; teams and projects (TASK-033) live in
// ./domain-schema; daily execution (TASK-054) lives in ./execution-schema;
// team coordination, the inbox `notification` table and the scheduled-job
// records (TASK-076) live in ./coordination-schema, whose
// `outbox_dispatch_receipt` references `outbox_event` below lazily; the client
// journey, publications and share links (TASK-096) live in
// ./client-journey-schema; access tokens, repository mappings, webhook receipts
// and evidence provenance (TASK-122) live in ./integrations-schema; rooms,
// messages, personal message state and the message rate limit (TASK-111) live
// in ./conversation-schema; the module registry and documents, workflow
// templates and runs, and clients, requests, scope changes and saved views
// (TASK-135) live in ./knowledge-schema, ./workflow-schema and
// ./business-records-schema.
export * from "./auth-schema";
export * from "./invitation-schema";
export * from "./files-schema";
export * from "./domain-schema";
export * from "./execution-schema";
export * from "./coordination-schema";
export * from "./client-journey-schema";
export * from "./integrations-schema";
export * from "./conversation-schema";
export * from "./knowledge-schema";
export * from "./workflow-schema";
export * from "./business-records-schema";

export const mutationReceipt = sqliteTable(
  "mutation_receipt",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    idempotencyKey: text("idempotency_key").notNull(),
    operation: text("operation").notNull(),
    payloadDigest: text("payload_digest").notNull(),
    mutationId: text("mutation_id").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    resourceVersion: integer("resource_version").notNull(),
    resultJson: text("result_json").notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("mutation_receipt_actor_idempotency_key_uq").on(
      table.actorId,
      table.idempotencyKey,
    ),
    uniqueIndex("mutation_receipt_mutation_id_uq").on(table.mutationId),
    index("mutation_receipt_created_at_idx").on(table.createdAt),
    utcIsoTimestampCheck("mutation_receipt_created_at_check", table.createdAt),
  ],
);

export const auditEvent = sqliteTable(
  "audit_event",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    transport: text("transport", {
      enum: ["web", "cli", "mcp", "github"],
    }).notNull(),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    resourceVersion: integer("resource_version").notNull(),
    mutationId: text("mutation_id").notNull(),
    payloadJson: text("payload_json").notNull(),
    occurredAt: text("occurred_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("audit_event_resource_idx").on(table.resourceType, table.resourceId),
    index("audit_event_mutation_id_idx").on(table.mutationId),
    check(
      "audit_event_transport_check",
      sql`${sql.identifier(table.transport.name)} IN ('web', 'cli', 'mcp', 'github')`,
    ),
    utcIsoTimestampCheck("audit_event_occurred_at_check", table.occurredAt),
  ],
);

export const outboxEvent = sqliteTable(
  "outbox_event",
  {
    id: text("id").primaryKey(),
    mutationId: text("mutation_id").notNull(),
    eventType: text("event_type").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    resourceVersion: integer("resource_version").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status", { enum: ["pending", "dispatched", "failed"] })
      .notNull()
      .default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    dispatchedAt: text("dispatched_at"),
  },
  (table) => [
    index("outbox_event_status_created_at_idx").on(
      table.status,
      table.createdAt,
    ),
    index("outbox_event_mutation_id_idx").on(table.mutationId),
    check(
      "outbox_event_status_check",
      sql`${sql.identifier(table.status.name)} IN ('pending', 'dispatched', 'failed')`,
    ),
    check(
      "outbox_event_attempt_count_check",
      sql`${sql.identifier(table.attemptCount.name)} >= 0`,
    ),
    utcIsoTimestampCheck("outbox_event_created_at_check", table.createdAt),
    utcIsoTimestampCheck(
      "outbox_event_dispatched_at_check",
      table.dispatchedAt,
    ),
  ],
);
