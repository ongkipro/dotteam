// Shared document contract (`shared.knowledge-contracts`, TASK-195; FR-09,
// AC-INT-04, DEC-023, DEC-040, DEC-041): the limits, refusal reasons, requests
// and responses of `/api/v1/documents`. Every answer has two shapes, told
// apart by `access`: `draft` for the people who may read drafts and
// `published` for everybody else, who learn nothing that a draft moves: no
// revision number, author, working title, `version` or time of the working
// row, and not that a draft exists (`KP-R1`). Web session only.
import { z } from "zod";
import { pageSchema } from "./common";
import { expectedVersionSchema } from "./milestones";
import { calendarDateSchema } from "./projects";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  RESOURCE_SCOPE_TYPES,
  resourceScopeIdSchema,
  resourceScopeLabelSchema,
  resourceScopeLine,
  resourceScopeName,
  resourceScopeNote,
  resourceScopeQueryRule,
  resourceScopeSchema,
  resourceScopeText,
} from "./resource-scope";
import { TASK_PROJECT_CLOSED_REASON, taskEvidenceFileSchema, taskPersonSchema, taskStatusSchema } from "./tasks";

// ---------------------------------------------------------------------------
// Limits and reasons
// ---------------------------------------------------------------------------

/** `draft`: a draft reader (`KP-R1`); `published`: any other reader of the document. */
export const DOCUMENT_ACCESS = ["draft", "published"] as const;

export const DOCUMENT_TITLE_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
/** Markdown source in Unicode code points. */
export const DOCUMENT_BODY_MAX_LENGTH = 50_000;
export const DOCUMENT_CHANGE_NOTE_MAX_LENGTH = 500;
export const DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH = 120;
/** Stored search text of one published version, and how much of its plain text it covers. */
export const DOCUMENT_SEARCH_TEXT_MAX_LENGTH = 80_000;
export const DOCUMENT_SEARCH_SOURCE_MAX_LENGTH = 20_000;
export const DOCUMENT_EXCERPT_MAX_LENGTH = 300;
/** Levels of the outline; a top-level document is level 1. */
export const DOCUMENT_DEPTH_MAX = 4;
/** Unarchived documents in one scope. */
export const DOCUMENTS_PER_SCOPE_MAX = 500;
export const DOCUMENT_TASKS_MAX = 50;
export const DOCUMENT_ATTACHMENTS_MAX = 20;

/** Why a document takes no change; a closed project is named before an archived document. */
export const DOCUMENT_READ_ONLY_REASONS = {
  /** The project is `completed`, `canceled` or archived. */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
  /** Only unarchiving is possible. */
  archived: "DOCUMENT_ARCHIVED",
} as const;
/** `TRANSITION_REJECTED` refinements of a document write (`reason` in the envelope). */
export const DOCUMENT_REJECTION_REASONS = {
  ...DOCUMENT_READ_ONLY_REASONS,
  notArchived: "DOCUMENT_NOT_ARCHIVED",
  /** The newest revision is published already, or its text is blank. */
  nothingToPublish: "NOTHING_TO_PUBLISH",
  /** An unarchived document stands below it. */
  hasChildren: "DOCUMENT_HAS_CHILDREN",
  /** The scope holds `DOCUMENTS_PER_SCOPE_MAX` unarchived documents. */
  limitReached: "DOCUMENT_LIMIT_REACHED",
} as const;
export type DocumentRejectionReason = (typeof DOCUMENT_REJECTION_REASONS)[keyof typeof DOCUMENT_REJECTION_REASONS];

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
/** Record versions, revision numbers and published versions all count from 1. */
const versionSchema = z.number().int().min(1);

const titleSchema = resourceScopeName("Enter a title.");
const bodyMarkdownSchema = resourceScopeText(DOCUMENT_BODY_MAX_LENGTH);
const changeNoteSchema = resourceScopeNote(DOCUMENT_CHANGE_NOTE_MAX_LENGTH, "Say what changed.");
const revisionNumberSchema = z
  .number("Send the revision you loaded.")
  .int("Send the revision you loaded.")
  .min(1, "Send the revision you loaded.");

