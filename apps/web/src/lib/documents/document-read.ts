import {
  DOCUMENT_READ_ONLY_REASONS,
  type DocumentAllowedActions,
  type DocumentDetail,
  type DocumentHistoryResponse,
  type DocumentNode,
  type DocumentOutlineQuery,
  type DocumentRevisionItem,
  type DocumentRevisionResponse,
  type DocumentVersionItem,
  type DocumentVersionResponse,
} from "@dotteam/shared/contracts/documents";
import type { ResourceScopeLabel, ResourceScopeType } from "@dotteam/shared/contracts/resource-scope";
import { sql, type SQL } from "drizzle-orm";
import { readScopedRows } from "../coordination/scoped-statements";
import { openProjectSql } from "../permissions/conversation-access-sql";
import {
  activeMemberSeesProjectSql,
  visibilitySqlToDrizzle,
  type RenderedVisibilitySql,
} from "../permissions/project-visibility-sql";
import {
  documentDraftReadableSql,
  documentReadableSql,
  namedScopeSql,
  scopeLedSql,
  scopeReadableSql,
  workflowReadableSql,
} from "../permissions/scope-visibility-sql";

// Document reads (TASK-138, `api.documents`, AC-14, AC-INT-04, DEC-040,
// DEC-041, `KP-R1` to `KP-R3`). Who reads a document, and who reads its draft,
// is decided inside each statement by the predicates of TASK-197 over the
// current rows. Somebody who is no draft reader gets the published version and
// nothing that a draft moves: no revision number, author, working title,
// `version` or time of the working row, and no order that uses them. A read of
// several statements is one D1 batch whose first statement finds the record
// for this reader; without that row nothing of the batch is used.

const bound = (value: string): RenderedVisibilitySql => ({ sql: "?", params: [value] });
const column = (name: string): RenderedVisibilitySql => ({ sql: name, params: [] });

const RIGHTS = { read: documentReadableSql, readDraft: documentDraftReadableSql, lead: scopeLedSql };

/** `actorId` has `right` to the document row `alias`. */
const actorMay = (right: keyof typeof RIGHTS, alias: string, actorId: string): SQL =>
  visibilitySqlToDrizzle(RIGHTS[right](alias, bound(actorId), "reader"));

/** The document owner is inactive or can no longer read the scope (`KP-R4`). */
const NEEDS_REASSIGNMENT = sql.raw(
  `NOT ${scopeReadableSql("doc", column(`"doc"."owner_user_id"`), "keeper").sql} AS "needs_reassignment"`,
);

interface Person {
  id: string;
  name: string;
}
const person = (id: string | null, name: string | null): Person => ({ id: id ?? "", name: name ?? "" });

// ---------------------------------------------------------------------------
// Outline
// ---------------------------------------------------------------------------

interface NodeRow {
  id: string;
  parent_document_id: string | null;
  title: string;
  owner_id: string;
  owner_name: string;
  needs_reassignment: number;
  review_due_on: string | null;
  archived_at: string | null;
  can_read_draft: number;
  updated_at: string;
  current_revision: number;
  published_revision: number | null;
  published_version: number | null;
  published_title: string | null;
  published_at: string | null;
}

function toNode(row: NodeRow, listed: ReadonlySet<string>): DocumentNode {
  const parent = row.parent_document_id;
  const shared = {
    id: row.id,
    owner: person(row.owner_id, row.owner_name),
    needsReassignment: row.needs_reassignment === 1,
    reviewDueOn: row.review_due_on,
    archivedAt: row.archived_at,
    // The outline holds every document of the scope the actor reads, and an open one never stands below an archived one.
    parentDocumentId: parent !== null && listed.has(parent) ? parent : null,
  };
  const published =
    row.published_version === null ? null : { version: row.published_version, publishedAt: row.published_at ?? "" };
  if (row.can_read_draft === 1) {
    return {
      ...shared,
      access: "draft",
      title: row.title,
      published,
      unpublishedChanges: row.current_revision !== row.published_revision,
      updatedAt: row.updated_at,
    };
  }
  if (published === null) {
    throw new Error("an unpublished document reached a reader of published versions");
  }
  return { ...shared, access: "published", title: row.published_title ?? "", published };
}

