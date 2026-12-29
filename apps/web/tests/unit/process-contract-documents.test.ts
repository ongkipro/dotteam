import * as contract from "@dotteam/shared/contracts/documents";
import { describe, expect, it } from "vitest";
import * as f from "../helpers/process-contract-fixture";

// TASK-195: documents. Draft readers and other readers get two shapes; the
// second one holds nothing that a draft moves (`KP-R1`).

const VERSION = { expectedVersion: 1 };
const detail = (value: object) => f.accepts(contract.documentDetailSchema, value);
const act = (allowed: object) => ({ allowedActions: { ...f.NO_DOCUMENT_ACTIONS, ...allowed } });
const ACTIONS = Object.keys(f.NO_DOCUMENT_ACTIONS);

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(contract.DOCUMENT_ACCESS).toEqual(["draft", "published"]);
    expect(contract.DOCUMENT_EDITABLE_FIELDS).toEqual(["parentDocumentId", "ownerUserId", "reviewDueOn"]);
    const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
    expect(limits).toEqual({
      DOCUMENT_TITLE_MAX_LENGTH: 120,
      DOCUMENT_BODY_MAX_LENGTH: 50_000,
      DOCUMENT_CHANGE_NOTE_MAX_LENGTH: 500,
      DOCUMENT_ATTACHMENT_LABEL_MAX_LENGTH: 120,
      DOCUMENT_SEARCH_TEXT_MAX_LENGTH: 80_000,
      DOCUMENT_SEARCH_SOURCE_MAX_LENGTH: 20_000,
      DOCUMENT_EXCERPT_MAX_LENGTH: 300,
      DOCUMENT_DEPTH_MAX: 4,
      DOCUMENTS_PER_SCOPE_MAX: 500,
      DOCUMENT_TASKS_MAX: 50,
      DOCUMENT_ATTACHMENTS_MAX: 20,
    });
    expect(contract.DOCUMENT_READ_ONLY_REASONS).toEqual({ projectClosed: "PROJECT_CLOSED", archived: "DOCUMENT_ARCHIVED" });
    expect(contract.DOCUMENT_REJECTION_REASONS).toEqual({
      projectClosed: "PROJECT_CLOSED",
      archived: "DOCUMENT_ARCHIVED",
      notArchived: "DOCUMENT_NOT_ARCHIVED",
      nothingToPublish: "NOTHING_TO_PUBLISH",
      hasChildren: "DOCUMENT_HAS_CHILDREN",
      limitReached: "DOCUMENT_LIMIT_REACHED",
    });
  });
});

describe("answers for people who may not read drafts", () => {
  /** What a draft moves, and where a reader could find it. */
  const LEAKS: [string, object][] = [
    ["a version of the working row", { version: 3 }],
    ["a time of the working row", { updatedAt: f.AT }],
    ["the working title", { title: "Handbook 2" }],
    ["the current revision", { currentRevision: 2 }],
    ["a draft", { draft: f.draft }],
    ["an empty draft", { draft: null }],
    ["unpublished changes", { unpublishedChanges: true }],
    ["the revision of the published version", { published: { ...f.publication, revision: 1 } }],
    ["the author of the published revision", { published: { ...f.publication, savedBy: f.other } }],
  ];
  it.each(LEAKS)("hold no %s in a detail", (_, leak) => {
    expect(detail(f.publishedReaderDocument)).toBe(true);
    expect(detail({ ...f.publishedReaderDocument, ...leak })).toBe(false);
  });

  it("exist only for a published document and allow no change", () => {
    expect(detail({ ...f.publishedReaderDocument, published: null })).toBe(false);
    for (const action of ACTIONS) expect(detail({ ...f.publishedReaderDocument, ...act({ [action]: true }) }), action).toBe(false);
  });

  it("hold no trace of a draft in the outline", () => {
    const node = (change: object) => f.accepts(contract.documentNodeSchema, { ...f.publishedNode, ...change });
    expect(node({})).toBe(true);
    for (const leak of [{ version: 3 }, { updatedAt: f.AT }, { unpublishedChanges: false }, { published: { ...f.publishedNode.published, revision: 1 } }, { published: null }]) {
      expect(node(leak), JSON.stringify(leak)).toBe(false);
    }
  });

  it("list and read published versions without a revision number", () => {
    const { bodyMarkdown, ...item } = f.publication;
    const history = (access: string, entry: object) =>
      f.accepts(contract.documentHistoryResponseSchema, { ok: true, access, items: [entry], nextCursor: null });
    const revision = { revision: 2, title: "Handbook 2", savedBy: f.other, savedAt: f.AT, publication: null };
    expect(history("published", item)).toBe(true);
    expect(history("published", { ...item, revision: 1 })).toBe(false);
    expect(history("published", revision)).toBe(false);
    expect(history("draft", revision)).toBe(true);
    expect(history("draft", item)).toBe(false);
    const version = (access: string, publication: object) =>
      f.accepts(contract.documentVersionResponseSchema, { ok: true, access, publication });
    expect(version("published", { ...item, bodyMarkdown })).toBe(true);
    expect(version("published", f.draftReaderPublication)).toBe(false);
    expect(version("draft", f.draftReaderPublication)).toBe(true);
    expect(version("draft", f.publication)).toBe(false);
  });

  it("hold no version of the working row after a command, archive included", () => {
    const answer = { ok: true, document: f.publishedReaderDocument, mutationId: "mutation-1" };
    expect(f.accepts(contract.documentCommandResponseSchema, answer)).toBe(true);
    expect(f.accepts(contract.documentCommandResponseSchema, { ...answer, version: 3 })).toBe(false);
    const unarchived = { ...answer, movedToTopLevel: false };
    expect(f.accepts(contract.documentUnarchiveResponseSchema, unarchived)).toBe(true);
    expect(f.accepts(contract.documentUnarchiveResponseSchema, { ...unarchived, version: 3 })).toBe(false);
    expect(f.accepts(contract.documentCommandResponseSchema, { ...answer, document: f.draftReaderDocument })).toBe(false);
    for (const mutationId of ["mutation-1", null]) {
      const forDraftReader = { ok: true, document: f.draftReaderDocument, version: 3, mutationId };
      expect(f.accepts(contract.documentCommandResponseSchema, forDraftReader)).toBe(true);
      expect(f.accepts(contract.documentUnarchiveResponseSchema, { ...forDraftReader, movedToTopLevel: true })).toBe(true);
    }
  });
});

