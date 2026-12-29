import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import {
  DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH,
  DOCUMENT_BODY_MAX_LENGTH,
  DOCUMENT_CHANGE_NOTE_MAX_LENGTH,
  DOCUMENT_EXCERPT_MAX_LENGTH,
  DOCUMENT_SEARCH_TEXT_MAX_LENGTH,
  DOCUMENT_TITLE_MAX_LENGTH,
} from "@dotteam/shared/contracts/documents";
import { MODULE_REGISTRY_ID_MAX_LENGTH } from "@dotteam/shared/contracts/modules";
import { RESOURCE_SCOPE_TYPES } from "@dotteam/shared/contracts/resource-scope";
import { user } from "./auth-schema";
import { task } from "./execution-schema";
import { fileRevision } from "./files-schema";
import {
  calendarDateCheck,
  column,
  integerAtLeast,
  lengthBetween,
  nameChecks,
  optionalText,
  rootColumns,
  rootConstraints,
  scopeChecks,
  scopeColumns,
  setTogether,
} from "./process-columns";
import { utcIsoTimestampCheck, utcNowIsoSql } from "./utc-timestamp";

// TASK-135 module registry and documents (migration 0010; FR-09, DEC-040 to
// DEC-042, Register A of the Batch 06 queue). Guarded roots:
// `workspace_module` and `document`, with `version` >= 1 and an indexed
// `last_mutation_id`. Revisions and publications are append-only children: a
// restore adds one of each and changes no older row. Who may read a draft is
// decided from the scope at request time (`KP-R1`), never stored. A parent in
// the same scope, no cycle and at most four levels are guard conditions
// (`TASK-136`), because a CHECK cannot read another row.

/**
 * Guarded root: one optional module, off until the `owner` switches it on. The
 * migration inserts the four of Batch 06. There is no list of ids here, so a
 * later batch adds rows instead of a rebuild.
 */
export const workspaceModule = sqliteTable(
  "workspace_module",
  {
    id: text("id").primaryKey(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    /** NULL until somebody switched it. */
    updatedByUserId: text("updated_by_user_id").references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    check(
      "workspace_module_id_check",
      sql`${lengthBetween(table.id, 1, MODULE_REGISTRY_ID_MAX_LENGTH)} AND ${column(table.id)} NOT GLOB '*[^a-z_]*'`,
    ),
    check("workspace_module_enabled_check", sql`${column(table.enabled)} IN (0, 1)`),
    ...rootConstraints("workspace_module", table),
  ],
);

/** Guarded root: a document of one scope with its newest revision and, once published, its current version. */
export const document = sqliteTable(
  "document",
  {
    id: text("id").primaryKey(),
    ...scopeColumns([...RESOURCE_SCOPE_TYPES]),
    parentDocumentId: text("parent_document_id").references((): AnySQLiteColumn => document.id),
    /** Title of the newest revision, which only draft readers see. */
    title: text("title").notNull(),
    titleNormalized: text("title_normalized").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    reviewDueOn: text("review_due_on"),
    currentRevision: integer("current_revision").notNull(),
    publishedVersion: integer("published_version"),
    publishedRevision: integer("published_revision"),
    archivedAt: text("archived_at"),
    archivedByUserId: text("archived_by_user_id").references(() => user.id),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    ...rootColumns(),
  },
  (table) => [
    index("document_project_id_archived_at_title_normalized_idx").on(
      table.projectId,
      table.archivedAt,
      table.titleNormalized,
    ),
    index("document_team_id_archived_at_title_normalized_idx").on(table.teamId, table.archivedAt, table.titleNormalized),
    index("document_scope_type_archived_at_title_normalized_idx").on(
      table.scopeType,
      table.archivedAt,
      table.titleNormalized,
    ),
    index("document_parent_document_id_idx").on(table.parentDocumentId),
    ...scopeChecks("document", table, RESOURCE_SCOPE_TYPES),
    check(
      "document_parent_not_self_check",
      sql`${column(table.parentDocumentId)} IS NULL OR ${column(table.parentDocumentId)} <> ${column(table.id)}`,
    ),
    ...nameChecks("document", table.title, table.titleNormalized, DOCUMENT_TITLE_MAX_LENGTH),
    calendarDateCheck("document_review_due_on_check", table.reviewDueOn),
    check("document_current_revision_check", integerAtLeast(table.currentRevision, 1)),
    check(
      "document_published_check",
      sql`${setTogether(table.publishedVersion, table.publishedRevision)} AND (${column(table.publishedVersion)} IS NULL OR (${integerAtLeast(table.publishedVersion, 1)} AND ${integerAtLeast(table.publishedRevision, 1)} AND ${column(table.publishedRevision)} <= ${column(table.currentRevision)}))`,
    ),
    check("document_archive_check", setTogether(table.archivedAt, table.archivedByUserId)),
    utcIsoTimestampCheck("document_archived_at_check", table.archivedAt),
    ...rootConstraints("document", table),
  ],
);

/** Append-only: the whole text of one save, as Markdown source. */
export const documentRevision = sqliteTable(
  "document_revision",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => document.id),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    bodyMarkdown: text("body_markdown").notNull(),
    /** The published version whose text a restore copied. */
    restoredFromVersion: integer("restored_from_version"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    /** One row per number, and the parent key of a publication. */
    primaryKey({ columns: [table.documentId, table.revision] }),
    check("document_revision_revision_check", integerAtLeast(table.revision, 1)),
    check("document_revision_title_check", lengthBetween(table.title, 1, DOCUMENT_TITLE_MAX_LENGTH)),
    check("document_revision_body_markdown_check", lengthBetween(table.bodyMarkdown, 0, DOCUMENT_BODY_MAX_LENGTH)),
    check(
      "document_revision_restored_from_version_check",
      sql`${column(table.restoredFromVersion)} IS NULL OR (${integerAtLeast(table.restoredFromVersion, 1)})`,
    ),
    utcIsoTimestampCheck("document_revision_created_at_check", table.createdAt),
  ],
);

