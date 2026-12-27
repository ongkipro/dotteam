import { sql, type SQL } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteColumn,
} from "drizzle-orm/sqlite-core";
import {
  CONVERSATION_NAME_MAX_LENGTH,
  CONVERSATION_RATE_BUCKETS,
  CONVERSATION_STORED_KINDS,
  MESSAGE_TEXT_MAX_CODE_POINTS,
  THREAD_SUBSCRIPTION_CHOICES,
} from "@dotteam/shared/contracts/conversations";
import { user } from "./auth-schema";
import { project, team } from "./domain-schema";
import { task } from "./execution-schema";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-111 Hybrid Messages schema (migration 0009; docs/spec/06 §Messages data
// and delivery, AC-21, DEC-033, DEC-036, DEC-039). Guarded roots: `conversation`
// and the append-only `message`, with `version` >= 1 and an indexed
// `last_mutation_id`. Who may read or write a room is never stored here: it is
// decided from `team_membership` and the project visibility at request time
// (`HM-R1`). `message_mention` and `message_task_source` are children of a
// guarded write; read progress, follow or mute and saves are personal rows
// written without audit. Every reference to a message that also names its room
// is one composite key, so a row cannot pair a message with another room.
// Bodies are kept (DEC-027) and there is no virtual table (DEC-032 (6)). Text
// lengths are SQLite `length()` characters, which are Unicode code points.

function column(value: SQLiteColumn): SQL {
  return sql`${sql.identifier(value.name)}`;
}

function inList(value: SQLiteColumn, values: readonly string[]): SQL {
  return sql`${column(value)} IN (${sql.raw(values.map((item) => `'${item}'`).join(", "))})`;
}

/** NOT NULL text of min..max characters. */
function lengthBetween(value: SQLiteColumn, min: number, max: number): SQL {
  return sql`length(${column(value)}) BETWEEN ${sql.raw(String(min))} AND ${sql.raw(String(max))}`;
}

/** Stored as an SQLite integer of at least min, never text or a fraction. */
function integerAtLeast(value: SQLiteColumn, min: number): SQL {
  return sql`typeof(${column(value)}) = 'integer' AND ${column(value)} >= ${sql.raw(String(min))}`;
}

/**
 * Guarded root: a room with exactly one scope, unique per scope: a team and a
 * normalized channel name (an archived channel keeps its name), a project, or
 * an ordered pair of two people.
 */
export const conversation = sqliteTable(
  "conversation",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: CONVERSATION_STORED_KINDS }).notNull(),
    teamId: text("team_id").references(() => team.id),
    /** Channel name; only a team room has one. */
    name: text("name"),
    /** Uniqueness key written by the service with `normalizeName()`. */
    nameNormalized: text("name_normalized"),
    projectId: text("project_id").references(() => project.id),
    /** The pair of a `dm`, smaller id first, so one pair has one row. */
    dmFirstUserId: text("dm_first_user_id").references(() => user.id),
    dmSecondUserId: text("dm_second_user_id").references(() => user.id),
    /** Archived rooms are read-only; a project discussion follows its project instead. */
    archivedAt: text("archived_at"),
    archivedByUserId: text("archived_by_user_id").references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    // SQLite treats NULLs as different, so each key only binds rooms of its own kind.
    uniqueIndex("conversation_team_id_name_normalized_uq").on(table.teamId, table.nameNormalized),
    uniqueIndex("conversation_project_id_uq").on(table.projectId),
    uniqueIndex("conversation_dm_pair_uq").on(table.dmFirstUserId, table.dmSecondUserId),
    index("conversation_last_mutation_id_idx").on(table.lastMutationId),
    check("conversation_kind_check", inList(table.kind, CONVERSATION_STORED_KINDS)),
    check(
      "conversation_team_scope_check",
      sql`(${column(table.kind)} = 'team') = (${column(table.teamId)} IS NOT NULL) AND (${column(table.teamId)} IS NULL) = (${column(table.name)} IS NULL) AND (${column(table.teamId)} IS NULL) = (${column(table.nameNormalized)} IS NULL)`,
    ),
    check(
      "conversation_project_scope_check",
      sql`(${column(table.kind)} = 'project') = (${column(table.projectId)} IS NOT NULL)`,
    ),
    check(
      "conversation_dm_scope_check",
      sql`(${column(table.kind)} = 'dm') = (${column(table.dmFirstUserId)} IS NOT NULL) AND (${column(table.dmFirstUserId)} IS NULL) = (${column(table.dmSecondUserId)} IS NULL)`,
    ),
    check(
      "conversation_dm_order_check",
      sql`${column(table.dmFirstUserId)} IS NULL OR ${column(table.dmFirstUserId)} < ${column(table.dmSecondUserId)}`,
    ),
    check(
      "conversation_name_check",
      sql`${column(table.name)} IS NULL OR ${lengthBetween(table.name, 1, CONVERSATION_NAME_MAX_LENGTH)}`,
    ),
    // No upper bound: NFKC can make the key longer than the name.
    check(
      "conversation_name_normalized_check",
      sql`${column(table.nameNormalized)} IS NULL OR length(${column(table.nameNormalized)}) >= 1`,
    ),
    check(
      "conversation_archive_check",
      sql`(${column(table.archivedAt)} IS NULL) = (${column(table.archivedByUserId)} IS NULL) AND (${column(table.archivedAt)} IS NULL OR ${column(table.kind)} <> 'project')`,
    ),
    check("conversation_version_check", sql`${column(table.version)} >= 1`),
    utcIsoTimestampCheck("conversation_archived_at_check", table.archivedAt),
    utcIsoTimestampCheck("conversation_created_at_check", table.createdAt),
    utcIsoTimestampCheck("conversation_updated_at_check", table.updatedAt),
  ],
);