const publicationStampShape = {
  version: versionSchema,
  /** `null` only for version 1, which needs no note. */
  changeNote: z.string().min(1).nullable(),
  publishedBy: taskPersonSchema,
  publishedAt: utcInstantSchema,
};
/** One published version as every reader sees it, without its text. */
const publicationShape = { ...publicationStampShape, title: z.string().min(1) };
const hasNeededNote = ({ version, changeNote }: { version: number; changeNote: string | null }) =>
  version === 1 || changeNote !== null;
const NOTE_MISSING_MESSAGE = "Every version after the first has a note.";

const revisionShape = {
  revision: versionSchema,
  title: z.string().min(1),
  savedBy: taskPersonSchema,
  savedAt: utcInstantSchema,
};
const bodyShape = { bodyMarkdown: z.string() };

/** A published version with its text; draft readers also learn the revision it came from and who wrote that. */
export const documentPublicationSchema = z
  .strictObject({ ...publicationShape, ...bodyShape })
  .refine(hasNeededNote, NOTE_MISSING_MESSAGE);
export type DocumentPublication = z.infer<typeof documentPublicationSchema>;
export const documentDraftReaderPublicationSchema = z
  .strictObject({ ...publicationShape, ...bodyShape, revision: revisionShape.revision, savedBy: revisionShape.savedBy })
  .refine(hasNeededNote, NOTE_MISSING_MESSAGE);
export type DocumentDraftReaderPublication = z.infer<typeof documentDraftReaderPublicationSchema>;

// ---------------------------------------------------------------------------
// Outline
// ---------------------------------------------------------------------------

/** `GET /api/v1/documents` query: one scope. A hidden and an absent team or project are the same `404`. */
export const documentOutlineQuerySchema = z
  .strictObject({
    scopeType: z.enum(RESOURCE_SCOPE_TYPES, "Choose a scope."),
    teamId: resourceScopeIdSchema.optional(),
    projectId: resourceScopeIdSchema.optional(),
    /** Absent, the outline leaves archived documents out. */
    archived: z.literal("include", "Use include.").optional(),
  })
  .superRefine(resourceScopeQueryRule({ required: true }));
export type DocumentOutlineQuery = z.output<typeof documentOutlineQuerySchema>;

const documentShape = {
  id: z.string().min(1),
  owner: taskPersonSchema,
  /** The owner is inactive or can no longer read the scope (`KP-R4`). */
  needsReassignment: z.boolean(),
  reviewDueOn: calendarDateSchema.nullable(),
  archivedAt: utcInstantSchema.nullable(),
};
const nodeShape = {
  ...documentShape,
  /** `null` at the top level and, without a difference, below a document the reader cannot open. */
  parentDocumentId: z.string().min(1).nullable(),
  title: z.string().min(1),
};
const publishedStampSchema = z.strictObject({ version: versionSchema, publishedAt: utcInstantSchema });

export const documentNodeSchema = z.discriminatedUnion("access", [
  z
    .strictObject({
      ...nodeShape,
      access: z.literal("draft"),
      /** `null` for a document that was never published. */
      published: publishedStampSchema.nullable(),
      /** The newest revision is not published. */
      unpublishedChanges: z.boolean(),
      updatedAt: utcInstantSchema,
    })
    .refine(({ published, unpublishedChanges }) => published !== null || unpublishedChanges, "An unpublished document has unpublished changes."),
  /** Title and time are those of the current published version. */
  z.strictObject({ ...nodeShape, access: z.literal("published"), published: publishedStampSchema }),
]);
export type DocumentNode = z.infer<typeof documentNodeSchema>;

/** `GET /api/v1/documents`: the whole outline as a flat list, by the title each reader sees, then id. */
export const documentOutlineResponseSchema = z.strictObject({ ok: z.literal(true), items: z.array(documentNodeSchema) });
export type DocumentOutlineResponse = z.infer<typeof documentOutlineResponseSchema>;

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

export const documentAttachmentSchema = z.strictObject({
  id: z.string().min(1),
  /** Empty when nobody gave one; show the file name. */
  label: z.string(),
  file: taskEvidenceFileSchema,
  addedBy: taskPersonSchema,
  createdAt: utcInstantSchema,
});
export type DocumentAttachment = z.infer<typeof documentAttachmentSchema>;

