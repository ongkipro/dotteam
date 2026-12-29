import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  DOCUMENT_DEPTH_MAX,
  DOCUMENT_REJECTION_REASONS,
  documentCreateRequestSchema,
  documentSaveRequestSchema,
  documentUpdateRequestSchema,
  type DocumentCommandResponse,
  type DocumentDetail,
  type DocumentRejectionReason,
} from "@dotteam/shared/contracts/documents";
import { RESOURCE_SCOPE_ID_MAX_LENGTH, type ResourceScope } from "@dotteam/shared/contracts/resource-scope";
import type { GuardedChildStatement, GuardedMutationChanges } from "../../db/guarded-columns";
import type { MutationTransport } from "../../db/guarded-mutation-batch";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import {
  prepareGuardedMutation,
  runGuardedCreate,
  type GuardedMutationFailure,
  type GuardedMutationSuccess,
} from "../guarded-mutation";
import { fieldError, parseCommandRequest } from "../updates/update-request";
import { readDocument } from "./document-read";

// Document commands (TASK-138, `api.documents`, AC-INT-04, AC-INT-03, DEC-040
// to DEC-042, `KP-R1`, `KP-R2`): create, save a revision, and change place,
// owner or review date. After the request shape (422) every check is the
// guard's, in the order of `KP-R2` and again inside the write: access (404),
// right (403), the stored receipt, version and base revision (409), state and
// limit (422), references (422). The answer is the document as the actor reads
// it after the write, so a replay never returns what they may no longer read.
// No typed text reaches audit, outbox or receipt; the guard sees to that.

export const DOCUMENT_OPERATIONS = {
  created: "document.created",
  updated: "document.updated",
  saved: "document.saved",
} as const;

/** One text for a hidden and an absent scope. */
export const DOCUMENT_SCOPE_MESSAGE = "Choose a project or team you can open, or the whole company.";
export const DOCUMENT_PLACE_MESSAGE = `Choose an open document of the same place that is not below this one. Documents go ${DOCUMENT_DEPTH_MAX} levels deep.`;
export const DOCUMENT_OWNER_MESSAGE = "Choose an active person who can open this document's place.";

export interface DocumentCreateCommand {
  actorId: string;
  transport: MutationTransport;
  /** Raw `Idempotency-Key` header; `undefined` when absent. */
  idempotencyKey: string | undefined;
  /** Raw request body text. */
  bodyText: string;
}

export interface DocumentCommand extends DocumentCreateCommand {
  /** The document id of the path. */
  documentId: string;
}

export type DocumentRefusal =
  | { ok: false; code: "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" }
  | { ok: false; code: "VALIDATION_FAILED"; fieldErrors: FieldErrors }
  | { ok: false; code: "IDEMPOTENCY_CONFLICT"; reason: "PAYLOAD_MISMATCH" | "REPLAY_WINDOW_EXPIRED" }
  | { ok: false; code: "TRANSITION_REJECTED"; reason: DocumentRejectionReason };

export type DocumentOutcome = DocumentCommandResponse | DocumentRefusal;

const invalid = (field: string, message: string): DocumentRefusal => ({
  ok: false,
  code: "VALIDATION_FAILED",
  fieldErrors: fieldError(field, message),
});
const rejected = (reason: keyof typeof DOCUMENT_REJECTION_REASONS): DocumentRefusal => ({
  ok: false,
  code: "TRANSITION_REJECTED",
  reason: DOCUMENT_REJECTION_REASONS[reason],
});
const HIDDEN_SCOPE = invalid("scope", DOCUMENT_SCOPE_MESSAGE);

/** An id of more UTF-16 units than any stored one passes the schema, which counts code points, and names no row. */
function tooLongId(failure: Extract<GuardedMutationFailure, { code: "VALIDATION_FAILED" }>): DocumentRefusal {
  const names = (part: string) => failure.fieldErrors.some(({ field }) => field.includes(part));
  if (names("project_id") || names("team_id")) {
    return HIDDEN_SCOPE;
  }
  if (names("parent_document_id")) {
    return invalid("parentDocumentId", DOCUMENT_PLACE_MESSAGE);
  }
  if (names("owner_user_id")) {
    return invalid("ownerUserId", DOCUMENT_OWNER_MESSAGE);
  }
  throw new Error(`document command got unexpected field errors: ${failure.fieldErrors.map(({ field }) => field).join(", ")}`);
}

