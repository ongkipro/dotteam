import type { FieldErrors } from "@dotteam/shared/contracts/common";
import {
  documentOutlineQuerySchema,
  type DocumentDetailResponse,
  type DocumentHistoryResponse,
  type DocumentOutlineResponse,
  type DocumentRevisionResponse,
} from "@dotteam/shared/contracts/documents";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { CursorPosition } from "../src/lib/api/cursor";
import { readPageRequest } from "../src/lib/api/page-request";
import {
  DOCUMENT_HISTORY_LISTS,
  readDocument,
  readDocumentHistory,
  readDocumentOutline,
  readDocumentRevision,
  readDocumentVersion,
  type DocumentHistoryAccess,
} from "../src/lib/documents/document-read";
import {
  createDocument,
  saveDocument,
  updateDocument,
  type DocumentCommand,
  type DocumentCreateCommand,
  type DocumentOutcome,
} from "../src/lib/documents/document-write";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { unfinishedRoute, withModule, type ModuleRouteHandler } from "./module-gate";

// Document routes (`api.documents`, TASK-137, TASK-138), mounted at `/api/v1`
// after the member gate. Every handler is wrapped by
// `withModule("knowledge", ...)`; none calls `use()`. None is in
// `PAT_SCOPE_ROUTES`: a token gets `403` at the gate. Then each answers in the
// order of `KP-R2`: module `404`, request `422`, document or scope `404`. The
// statements of `src/lib/documents` decide what the actor reads, and each
// command is one guarded write. A route that still has `unfinishedRoute`
// answers the neutral `404`; its task replaces that handler here.

export const documentsApi = new Hono<WorkerEnv>();

export const DOCUMENTS_PATH = "/documents" as const;
export const DOCUMENT_PATH = "/documents/:documentId" as const;
export const DOCUMENT_VERSION_PATH = "/documents/:documentId/versions/:version" as const;
export const DOCUMENT_REVISIONS_PATH = "/documents/:documentId/revisions" as const;
export const DOCUMENT_REVISION_PATH = "/documents/:documentId/revisions/:revision" as const;
export const DOCUMENT_PUBLISH_PATH = "/documents/:documentId/publish" as const;
export const DOCUMENT_RESTORE_PATH = "/documents/:documentId/restore" as const;
export const DOCUMENT_ARCHIVE_PATH = "/documents/:documentId/archive" as const;
export const DOCUMENT_UNARCHIVE_PATH = "/documents/:documentId/unarchive" as const;
export const DOCUMENT_TASKS_PATH = "/documents/:documentId/tasks" as const;
export const DOCUMENT_TASK_PATH = "/documents/:documentId/tasks/:taskId" as const;
export const DOCUMENT_ATTACHMENTS_PATH = "/documents/:documentId/attachments" as const;
export const DOCUMENT_ATTACHMENT_PATH = "/documents/:documentId/attachments/:attachmentId" as const;

function invalidQuery(c: Context<WorkerEnv>, error: z.ZodError): Response {
  return apiError(c, "VALIDATION_FAILED", { fieldErrors: z.flattenError(error).fieldErrors as FieldErrors });
}

const actorIdOf = (c: Context<WorkerEnv>) => c.get("principal").user.id;
const documentIdOf = (c: Context<WorkerEnv>) => c.req.param("documentId") ?? "";

/** A version or revision number of the path; `null` for text that names none. */
function numberParam(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : null;
}