const detailShape = {
  ...documentShape,
  scope: resourceScopeLabelSchema,
  /** `null` at the top level and, without a difference, when the reader cannot open the parent. */
  parent: z.strictObject({ id: z.string().min(1), title: z.string().min(1) }).nullable(),
  /** `null` while the document takes changes. */
  readOnlyReason: z.enum(DOCUMENT_READ_ONLY_REASONS).nullable(),
  /** Only tasks the reader sees now; nothing says that others are left out. */
  linkedTasks: z
    .array(z.strictObject({ id: z.string().min(1), title: z.string().min(1), status: taskStatusSchema }))
    .max(DOCUMENT_TASKS_MAX),
  attachments: z.array(documentAttachmentSchema).max(DOCUMENT_ATTACHMENTS_MAX),
  /** Current published templates the reader may open that link this document; empty while `workflows` is off. */
  usedInWorkflows: z.array(z.strictObject({ id: z.string().min(1), name: z.string().min(1), version: versionSchema })),
};

/** The state part of every detail: what `readOnlyReason` says must fit the record. */
function readOnlyReasonFits(document: {
  readOnlyReason: string | null;
  archivedAt: string | null;
  scope: { scopeType: string };
}): boolean {
  switch (document.readOnlyReason) {
    case DOCUMENT_READ_ONLY_REASONS.projectClosed:
      return document.scope.scopeType === "project";
    case DOCUMENT_READ_ONLY_REASONS.archived:
      return document.archivedAt !== null;
    default:
      return document.archivedAt === null;
  }
}
const READ_ONLY_REASON_MESSAGE = "The read-only reason does not fit the document.";

/**
 * What the reader may do now; the server decides again on every write.
 * `archive` can still be refused with `DOCUMENT_HAS_CHILDREN`, whose children
 * the outline names.
 */
export const documentAllowedActionsSchema = z.strictObject({
  /** Save a revision; add and remove task links and attachments. */
  edit: z.boolean(),
  /** `PATCH`: place, owner and review date. */
  changeDetails: z.boolean(),
  publish: z.boolean(),
  restore: z.boolean(),
  archive: z.boolean(),
  unarchive: z.boolean(),
});
export type DocumentAllowedActions = z.infer<typeof documentAllowedActionsSchema>;

/** The document for a draft reader. */
const draftReaderDetailSchema = z
  .strictObject({
    ...detailShape,
    access: z.literal("draft"),
    /** Title of the newest revision. */
    title: z.string().min(1),
    /** The newest revision: what a save sends as `baseRevision`. */
    currentRevision: versionSchema,
    published: documentDraftReaderPublicationSchema.nullable(),
    /** The newest revision while it is not published; otherwise `null`, and `published` holds its text. */
    draft: z.strictObject({ ...revisionShape, ...bodyShape }).nullable(),
    allowedActions: documentAllowedActionsSchema,
    version: versionSchema,
    updatedAt: utcInstantSchema,
  })
  .refine(readOnlyReasonFits, READ_ONLY_REASON_MESSAGE)
  .refine(({ currentRevision, published, draft }) => (draft ?? published)?.revision === currentRevision, "The newest revision is the draft, or the published one.")
  .refine(({ published, draft }) => published === null || draft === null || draft.revision > published.revision, "A draft is newer than the published revision.")
  .refine(({ title, published, draft }) => (draft ?? published)?.title === title, "The title is that of the newest revision.")
  .refine(
    ({ readOnlyReason, allowedActions: { edit, changeDetails, publish, restore, archive } }) =>
      readOnlyReason === null || !(edit || changeDetails || publish || restore || archive),
    "A read-only document allows no change.",
  )
  .refine(
    ({ readOnlyReason, allowedActions }) => !allowedActions.unarchive || readOnlyReason === DOCUMENT_READ_ONLY_REASONS.archived,
    "Only an archived document is unarchived.",
  )
  .refine(({ draft, allowedActions }) => !allowedActions.publish || /\S/.test(draft?.bodyMarkdown ?? ""), "There is nothing to publish.")
  .refine(({ published, allowedActions }) => !allowedActions.restore || (published?.version ?? 0) > 1, "There is no earlier version to restore.");