/** The whole outline of one scope by the title the actor sees; `null` when they cannot read the scope or it is absent. */
export async function readDocumentOutline(
  d1: D1Database,
  actorId: string,
  { scopeType, teamId, projectId, archived }: DocumentOutlineQuery,
): Promise<DocumentNode[] | null> {
  const scopeId = { team: teamId, project: projectId, organization: undefined }[scopeType];
  const scope = namedScopeSql(scopeType, scopeId === undefined ? null : bound(scopeId), "target_scope");
  const inScope = {
    team: sql`"doc"."team_id" = ${teamId}`,
    project: sql`"doc"."project_id" = ${projectId}`,
    organization: sql`"doc"."scope_type" = 'organization'`,
  }[scopeType];
  const [probe, rows] = await readScopedRows<[unknown[], NodeRow[]]>(d1, [
    sql`SELECT 1 AS "readable" FROM ${visibilitySqlToDrizzle(scope)}
      WHERE ${visibilitySqlToDrizzle(scopeReadableSql("target_scope", bound(actorId), "reader"))}`,
    sql`SELECT "listed".*, "keeper"."name" AS "owner_name", "current"."title" AS "published_title", "current"."published_at"
      FROM (SELECT "doc"."id", "doc"."parent_document_id", "doc"."title", "doc"."title_normalized",
          "doc"."owner_user_id" AS "owner_id", "doc"."review_due_on", "doc"."archived_at", "doc"."updated_at",
          "doc"."current_revision", "doc"."published_revision", "doc"."published_version",
          ${actorMay("readDraft", "doc", actorId)} AS "can_read_draft", ${NEEDS_REASSIGNMENT}
        FROM "document" AS "doc"
        WHERE ${inScope} AND ${actorMay("read", "doc", actorId)}
          ${archived === "include" ? sql`` : sql`AND "doc"."archived_at" IS NULL`}) AS "listed"
      INNER JOIN "user" AS "keeper" ON "keeper"."id" = "listed"."owner_id"
      LEFT JOIN "document_publication" AS "current"
        ON "current"."document_id" = "listed"."id" AND "current"."version" = "listed"."published_version"
      ORDER BY CASE WHEN "listed"."can_read_draft" = 1 THEN "listed"."title_normalized" ELSE "current"."title_normalized" END,
        "listed"."id"`,
  ]);
  if (probe.length === 0) {
    return null;
  }
  const listed = new Set(rows.map(({ id }) => id));
  return rows.map((row) => toNode(row, listed));
}

// ---------------------------------------------------------------------------
// Published versions and revisions
// ---------------------------------------------------------------------------

interface PublicationRow {
  version: number;
  title: string;
  change_note: string | null;
  publisher_id: string;
  publisher_name: string;
  published_at: string;
}
const PUBLICATION_COLUMNS = sql.raw(`"published"."version", "published"."title", "published"."change_note",
  "publisher"."id" AS "publisher_id", "publisher"."name" AS "publisher_name", "published"."published_at"`);
const PUBLICATION_JOINS = sql.raw(`INNER JOIN "document_publication" AS "published" ON "published"."document_id" = "doc"."id"
  INNER JOIN "user" AS "publisher" ON "publisher"."id" = "published"."published_by_user_id"`);

const publicationStamp = (row: PublicationRow) => ({
  version: row.version,
  changeNote: row.change_note,
  publishedBy: person(row.publisher_id, row.publisher_name),
  publishedAt: row.published_at,
});
const toVersionItem = (row: PublicationRow): DocumentVersionItem => ({ ...publicationStamp(row), title: row.title });

interface PublicationTextRow extends PublicationRow {
  body_markdown: string;
  revision: number;
  author_id: string;
  author_name: string;
}
const PUBLICATION_TEXT_COLUMNS = sql`${PUBLICATION_COLUMNS}, "source"."body_markdown", "source"."revision",
  "author"."id" AS "author_id", "author"."name" AS "author_name"`;