/** `GET /api/v1/documents?scopeType&teamId|projectId&archived=include`: the outline of one scope. */
documentsApi.get(
  DOCUMENTS_PATH,
  withModule("knowledge", async (c) => {
    const parsed = documentOutlineQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return invalidQuery(c, parsed.error);
    }
    const items = await readDocumentOutline(c.env.DB, actorIdOf(c), parsed.data);
    if (items === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: DocumentOutlineResponse = { ok: true, items };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/documents/:documentId`: with the draft for draft readers, the published version for others. */
documentsApi.get(
  DOCUMENT_PATH,
  withModule("knowledge", async (c) => {
    const document = await readDocument(c.env.DB, actorIdOf(c), documentIdOf(c));
    if (document === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: DocumentDetailResponse = { ok: true, document };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/documents/:documentId/versions/:version`: one published version, for every reader. */
documentsApi.get(
  DOCUMENT_VERSION_PATH,
  withModule("knowledge", async (c) => {
    const version = numberParam(c.req.param("version"));
    const found = version === null ? null : await readDocumentVersion(c.env.DB, actorIdOf(c), documentIdOf(c), version);
    return found === null ? apiError(c, "NOT_FOUND") : c.json(found, 200);
  }),
);

/** `GET /api/v1/documents/:documentId/revisions/:revision`: draft readers only; the same `404` for everybody else. */
documentsApi.get(
  DOCUMENT_REVISION_PATH,
  withModule("knowledge", async (c) => {
    const number = numberParam(c.req.param("revision"));
    const revision = number === null ? null : await readDocumentRevision(c.env.DB, actorIdOf(c), documentIdOf(c), number);
    if (revision === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: DocumentRevisionResponse = { ok: true, revision };
    return c.json(body, 200);
  }),
);

/** The number a history cursor ends at; one is only ever signed with it. */
function numberBefore(after: CursorPosition | null): number | null {
  if (after === null) {
    return null;
  }
  if (typeof after.sortValue !== "number") {
    throw new Error("document history cursor without a number");
  }
  return after.sortValue;
}

/**
 * `GET /api/v1/documents/:documentId/revisions?cursor&limit`: every revision
 * for a draft reader, the published versions for others. A cursor belongs to
 * one of the two lists, and which one the actor has is known only from the
 * read: a cursor of neither is `422` at once, one of the other list after it.
 */
documentsApi.get(
  DOCUMENT_REVISIONS_PATH,
  withModule("knowledge", async (c) => {
    const { limit, cursor, ...others } = c.req.query();
    const parsed = z.strictObject({}).safeParse(others);
    if (!parsed.success) {
      return invalidQuery(c, parsed.error);
    }
    const actorId = actorIdOf(c);
    const documentId = documentIdOf(c);
    const requestOf = (access: DocumentHistoryAccess) =>
      readPageRequest(c.env.BETTER_AUTH_SECRET, { limit, cursor }, { actorId, filters: { documentId }, ...DOCUMENT_HISTORY_LISTS[access] });
    const requests = { draft: await requestOf("draft"), published: await requestOf("published") };
    const refused = (request: Extract<typeof requests.draft, { ok: false }>) =>
      request.code === "VALIDATION_FAILED" ? apiError(c, request.code, { fieldErrors: request.fieldErrors }) : apiError(c, request.code);
    if (!requests.draft.ok && !requests.published.ok) {
      return refused(requests.draft);
    }
    // The list whose cursor does not fit is read from its start and never returned.
    const pageOf = (request: typeof requests.draft) =>
      request.ok ? { before: numberBefore(request.page.after), fetchLimit: request.page.fetchLimit } : { before: null, fetchLimit: 1 };
    const history = await readDocumentHistory(c.env.DB, actorId, documentId, {
      draft: pageOf(requests.draft),
      published: pageOf(requests.published),
    });
    if (history === null) {
      return apiError(c, "NOT_FOUND");
    }
    const request = requests[history.access];
    if (!request.ok) {
      return refused(request);
    }
    const { page } = request;
    const body: DocumentHistoryResponse =
      history.access === "draft"
        ? { ...(await page.toPage(history.rows, ({ revision }) => ({ sortValue: revision, id: documentId }))), access: "draft" }
        : { ...(await page.toPage(history.rows, ({ version }) => ({ sortValue: version, id: documentId }))), access: "published" };
    return c.json(body, 200);
  }),
);

async function commandOf(c: Context<WorkerEnv>): Promise<DocumentCreateCommand> {
  return {
    actorId: actorIdOf(c),
    transport: "web",
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  };
}

function commandResponse(c: Context<WorkerEnv>, outcome: DocumentOutcome, status: 200 | 201): Response {
  if (outcome.ok) {
    return c.json(outcome, status);
  }
  switch (outcome.code) {
    case "VALIDATION_FAILED":
      return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
    case "TRANSITION_REJECTED":
      return apiError(c, outcome.code, { reason: outcome.reason });
    default:
      return apiError(c, outcome.code);
  }
}

const documentCommand = (run: (d1: D1Database, command: DocumentCommand) => Promise<DocumentOutcome>): ModuleRouteHandler =>
  withModule("knowledge", async (c) =>
    commandResponse(c, await run(c.env.DB, { ...(await commandOf(c)), documentId: documentIdOf(c) }), 200),
  );

/** `POST /api/v1/documents` with `{ scope, parentDocumentId?, title, bodyMarkdown }`: `201`, also for a replay. */
documentsApi.post(
  DOCUMENTS_PATH,
  withModule("knowledge", async (c) => commandResponse(c, await createDocument(c.env.DB, await commandOf(c)), 201)),
);

/** `PATCH /api/v1/documents/:documentId` with `{ parentDocumentId?, ownerUserId?, reviewDueOn?, expectedVersion }`. */
documentsApi.patch(DOCUMENT_PATH, documentCommand(updateDocument));

/** `POST /api/v1/documents/:documentId/revisions` with `{ baseRevision, title, bodyMarkdown, expectedVersion }`. */
documentsApi.post(DOCUMENT_REVISIONS_PATH, documentCommand(saveDocument));

documentsApi.post(DOCUMENT_PUBLISH_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_RESTORE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_ARCHIVE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_UNARCHIVE_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_TASKS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.delete(DOCUMENT_TASK_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.post(DOCUMENT_ATTACHMENTS_PATH, withModule("knowledge", unfinishedRoute));
documentsApi.delete(DOCUMENT_ATTACHMENT_PATH, withModule("knowledge", unfinishedRoute));