/**
 * Guarded root: one post, or one reply when `root_message_id` is set; never
 * changed after its insert. Order, paging and read progress use `sequence`,
 * which rises per room, never a timestamp. The composite key keeps a reply in
 * the room of its root; that the root is no reply itself is a guard condition
 * (`TASK-188`), because a CHECK cannot read another row.
 */
export const message = sqliteTable(
  "message",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id),
    sequence: integer("sequence").notNull(),
    rootMessageId: text("root_message_id"),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => user.id),
    body: text("body").notNull(),
    /** Search key: `normalizeName()` of the body; read with `instr()`, so an index on it would be unused. */
    bodyNormalized: text("body_normalized").notNull(),
    version: integer("version").notNull().default(1),
    lastMutationId: text("last_mutation_id"),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    foreignKey({
      name: "message_conversation_id_root_message_id_fk",
      columns: [table.conversationId, table.rootMessageId],
      foreignColumns: [table.conversationId, table.id],
    }),
    uniqueIndex("message_conversation_id_sequence_uq").on(table.conversationId, table.sequence),
    /** Parent key of every composite reference to a message and its room. */
    uniqueIndex("message_conversation_id_id_uq").on(table.conversationId, table.id),
    /** Room history (`root_message_id IS NULL`) and thread reads in `sequence` order. */
    index("message_conversation_id_root_message_id_sequence_idx").on(
      table.conversationId,
      table.rootMessageId,
      table.sequence,
    ),
    index("message_last_mutation_id_idx").on(table.lastMutationId),
    check("message_sequence_check", integerAtLeast(table.sequence, 1)),
    check(
      "message_root_not_self_check",
      sql`${column(table.rootMessageId)} IS NULL OR ${column(table.rootMessageId)} <> ${column(table.id)}`,
    ),
    check("message_body_check", lengthBetween(table.body, 1, MESSAGE_TEXT_MAX_CODE_POINTS)),
    // No upper bound: NFKC can make the key several times longer than the body.
    check("message_body_normalized_check", sql`length(${column(table.bodyNormalized)}) >= 1`),
    check("message_version_check", sql`${column(table.version)} >= 1`),
    utcIsoTimestampCheck("message_created_at_check", table.createdAt),
    utcIsoTimestampCheck("message_updated_at_check", table.updatedAt),
  ],
);

/** How far a person has read the top level of a room; no row means nothing read. */
export const conversationReadState = sqliteTable(
  "conversation_read_state",
  {
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id),
    /** `sequence` of the last read message; the writer only moves it forward. */
    lastReadSequence: integer("last_read_sequence").notNull(),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.actorId, table.conversationId] }),
    check("conversation_read_state_last_read_sequence_check", integerAtLeast(table.lastReadSequence, 1)),
    utcIsoTimestampCheck("conversation_read_state_created_at_check", table.createdAt),
    utcIsoTimestampCheck("conversation_read_state_updated_at_check", table.updatedAt),
  ],
);