const PUBLICATION_TEXT_JOINS = sql`${PUBLICATION_JOINS}
  INNER JOIN "document_revision" AS "source"
    ON "source"."document_id" = "published"."document_id" AND "source"."revision" = "published"."revision"
  INNER JOIN "user" AS "author" ON "author"."id" = "source"."created_by_user_id"`;

const toPublication = (row: PublicationTextRow) => ({ ...toVersionItem(row), bodyMarkdown: row.body_markdown });
const toDraftReaderPublication = (row: PublicationTextRow) => ({
  ...toPublication(row),
  revision: row.revision,
  savedBy: person(row.author_id, row.author_name),
});

/** One published version for every reader of the document; `null` for a hidden document and an absent version. */
export async function readDocumentVersion(
  d1: D1Database,
  actorId: string,
  documentId: string,
  version: number,
): Promise<DocumentVersionResponse | null> {
  const [[row]] = await readScopedRows<[(PublicationTextRow & { can_read_draft: number })[]]>(d1, [
    sql`SELECT ${PUBLICATION_TEXT_COLUMNS}, ${actorMay("readDraft", "doc", actorId)} AS "can_read_draft"
      FROM "document" AS "doc" ${PUBLICATION_TEXT_JOINS}
      WHERE "doc"."id" = ${documentId} AND "published"."version" = ${version} AND ${actorMay("read", "doc", actorId)}`,
  ]);
  if (row === undefined) {
    return null;
  }
  return row.can_read_draft === 1
    ? { ok: true, access: "draft", publication: toDraftReaderPublication(row) }
    : { ok: true, access: "published", publication: toPublication(row) };
}

interface RevisionRow {
  revision: number;
  title: string;
  author_id: string;
  author_name: string;
  created_at: string;
  version: number | null;
  change_note: string | null;
  publisher_id: string | null;
  publisher_name: string | null;
  published_at: string | null;
}
const REVISION_COLUMNS = sql.raw(`"saved"."revision", "saved"."title", "saved"."created_at",
  "author"."id" AS "author_id", "author"."name" AS "author_name",
  "published"."version", "published"."change_note", "published"."published_at",
  "publisher"."id" AS "publisher_id", "publisher"."name" AS "publisher_name"`);
// A revision is published once at most: a restore copies it into a new one.
const REVISION_JOINS = sql.raw(`INNER JOIN "document_revision" AS "saved" ON "saved"."document_id" = "doc"."id"
  INNER JOIN "user" AS "author" ON "author"."id" = "saved"."created_by_user_id"
  LEFT JOIN "document_publication" AS "published"
    ON "published"."document_id" = "saved"."document_id" AND "published"."revision" = "saved"."revision"
  LEFT JOIN "user" AS "publisher" ON "publisher"."id" = "published"."published_by_user_id"`);

const toRevisionItem = (row: RevisionRow): DocumentRevisionItem => ({
  revision: row.revision,
  title: row.title,
  savedBy: person(row.author_id, row.author_name),
  savedAt: row.created_at,
  publication:
    row.version === null
      ? null
      : {
          version: row.version,
          changeNote: row.change_note,
          publishedBy: person(row.publisher_id, row.publisher_name),
          publishedAt: row.published_at ?? "",
        },
});

/** One saved revision with its text, for draft readers only; `null` for everybody else and for an absent one. */
export async function readDocumentRevision(
  d1: D1Database,
  actorId: string,
  documentId: string,
  revision: number,
): Promise<DocumentRevisionResponse["revision"] | null> {
  const [[row]] = await readScopedRows<[(RevisionRow & { body_markdown: string })[]]>(d1, [
    sql`SELECT ${REVISION_COLUMNS}, "saved"."body_markdown" FROM "document" AS "doc" ${REVISION_JOINS}
      WHERE "doc"."id" = ${documentId} AND "saved"."revision" = ${revision} AND ${actorMay("readDraft", "doc", actorId)}`,
  ]);
  return row === undefined ? null : { ...toRevisionItem(row), bodyMarkdown: row.body_markdown };
}