describe("state of a document for a draft reader", () => {
  const base = f.draftReaderDocument;
  /** Version 1 is published and there is no newer revision. */
  const settled = { ...base, title: "Handbook", currentRevision: 1, draft: null, ...act({ edit: true }) };
  const neverPublished = { ...base, title: "Handbook 2", published: null };

  it("accepts a document with a draft, without one and never published", () => {
    for (const value of [base, settled, neverPublished]) expect(contract.documentDetailSchema.safeParse(value).error).toBeUndefined();
  });

  it.each<[string, object]>([
    ["neither text", { ...base, published: null, draft: null }],
    ["a newest revision that is not the draft", { ...base, currentRevision: 1 }],
    ["a newest revision that is not published", { ...settled, currentRevision: 2 }],
    ["a draft as old as the published revision", { ...base, currentRevision: 1, draft: { ...f.draft, revision: 1 } }],
    ["the title of an older revision", { ...base, title: "Handbook" }],
    ["a version without a note after the first", { ...base, published: { ...f.draftReaderPublication, version: 2 } }],
  ])("refuses %s", (_, value) => {
    expect(detail(value)).toBe(false);
  });

  const second = { ...f.draftReaderPublication, version: 2, changeNote: "Shorter" };
  const restorable = { ...base, published: second };
  const archived = { archivedAt: f.AT, readOnlyReason: "DOCUMENT_ARCHIVED" };
  const closed = { scope: f.projectScope, readOnlyReason: "PROJECT_CLOSED" };
  it.each<[string, object, string[]]>([
    ["with a draft and two versions", restorable, ["edit", "changeDetails", "publish", "restore", "archive"]],
    ["with one version", base, ["edit", "changeDetails", "publish", "archive"]],
    ["without a newer revision", settled, ["edit", "changeDetails", "archive"]],
    ["with a blank draft", { ...base, draft: { ...f.draft, bodyMarkdown: " \n\t" } }, ["edit", "changeDetails", "archive"]],
    ["that is archived", { ...restorable, ...archived }, ["unarchive"]],
    ["in a closed project", { ...restorable, ...closed }, []],
    ["that is archived in a closed project", { ...restorable, ...closed, archivedAt: f.AT }, []],
  ])("offers for a document %s only the actions it can take", (_, value, possible) => {
    expect(detail({ ...value, ...act({}) })).toBe(true);
    for (const action of ACTIONS) expect(detail({ ...value, ...act({ [action]: true }) }), action).toBe(possible.includes(action));
  });

  it.each([
    ["a draft reader", { ...base, ...act({}) }],
    ["another reader", f.publishedReaderDocument],
  ])("gives %s a read-only reason that fits the record", (_, value) => {
    const state = (archivedAt: string | null, readOnlyReason: string | null, scope: object) => detail({ ...value, archivedAt, readOnlyReason, scope });
    expect(state(null, null, f.projectScope)).toBe(true);
    expect(state(f.AT, "DOCUMENT_ARCHIVED", f.teamScope)).toBe(true);
    expect(state(null, "PROJECT_CLOSED", f.projectScope)).toBe(true);
    expect(state(f.AT, null, f.teamScope)).toBe(false);
    expect(state(null, "DOCUMENT_ARCHIVED", f.teamScope)).toBe(false);
    expect(state(null, "PROJECT_CLOSED", f.teamScope)).toBe(false);
    expect(state(null, "PROJECT_CLOSED", f.organizationScope)).toBe(false);
    expect(state(null, "NOTHING_TO_PUBLISH", f.teamScope)).toBe(false);
  });

  it("always has unpublished changes in the outline while nothing is published", () => {
    const node = (change: object) => f.accepts(contract.documentNodeSchema, { ...f.draftNode, ...change });
    expect(node({ published: null })).toBe(true);
    expect(node({ published: null, unpublishedChanges: false })).toBe(false);
    expect(node({ unpublishedChanges: false })).toBe(true);
  });

  it("lists at most 50 tasks and 20 attachments", () => {
    const times = (count: number, item: object) => Array.from({ length: count }, () => item);
    const [task, attachment] = [base.linkedTasks[0]!, base.attachments[0]!];
    expect(detail({ ...base, linkedTasks: times(50, task), attachments: times(20, attachment) })).toBe(true);
    expect(detail({ ...base, linkedTasks: times(51, task) })).toBe(false);
    expect(detail({ ...base, attachments: times(21, attachment) })).toBe(false);
  });
});