/** The document for everybody else: the current published version, and no right to change anything. */
const publishedReaderDetailSchema = z
  .strictObject({
    ...detailShape,
    access: z.literal("published"),
    published: documentPublicationSchema,
    allowedActions: z.strictObject({
      edit: z.literal(false),
      changeDetails: z.literal(false),
      publish: z.literal(false),
      restore: z.literal(false),
      archive: z.literal(false),
      unarchive: z.literal(false),
    }),
  })
  .refine(readOnlyReasonFits, READ_ONLY_REASON_MESSAGE);

export const documentDetailSchema = z.discriminatedUnion("access", [draftReaderDetailSchema, publishedReaderDetailSchema]);
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

/** `GET /api/v1/documents/:documentId`. */
export const documentDetailResponseSchema = z.strictObject({ ok: z.literal(true), document: documentDetailSchema });
export type DocumentDetailResponse = z.infer<typeof documentDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Versions and revisions
// ---------------------------------------------------------------------------

/** `GET /api/v1/documents/:documentId/versions/:version`: one published version, for every reader. */
export const documentVersionResponseSchema = z.discriminatedUnion("access", [
  z.strictObject({ ok: z.literal(true), access: z.literal("draft"), publication: documentDraftReaderPublicationSchema }),
  z.strictObject({ ok: z.literal(true), access: z.literal("published"), publication: documentPublicationSchema }),
]);
export type DocumentVersionResponse = z.infer<typeof documentVersionResponseSchema>;

/** One saved revision, and the version it was published as, if it was. */
const revisionItemShape = {
  ...revisionShape,
  publication: z.strictObject(publicationStampShape).refine(hasNeededNote, NOTE_MISSING_MESSAGE).nullable(),
};
export const documentRevisionItemSchema = z.strictObject(revisionItemShape);
export type DocumentRevisionItem = z.infer<typeof documentRevisionItemSchema>;
export const documentVersionItemSchema = z.strictObject(publicationShape).refine(hasNeededNote, NOTE_MISSING_MESSAGE);
export type DocumentVersionItem = z.infer<typeof documentVersionItemSchema>;

/**
 * `GET /api/v1/documents/:documentId/revisions` (`limit` and `cursor` are read
 * by the shared page request), newest first: every revision for a draft
 * reader, published versions only for others, whose order and cursor use the
 * version. A cursor of the other list is `422`.
 */
export const documentHistoryResponseSchema = z.discriminatedUnion("access", [
  z.strictObject({ ...pageSchema(documentRevisionItemSchema).shape, access: z.literal("draft") }),
  z.strictObject({ ...pageSchema(documentVersionItemSchema).shape, access: z.literal("published") }),
]);
export type DocumentHistoryResponse = z.infer<typeof documentHistoryResponseSchema>;

/** `GET /api/v1/documents/:documentId/revisions/:revision`: draft readers only; for others always the neutral `404`. */
export const documentRevisionResponseSchema = z.strictObject({
  ok: z.literal(true),
  revision: z.strictObject({ ...revisionItemShape, ...bodyShape }),
});
export type DocumentRevisionResponse = z.infer<typeof documentRevisionResponseSchema>;

// ---------------------------------------------------------------------------
// Commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

/** `POST /api/v1/documents`: revision 1 of a new document, whose owner is its creator. The text may be empty. */
export const documentCreateRequestSchema = z.strictObject({
  scope: resourceScopeSchema,
  parentDocumentId: resourceScopeIdSchema.nullable().optional(),
  title: titleSchema,
  bodyMarkdown: bodyMarkdownSchema,
});
export type DocumentCreateRequest = z.output<typeof documentCreateRequestSchema>;

/** Fields `PATCH /api/v1/documents/:documentId` can change; the title changes with a revision. */
export const DOCUMENT_EDITABLE_FIELDS = ["parentDocumentId", "ownerUserId", "reviewDueOn"] as const;

/** `PATCH /api/v1/documents/:documentId`: at least one field; `null` moves to the top level or clears the date. */
export const documentUpdateRequestSchema = z
  .strictObject({
    expectedVersion: expectedVersionSchema,
    parentDocumentId: resourceScopeIdSchema.nullable().optional(),
    ownerUserId: resourceScopeIdSchema.optional(),
    reviewDueOn: calendarDateSchema.nullable().optional(),
  })
  .refine((value) => DOCUMENT_EDITABLE_FIELDS.some((field) => value[field] !== undefined), "Change at least one field.");