/** Cursor bindings of the two lists behind `GET /documents/:documentId/revisions` (`api.pagination`). */
export const DOCUMENT_HISTORY_LISTS = {
  draft: { resource: "document-revisions", sort: "revision:desc" },
  published: { resource: "document-versions", sort: "version:desc" },
} as const;
export type DocumentHistoryAccess = keyof typeof DOCUMENT_HISTORY_LISTS;

/** Where a page of one list begins: below the revision or version `before`. */
export interface DocumentHistoryPage {
  before: number | null;
  fetchLimit: number;
}

export type DocumentHistoryRows =
  | { access: "draft"; rows: Extract<DocumentHistoryResponse, { access: "draft" }>["items"] }
  | { access: "published"; rows: Extract<DocumentHistoryResponse, { access: "published" }>["items"] };

/**
 * The history the actor may read, newest first: every revision for a draft
 * reader, the published versions for others. Both pages are given, because only
 * this read knows which list the actor has. `null` when the document is hidden
 * or absent.
 */
export async function readDocumentHistory(
  d1: D1Database,
  actorId: string,
  documentId: string,
  pages: Readonly<Record<DocumentHistoryAccess, DocumentHistoryPage>>,
): Promise<DocumentHistoryRows | null> {
  const below = (number: SQL, { before }: DocumentHistoryPage) => (before === null ? sql`` : sql`AND ${number} < ${before}`);
  const revision = sql.raw(`"saved"."revision"`);
  const version = sql.raw(`"published"."version"`);
  const [[probe], revisions, versions] = await readScopedRows<[{ can_read_draft: number }[], RevisionRow[], PublicationRow[]]>(d1, [
    sql`SELECT ${actorMay("readDraft", "doc", actorId)} AS "can_read_draft" FROM "document" AS "doc"
      WHERE "doc"."id" = ${documentId} AND ${actorMay("read", "doc", actorId)}`,
    sql`SELECT ${REVISION_COLUMNS} FROM "document" AS "doc" ${REVISION_JOINS}
      WHERE "doc"."id" = ${documentId} AND ${actorMay("readDraft", "doc", actorId)} ${below(revision, pages.draft)}
      ORDER BY ${revision} DESC LIMIT ${pages.draft.fetchLimit}`,
    sql`SELECT ${PUBLICATION_COLUMNS} FROM "document" AS "doc" ${PUBLICATION_JOINS}
      WHERE "doc"."id" = ${documentId} AND ${actorMay("read", "doc", actorId)} ${below(version, pages.published)}
      ORDER BY ${version} DESC LIMIT ${pages.published.fetchLimit}`,
  ]);
  if (probe === undefined) {
    return null;
  }
  return probe.can_read_draft === 1
    ? { access: "draft", rows: revisions.map(toRevisionItem) }
    : { access: "published", rows: versions.map(toVersionItem) };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

interface DetailRow {
  id: string;
  scope_type: ResourceScopeType;
  scope_id: string | null;
  scope_name: string | null;
  is_open: number;
  owner_id: string;
  owner_name: string;
  needs_reassignment: number;
  review_due_on: string | null;
  archived_at: string | null;
  can_read_draft: number;
  can_lead: number;
  title: string;
  current_revision: number;
  version: number;
  updated_at: string;
}
interface AttachmentRow {
  id: string;
  label: string;
  file_id: string;
  revision_id: string;
  revision_number: number;
  original_filename: string;
  content_type: string;
  byte_size: number;
  deleted: number;
  added_by_id: string;
  added_by_name: string;
  created_at: string;
}
type LinkedTask = DocumentDetail["linkedTasks"][number];
type UsingWorkflow = DocumentDetail["usedInWorkflows"][number];

function scopeLabel({ scope_type: scopeType, scope_id, scope_name }: DetailRow): ResourceScopeLabel {
  const named = { id: scope_id ?? "", name: scope_name ?? "" };
  switch (scopeType) {
    case "project":
      return { scopeType, project: named };
    case "team":
      return { scopeType, team: named };
    case "organization":
      return { scopeType };
  }
}

/** The document as the actor reads it now; `null` when it is hidden or absent. */
export async function readDocument(d1: D1Database, actorId: string, documentId: string): Promise<DocumentDetail | null> {
  const seesTask = visibilitySqlToDrizzle(
    activeMemberSeesProjectSql(bound(actorId), column(`"linked"."project_id"`), "reader"),
  );
  const readsWorkflow = visibilitySqlToDrizzle(workflowReadableSql("template", bound(actorId), "reader"));
  const [[row], [published], [newest], [parent], linkedTasks, attachments, usedInWorkflows] = await readScopedRows<
    [DetailRow[], PublicationTextRow[], (RevisionRow & { body_markdown: string })[], Pick<LinkedTask, "id" | "title">[], LinkedTask[], AttachmentRow[], UsingWorkflow[]]
  >(d1, [
    sql`SELECT "doc"."id", "doc"."scope_type", COALESCE("doc"."project_id", "doc"."team_id") AS "scope_id",
        COALESCE("scope_project"."name", "scope_team"."name") AS "scope_name",
        ("doc"."scope_type" <> 'project' OR ${sql.raw(openProjectSql("scope_project"))}) AS "is_open",
        "keeper"."id" AS "owner_id", "keeper"."name" AS "owner_name", ${NEEDS_REASSIGNMENT},
        "doc"."review_due_on", "doc"."archived_at", "doc"."title", "doc"."current_revision", "doc"."version", "doc"."updated_at",
        ${actorMay("readDraft", "doc", actorId)} AS "can_read_draft", ${actorMay("lead", "doc", actorId)} AS "can_lead"
      FROM "document" AS "doc" INNER JOIN "user" AS "keeper" ON "keeper"."id" = "doc"."owner_user_id"
      LEFT JOIN "project" AS "scope_project" ON "scope_project"."id" = "doc"."project_id"
      LEFT JOIN "team" AS "scope_team" ON "scope_team"."id" = "doc"."team_id"
      WHERE "doc"."id" = ${documentId} AND ${actorMay("read", "doc", actorId)}`,
    sql`SELECT ${PUBLICATION_TEXT_COLUMNS} FROM "document" AS "doc" ${PUBLICATION_TEXT_JOINS}
      WHERE "doc"."id" = ${documentId} AND "published"."version" = "doc"."published_version" AND ${actorMay("read", "doc", actorId)}`,
    sql`SELECT ${REVISION_COLUMNS}, "saved"."body_markdown" FROM "document" AS "doc" ${REVISION_JOINS}
      WHERE "doc"."id" = ${documentId} AND "saved"."revision" = "doc"."current_revision"
        AND "doc"."published_revision" IS NOT "doc"."current_revision" AND ${actorMay("readDraft", "doc", actorId)}`,
    sql`SELECT "above"."id", CASE WHEN ${actorMay("readDraft", "above", actorId)} THEN "above"."title" ELSE "current"."title" END AS "title"
      FROM "document" AS "doc" INNER JOIN "document" AS "above" ON "above"."id" = "doc"."parent_document_id"
      LEFT JOIN "document_publication" AS "current"
        ON "current"."document_id" = "above"."id" AND "current"."version" = "above"."published_version"
      WHERE "doc"."id" = ${documentId} AND ${actorMay("read", "above", actorId)}`,
    sql`SELECT "linked"."id", "linked"."title", "linked"."status"
      FROM "document_task" AS "link" INNER JOIN "task" AS "linked" ON "linked"."id" = "link"."task_id"
      WHERE "link"."document_id" = ${documentId} AND ${seesTask}
      ORDER BY "linked"."title_normalized", "linked"."id"`,
    // Who reads the document may open its files (`file-read-scope.ts`); a file its uploader deleted stays listed as deleted.
    sql`SELECT "attached"."id", "attached"."label", "stored"."file_object_id" AS "file_id", "stored"."id" AS "revision_id",
        "stored"."revision_number", "stored"."original_filename", "stored"."content_type", "stored"."byte_size",
        ("object"."deleted_at" IS NOT NULL) AS "deleted", "adder"."id" AS "added_by_id", "adder"."name" AS "added_by_name",
        "attached"."created_at"
      FROM "document_attachment" AS "attached"
      INNER JOIN "file_revision" AS "stored" ON "stored"."id" = "attached"."file_revision_id"
      INNER JOIN "file_object" AS "object" ON "object"."id" = "stored"."file_object_id"
      INNER JOIN "user" AS "adder" ON "adder"."id" = "attached"."added_by_user_id"
      WHERE "attached"."document_id" = ${documentId}
      ORDER BY "attached"."created_at", "attached"."id"`,
    sql`SELECT "template"."id", "newest"."name", "newest"."version"
      FROM "workflow" AS "template" INNER JOIN "workflow_version" AS "newest"
        ON "newest"."workflow_id" = "template"."id" AND "newest"."version" = "template"."latest_version"
      WHERE EXISTS (SELECT 1 FROM "workspace_module" AS "module" WHERE "module"."id" = 'workflows' AND "module"."enabled" = 1)
        AND EXISTS (SELECT 1 FROM "workflow_version_step" AS "step" WHERE "step"."doc_id" = ${documentId}
          AND "step"."workflow_id" = "newest"."workflow_id" AND "step"."version" = "newest"."version")
        AND ${readsWorkflow}
      ORDER BY "newest"."name_normalized", "newest"."workflow_id"`,
  ]);
  if (row === undefined) {
    return null;
  }

  const readOnlyReason =
    row.is_open !== 1
      ? DOCUMENT_READ_ONLY_REASONS.projectClosed
      : row.archived_at !== null
        ? DOCUMENT_READ_ONLY_REASONS.archived
        : null;
  const shared = {
    id: row.id,
    owner: person(row.owner_id, row.owner_name),
    needsReassignment: row.needs_reassignment === 1,
    reviewDueOn: row.review_due_on,
    archivedAt: row.archived_at,
    scope: scopeLabel(row),
    parent: parent ?? null,
    readOnlyReason,
    linkedTasks,
    attachments: attachments.map((attached) => ({
      id: attached.id,
      label: attached.label,
      file: {
        fileId: attached.file_id,
        revisionId: attached.revision_id,
        revisionNumber: attached.revision_number,
        filename: attached.original_filename,
        contentType: attached.content_type,
        byteSize: attached.byte_size,
        deleted: attached.deleted === 1,
      },
      addedBy: person(attached.added_by_id, attached.added_by_name),
      createdAt: attached.created_at,
    })),
    usedInWorkflows,
  };

  if (row.can_read_draft !== 1) {
    if (published === undefined) {
      throw new Error("an unpublished document reached a reader of published versions");
    }
    return {
      ...shared,
      access: "published",
      published: toPublication(published),
      allowedActions: { edit: false, changeDetails: false, publish: false, restore: false, archive: false, unarchive: false },
    };
  }
  const writable = readOnlyReason === null;
  const leads = row.can_lead === 1;
  const allowedActions: DocumentAllowedActions = {
    edit: writable,
    changeDetails: writable && leads,
    publish: writable && leads && newest !== undefined && /\S/.test(newest.body_markdown),
    restore: writable && leads && (published?.version ?? 0) > 1,
    archive: writable && leads,
    unarchive: leads && readOnlyReason === DOCUMENT_READ_ONLY_REASONS.archived,
  };
  return {
    ...shared,
    access: "draft",
    title: row.title,
    currentRevision: row.current_revision,
    published: published === undefined ? null : toDraftReaderPublication(published),
    draft:
      newest === undefined
        ? null
        : {
            revision: newest.revision,
            title: newest.title,
            savedBy: person(newest.author_id, newest.author_name),
            savedAt: newest.created_at,
            bodyMarkdown: newest.body_markdown,
          },
    allowedActions,
    version: row.version,
    updatedAt: row.updated_at,
  };
}