describe("notes of versions", () => {
  it.each([
    ["publication", contract.documentPublicationSchema, f.publication],
    ["draft reader publication", contract.documentDraftReaderPublicationSchema, f.draftReaderPublication],
  ] as const)("are missing only on version 1 of a %s", (_, schema, value) => {
    expect(f.accepts(schema, { ...value, version: 1, changeNote: "First" })).toBe(true);
    expect(f.accepts(schema, { ...value, version: 2, changeNote: null })).toBe(false);
    expect(f.accepts(schema, { ...value, version: 2, changeNote: "" })).toBe(false);
  });

  it("are missing only on version 1 in the history", () => {
    const { version, title, changeNote, publishedBy, publishedAt } = f.publication;
    const stamp = { version, changeNote, publishedBy, publishedAt };
    const item = { ...stamp, title };
    const revision = { revision: 1, title: "Handbook", savedBy: f.person, savedAt: f.AT };
    expect(f.accepts(contract.documentVersionItemSchema, { ...item, version: 2 })).toBe(false);
    expect(f.accepts(contract.documentRevisionItemSchema, { ...revision, publication: stamp })).toBe(true);
    expect(f.accepts(contract.documentRevisionItemSchema, { ...revision, publication: { ...stamp, version: 2 } })).toBe(false);
  });
});

describe("requests", () => {
  it("restore only with a note", () => {
    const restore = { publishedVersion: 1, ...VERSION };
    expect(f.issuePaths(contract.documentRestoreRequestSchema, restore)).toEqual({ changeNote: ["Say what changed."] });
    expect(f.issuePaths(contract.documentRestoreRequestSchema, { ...restore, changeNote: "  " })).toEqual({ changeNote: ["Say what changed."] });
  });

  it.each([0, -1, 1.5, "1", null, undefined])("take no revision or version number %j", (number) => {
    const save = { baseRevision: number, title: "Handbook", bodyMarkdown: "", ...VERSION };
    expect(f.issuePaths(contract.documentSaveRequestSchema, save)).toHaveProperty("baseRevision");
    expect(f.issuePaths(contract.documentPublishRequestSchema, { revision: number, ...VERSION })).toHaveProperty("revision");
    expect(f.issuePaths(contract.documentRestoreRequestSchema, { publishedVersion: number, changeNote: "Back", ...VERSION })).toHaveProperty("publishedVersion");
  });

  it("take a real calendar day as review date and no other archive filter than include", () => {
    expect(f.issuePaths(contract.documentUpdateRequestSchema, { reviewDueOn: "2027-02-30", ...VERSION })).toHaveProperty("reviewDueOn");
    for (const archived of ["only", "true", ""]) {
      expect(f.issuePaths(contract.documentOutlineQuerySchema, { scopeType: "organization", archived })).toHaveProperty("archived");
    }
  });

  it("never clear the owner and never change the scope or title of a document in place", () => {
    for (const change of [{ ownerUserId: null }, { title: "Handbook" }, { scope: { scopeType: "organization" } }]) {
      expect(f.accepts(contract.documentUpdateRequestSchema, { reviewDueOn: null, ...change, ...VERSION }), JSON.stringify(change)).toBe(false);
    }
  });

  it.each([
    ["moved below a parent", { parent: { id: "document-0", title: "Root" } }],
    ["archived again", { archivedAt: f.AT, readOnlyReason: "DOCUMENT_ARCHIVED", ...act({ unarchive: true }) }],
  ])("replay an unarchive with the document as it is now, %s", (_, later) => {
    const document = { ...f.draftReaderDocument, ...later, version: 5 };
    const answer = { ok: true, document, version: 4, mutationId: "mutation-1", movedToTopLevel: true };
    expect(contract.documentUnarchiveResponseSchema.safeParse(answer).error).toBeUndefined();
  });
});