export type DocumentUpdateRequest = z.output<typeof documentUpdateRequestSchema>;

/**
 * `POST /api/v1/documents/:documentId/revisions`. `baseRevision` is the
 * revision whose text the person edited; a newer one is `409` even with a
 * current `expectedVersion`, so nobody overwrites text they have not seen.
 */
export const documentSaveRequestSchema = z.strictObject({
  baseRevision: revisionNumberSchema,
  title: titleSchema,
  bodyMarkdown: bodyMarkdownSchema,
  expectedVersion: expectedVersionSchema,
});
export type DocumentSaveRequest = z.output<typeof documentSaveRequestSchema>;

/** `POST /api/v1/documents/:documentId/publish`: the revision on screen. The note is needed from version 2. */
export const documentPublishRequestSchema = z.strictObject({
  revision: revisionNumberSchema,
  changeNote: changeNoteSchema.optional(),
  expectedVersion: expectedVersionSchema,
});
export type DocumentPublishRequest = z.output<typeof documentPublishRequestSchema>;

/** `POST /api/v1/documents/:documentId/restore`: an earlier version becomes a new revision and a new version. */
export const documentRestoreRequestSchema = z.strictObject({
  publishedVersion: z.number("Choose a version.").int("Choose a version.").min(1, "Choose a version."),
  changeNote: changeNoteSchema,
  expectedVersion: expectedVersionSchema,
});
export type DocumentRestoreRequest = z.output<typeof documentRestoreRequestSchema>;

/** Body of `POST .../archive`, `POST .../unarchive`, `DELETE .../tasks/:taskId` and `DELETE .../attachments/:attachmentId`. */
export const documentVersionedRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type DocumentVersionedRequest = z.output<typeof documentVersionedRequestSchema>;

/** `POST /api/v1/documents/:documentId/tasks`: a task the caller sees. */
export const documentTaskLinkRequestSchema = z.strictObject({
  taskId: resourceScopeIdSchema,
  expectedVersion: expectedVersionSchema,
});
export type DocumentTaskLinkRequest = z.output<typeof documentTaskLinkRequestSchema>;

/** `POST /api/v1/documents/:documentId/attachments`: a revision of a live file the caller uploaded. */
export const documentAttachRequestSchema = z.strictObject({
  fileRevisionId: resourceScopeIdSchema,
  label: resourceScopeLine(DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH).optional(),
  expectedVersion: expectedVersionSchema,
});
export type DocumentAttachRequest = z.output<typeof documentAttachRequestSchema>;

/**
 * Every command except a removal: the document now, the version the command
 * committed and its mutation id, which is `null` when nothing had to change. A
 * replay by somebody who is no draft reader any more gets the second shape,
 * without a version of the working row.
 */
const draftReaderCommandShape = {
  ok: z.literal(true),
  document: draftReaderDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1).nullable(),
};
const publishedReaderCommandShape = {
  ok: z.literal(true),
  document: publishedReaderDetailSchema,
  mutationId: z.string().min(1).nullable(),
};
export const documentCommandResponseSchema = z.union([
  z.strictObject(draftReaderCommandShape),
  z.strictObject(publishedReaderCommandShape),
]);
export type DocumentCommandResponse = z.infer<typeof documentCommandResponseSchema>;

/**
 * Unarchive also says whether that write moved the document to the top level.
 * The document is read now, so on a replay it can stand below a parent again.
 */
export const documentUnarchiveResponseSchema = z.union([
  z.strictObject({ ...draftReaderCommandShape, movedToTopLevel: z.boolean() }),
  z.strictObject({ ...publishedReaderCommandShape, movedToTopLevel: z.boolean() }),
]);
export type DocumentUnarchiveResponse = z.infer<typeof documentUnarchiveResponseSchema>;

/** Removing a task link (`id` is the task) or an attachment, and its replay: nothing else. */
export const documentRemovalResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: z.string().min(1),
  status: z.literal("removed"),
});
export type DocumentRemovalResponse = z.infer<typeof documentRemovalResponseSchema>;
