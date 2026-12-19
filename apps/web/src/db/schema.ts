import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// Batch 00a D1 spike tables (TASK-005). Identity tables (Better Auth core plus
// app-owned membership and rate limit, TASK-007) live in ./auth-schema; the
// invitation lifecycle (TASK-008) lives in ./invitation-schema; the private
// R2 upload lifecycle tables (TASK-009) live in ./files-schema.
export * from "./auth-schema";
export * from "./invitation-schema";
export * from "./files-schema";

export const spikeActor = sqliteTable(
  "spike_actor",
  {
    id: text("id").primaryKey(),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: ["active", "suspended", "removed"] })
      .notNull()
      .default("active"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    check(
      "spike_actor_status_check",
      sql`${sql.identifier(table.status.name)} IN ('active', 'suspended', 'removed')`,
    ),
    utcIsoTimestampCheck("spike_actor_created_at_check", table.createdAt),
    utcIsoTimestampCheck("spike_actor_updated_at_check", table.updatedAt),
  ],
);

export const spikeTask = sqliteTable(
  "spike_task",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    index("spike_task_last_mutation_id_idx").on(table.lastMutationId),
    check(
      "spike_task_version_check",
      sql`${sql.identifier(table.version.name)} >= 1`,
    ),
    utcIsoTimestampCheck("spike_task_created_at_check", table.createdAt),
    utcIsoTimestampCheck("spike_task_updated_at_check", table.updatedAt),
  ],
);

export const mutationReceipt = sqliteTable(
  "mutation_receipt",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id")
      .notNull()
      .references(() => spikeActor.id),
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
      .references(() => spikeActor.id),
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