/** The answer of `KP-R2` to a refused document write. */
function refusalOf(failure: GuardedMutationFailure): DocumentRefusal {
  switch (failure.code) {
    case "FORBIDDEN":
    case "NOT_FOUND":
    case "VERSION_CONFLICT":
      return { ok: false, code: failure.code };
    case "IDEMPOTENCY_CONFLICT":
      return {
        ok: false,
        code: failure.code,
        reason: failure.reason === "payload_mismatch" ? "PAYLOAD_MISMATCH" : "REPLAY_WINDOW_EXPIRED",
      };
    case "VALIDATION_FAILED":
      return tooLongId(failure);
    case "PRECONDITION_FAILED":
      switch (failure.condition) {
        case "actor_reads_document":
          return { ok: false, code: "NOT_FOUND" };
        case "actor_reads_scope":
          return HIDDEN_SCOPE;
        case "actor_leads_scope":
        case "actor_edits_document":
          return { ok: false, code: "FORBIDDEN" };
        case "document_base_revision_matches":
          return { ok: false, code: "VERSION_CONFLICT" };
        case "scope_open":
          return rejected("projectClosed");
        case "not_archived":
          return rejected("archived");
        case "below_document_limit":
          return rejected("limitReached");
        case "scope_members_eligible":
          return invalid("ownerUserId", DOCUMENT_OWNER_MESSAGE);
        case "document_place_valid":
          return invalid("parentDocumentId", DOCUMENT_PLACE_MESSAGE);
        default:
          throw new Error(`document command got unexpected root condition ${failure.condition}`);
      }
  }
}

/** The document now, with the committed version for a draft reader only. */
function answerOf(document: DocumentDetail, { result }: GuardedMutationSuccess): DocumentCommandResponse {
  const { mutationId, version } = result;
  return document.access === "draft" ? { ok: true, document, version, mutationId } : { ok: true, document, mutationId };
}

function scopeColumnsOf(scope: ResourceScope) {
  switch (scope.scopeType) {
    case "project":
      return { scope_type: scope.scopeType, project_id: scope.projectId };
    case "team":
      return { scope_type: scope.scopeType, team_id: scope.teamId };
    case "organization":
      return { scope_type: scope.scopeType };
  }
}

const revisionChild = (revision: number, title: string, bodyMarkdown: string) =>
  ({
    kind: "insert",
    table: "document_revision",
    values: { revision, title, body_markdown: bodyMarkdown, restored_from_version: null },
  }) as const satisfies GuardedChildStatement<"document">;