/**
 * A person's follow or mute of one thread and their progress in it. `version`
 * counts changes of the choice only: it is 0 exactly while there is no choice,
 * so a row that thread progress created still takes a first choice with 0.
 */
export const threadSubscription = sqliteTable(
  "thread_subscription",
  {
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    conversationId: text("conversation_id").notNull(),
    rootId: text("root_id").notNull(),
    choice: text("choice", { enum: THREAD_SUBSCRIPTION_CHOICES }),
    /** `sequence` of the last read reply; 0 before the thread was read. */
    lastReadSequence: integer("last_read_sequence").notNull().default(0),
    version: integer("version").notNull().default(0),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
    updatedAt: text("updated_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.actorId, table.rootId] }),
    foreignKey({
      name: "thread_subscription_conversation_id_root_id_fk",
      columns: [table.conversationId, table.rootId],
      foreignColumns: [message.conversationId, message.id],
    }),
    /** Followers of a root, for reply alerts. */
    index("thread_subscription_root_id_actor_id_idx").on(table.rootId, table.actorId),
    check(
      "thread_subscription_choice_check",
      sql`${column(table.choice)} IS NULL OR ${inList(table.choice, THREAD_SUBSCRIPTION_CHOICES)}`,
    ),
    check("thread_subscription_last_read_sequence_check", integerAtLeast(table.lastReadSequence, 0)),
    check(
      "thread_subscription_version_check",
      sql`${integerAtLeast(table.version, 0)} AND (${column(table.choice)} IS NULL) = (${column(table.version)} = 0)`,
    ),
    utcIsoTimestampCheck("thread_subscription_created_at_check", table.createdAt),
    utcIsoTimestampCheck("thread_subscription_updated_at_check", table.updatedAt),
  ],
);

/** A person named in a message, once per message. */
export const messageMention = sqliteTable(
  "message_mention",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => message.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.userId] }),
    index("message_mention_user_id_idx").on(table.userId),
  ],
);

/** A person's private pointer to a message; removing it deletes the row. */
export const messageSave = sqliteTable(
  "message_save",
  {
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    messageId: text("message_id")
      .notNull()
      .references(() => message.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.actorId, table.messageId] }),
    /** Saved list order (`created_at` desc, `message_id` desc) per person. */
    index("message_save_actor_id_created_at_message_id_idx").on(table.actorId, table.createdAt, table.messageId),
    index("message_save_message_id_idx").on(table.messageId),
    utcIsoTimestampCheck("message_save_created_at_check", table.createdAt),
  ],
);

/** The message a task was created from, a reference without text (DEC-034). */
export const messageTaskSource = sqliteTable(
  "message_task_source",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    messageId: text("message_id")
      .notNull()
      .references(() => message.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.messageId] }),
    index("message_task_source_message_id_idx").on(table.messageId),
    utcIsoTimestampCheck("message_task_source_created_at_check", table.createdAt),
  ],
);

/**
 * One counter per action, person, scope and fixed window (`HM-L1-04`); never
 * shared with `auth_rate_limit`. The caps are guard conditions, not a CHECK.
 * Ephemeral: a row is deleted once `expires_at`, the end of its window, passed.
 */
export const conversationRateLimit = sqliteTable(
  "conversation_rate_limit",
  {
    bucketKind: text("bucket_kind", { enum: CONVERSATION_RATE_BUCKETS }).notNull(),
    actorId: text("actor_id")
      .notNull()
      .references(() => user.id),
    /** What the count is limited to, such as the room of a send; no foreign key, because kinds differ. */
    scopeId: text("scope_id").notNull(),
    windowStart: text("window_start").notNull(),
    requestCount: integer("request_count").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.bucketKind, table.actorId, table.scopeId, table.windowStart] }),
    index("conversation_rate_limit_expires_at_idx").on(table.expiresAt),
    check("conversation_rate_limit_bucket_kind_check", inList(table.bucketKind, CONVERSATION_RATE_BUCKETS)),
    check("conversation_rate_limit_scope_id_check", sql`length(${column(table.scopeId)}) >= 1`),
    check("conversation_rate_limit_request_count_check", integerAtLeast(table.requestCount, 1)),
    check("conversation_rate_limit_window_check", sql`${column(table.expiresAt)} > ${column(table.windowStart)}`),
    utcIsoTimestampCheck("conversation_rate_limit_window_start_check", table.windowStart),
    utcIsoTimestampCheck("conversation_rate_limit_expires_at_check", table.expiresAt),
  ],
);