/** Append-only: one published version, a revision of the same document. */
export const documentPublication = sqliteTable(
  "document_publication",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => document.id),
    version: integer("version").notNull(),
    revision: integer("revision").notNull(),
    /** The title every reader sees and searches. */
    title: text("title").notNull(),
    titleNormalized: text("title_normalized").notNull(),
    /** What changed; only version 1 may leave it out. */
    changeNote: text("change_note"),
    /** Normalized plain text for `instr()`; no index would be used. */
    searchText: text("search_text").notNull(),
    excerpt: text("excerpt").notNull(),
    publishedByUserId: text("published_by_user_id")
      .notNull()
      .references(() => user.id),
    publishedAt: text("published_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.version] }),
    foreignKey({
      name: "document_publication_document_id_revision_fk",
      columns: [table.documentId, table.revision],
      foreignColumns: [documentRevision.documentId, documentRevision.revision],
    }),
    check("document_publication_version_check", integerAtLeast(table.version, 1)),
    ...nameChecks("document_publication", table.title, table.titleNormalized, DOCUMENT_TITLE_MAX_LENGTH),
    check(
      "document_publication_change_note_check",
      sql`(${column(table.version)} = 1 OR ${column(table.changeNote)} IS NOT NULL) AND (${optionalText(table.changeNote, DOCUMENT_CHANGE_NOTE_MAX_LENGTH)})`,
    ),
    check("document_publication_search_text_check", lengthBetween(table.searchText, 0, DOCUMENT_SEARCH_TEXT_MAX_LENGTH)),
    check("document_publication_excerpt_check", lengthBetween(table.excerpt, 0, DOCUMENT_EXCERPT_MAX_LENGTH)),
    utcIsoTimestampCheck("document_publication_published_at_check", table.publishedAt),
  ],
);

/** A task a document is linked to; removing the link deletes the row. It opens neither of them. */
export const documentTask = sqliteTable(
  "document_task",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => document.id),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    addedByUserId: text("added_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.taskId] }),
    index("document_task_task_id_idx").on(table.taskId),
    utcIsoTimestampCheck("document_task_created_at_check", table.createdAt),
  ],
);

/** One pinned file revision of a document; removing it deletes the row and keeps the file. */
export const documentAttachment = sqliteTable(
  "document_attachment",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => document.id),
    fileRevisionId: text("file_revision_id")
      .notNull()
      .references(() => fileRevision.id),
    label: text("label").notNull().default(""),
    addedByUserId: text("added_by_user_id")
      .notNull()
      .references(() => user.id),
    createdAt: text("created_at").notNull().default(utcNowIsoSql),
  },
  (table) => [
    uniqueIndex("document_attachment_document_id_file_revision_id_uq").on(table.documentId, table.fileRevisionId),
    index("document_attachment_file_revision_id_idx").on(table.fileRevisionId),
    check("document_attachment_label_check", lengthBetween(table.label, 0, DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH)),
    utcIsoTimestampCheck("document_attachment_created_at_check", table.createdAt),
  ],
);