/** `POST /api/v1/documents`: a new document with revision 1; its creator is the document owner. */
export async function createDocument(d1: D1Database, command: DocumentCreateCommand): Promise<DocumentOutcome> {
  const parsed = parseCommandRequest(command, documentCreateRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { actorId, transport } = command;
  const { scope, parentDocumentId = null, title, bodyMarkdown } = parsed.request;
  const result = await runGuardedCreate(d1, {
    actorId,
    transport,
    idempotencyKey: parsed.idempotencyKey,
    operation: DOCUMENT_OPERATIONS.created,
    resourceTable: "document",
    values: {
      ...scopeColumnsOf(scope),
      parent_document_id: parentDocumentId,
      title,
      title_normalized: normalizeName(title),
    },
    children: [revisionChild(1, title, bodyMarkdown)],
    rootConditions: [
      { kind: "actor_reads_scope" },
      ...(scope.scopeType === "organization" ? [{ kind: "actor_leads_scope" } as const] : []),
      { kind: "scope_open" },
      { kind: "below_document_limit" },
      { kind: "document_place_valid" },
    ],
    requestPayload: parsed.request,
  });
  if (!result.ok) {
    return refusalOf(result);
  }
  const document = await readDocument(d1, actorId, result.result.resourceId);
  return document === null ? HIDDEN_SCOPE : answerOf(document, result);
}

type DraftReaderDocument = Extract<DocumentDetail, { access: "draft" }>;

interface DocumentChange {
  operation: string;
  idempotencyKey: string;
  /** The parsed request; the receipt binds it. */
  request: { expectedVersion: number };
  changes: GuardedMutationChanges<"document">;
  children?: readonly GuardedChildStatement<"document">[];
  /** Beside `actor_reads_document`, `scope_open` and `not_archived`. */
  rootConditions: readonly GuardedRootCondition[];
  /** The document already is what the request asks for, so nothing is written. */
  isDone: (document: DraftReaderDocument) => boolean;
}

async function changeDocument(d1: D1Database, command: DocumentCommand, change: DocumentChange): Promise<DocumentOutcome> {
  const { actorId, transport, documentId } = command;
  if (documentId.length === 0 || documentId.length > RESOURCE_SCOPE_ID_MAX_LENGTH) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { expectedVersion } = change.request;
  const prepared = await prepareGuardedMutation(d1, {
    actorId,
    transport,
    idempotencyKey: change.idempotencyKey,
    operation: change.operation,
    resourceTable: "document",
    resourceId: documentId,
    expectedVersion,
    changes: change.changes,
    children: change.children,
    rootConditions: [
      { kind: "actor_reads_document" },
      { kind: "scope_open" },
      { kind: "not_archived" },
      ...change.rootConditions,
    ],
    requestPayload: change.request,
  });
  if (prepared.status === "ready") {
    // Every condition held. Any other version is left to the guard, which refuses it.
    const current = await readDocument(d1, actorId, documentId);
    if (current?.access === "draft" && current.version === expectedVersion && change.isDone(current)) {
      return { ok: true, document: current, version: current.version, mutationId: null };
    }
  }
  const result = prepared.status === "resolved" ? prepared.result : await prepared.commit();
  if (!result.ok) {
    return refusalOf(result);
  }
  const document = await readDocument(d1, actorId, documentId);
  return document === null ? { ok: false, code: "NOT_FOUND" } : answerOf(document, result);
}

/** `POST /api/v1/documents/:documentId/revisions`: the next revision, on top of the one the person edited. */
export async function saveDocument(d1: D1Database, command: DocumentCommand): Promise<DocumentOutcome> {
  const parsed = parseCommandRequest(command, documentSaveRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { idempotencyKey, request } = parsed;
  const { baseRevision, title, bodyMarkdown } = request;
  // The guard refuses any base but the newest revision, so this number is the next one or is never written;
  // it stays a safe integer, so that the largest base is refused in the same order as any other wrong one.
  const revision = Math.min(baseRevision + 1, Number.MAX_SAFE_INTEGER);
  return changeDocument(d1, command, {
    operation: DOCUMENT_OPERATIONS.saved,
    idempotencyKey,
    request,
    changes: { title, title_normalized: normalizeName(title), current_revision: revision },
    children: [revisionChild(revision, title, bodyMarkdown)],
    rootConditions: [{ kind: "actor_edits_document" }, { kind: "document_base_revision_matches", baseRevision }],
    isDone: (document) =>
      document.currentRevision === baseRevision &&
      document.title === title &&
      (document.draft ?? document.published)?.bodyMarkdown === bodyMarkdown,
  });
}

/** `PATCH /api/v1/documents/:documentId`: place, owner and review date; the title changes with a revision. */
export async function updateDocument(d1: D1Database, command: DocumentCommand): Promise<DocumentOutcome> {
  const parsed = parseCommandRequest(command, documentUpdateRequestSchema);
  if (!parsed.ok) {
    return { ok: false, code: "VALIDATION_FAILED", fieldErrors: parsed.fieldErrors };
  }
  const { idempotencyKey, request } = parsed;
  const { parentDocumentId, ownerUserId, reviewDueOn } = request;
  return changeDocument(d1, command, {
    operation: DOCUMENT_OPERATIONS.updated,
    idempotencyKey,
    request,
    changes: {
      ...(parentDocumentId === undefined ? {} : { parent_document_id: parentDocumentId }),
      ...(ownerUserId === undefined ? {} : { owner_user_id: ownerUserId }),
      ...(reviewDueOn === undefined ? {} : { review_due_on: reviewDueOn }),
    },
    rootConditions: [
      { kind: "actor_leads_scope" },
      ...(ownerUserId === undefined ? [] : [{ kind: "scope_members_eligible", userIds: [ownerUserId] } as const]),
      ...(parentDocumentId === undefined ? [] : [{ kind: "document_place_valid" } as const]),
    ],
    isDone: (document) =>
      (parentDocumentId === undefined || (document.parent?.id ?? null) === parentDocumentId) &&
      (ownerUserId === undefined || document.owner.id === ownerUserId) &&
      (reviewDueOn === undefined || document.reviewDueOn === reviewDueOn),
  });
}
