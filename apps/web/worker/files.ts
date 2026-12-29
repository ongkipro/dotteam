import type { Context } from "hono";
import { findDownloadableRevision } from "../src/db/file-store";
import {
  tombstoneFileReference,
  uploadFileRevision,
  type FileUploadResult,
} from "../src/lib/files/file-upload";
import { apiError, logFailure, requestIdOf } from "./api-error";
import type { WorkerEnv } from "./auth";

// Private file routes (TASK-009). Uploads and tombstones live under the gated
// `/api/v1/*`; downloads stream through `/files/*` behind the same session +
// active-member gate, and each request re-reads D1 for the allowed revision.
// TASK-058 scopes that read: one statement serves a live attachment only to
// its creator, the `owner` or a member who sees a project where it is task
// evidence, reads a document it is attached to or reads a run it is proof of
// (TASK-201); any other caller gets the same `404` as an unknown id.
// There is no public R2 URL and no raw object-key parameter. Uploads,
// replacements and tombstones need an `Idempotency-Key` header and write an
// audit event plus a receipt with the change (TASK-042); a replay answers
// exactly like the original request. Downloads are not audited.

export const API_FILES_PATH = "/api/v1/files" as const;
export const API_FILE_REVISIONS_PATH = "/api/v1/files/:fileId/revisions" as const;
export const API_FILE_PATH = "/api/v1/files/:fileId" as const;
export const FILE_DOWNLOAD_PATH = "/files/:fileId" as const;
export const FILE_REVISION_DOWNLOAD_PATH = "/files/:fileId/revisions/:revisionId" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/**
 * `attachment` disposition with an ASCII fallback and an RFC 5987/6266
 * `filename*`, so the browser always downloads and never renders inline.
 */
export function attachmentContentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function uploadResponse(c: Context<WorkerEnv>, result: FileUploadResult): Response {
  if (result.ok) {
    return c.json(
      { ok: true, file: { id: result.fileId }, revision: result.revision },
      201,
    );
  }
  return result.code === "VALIDATION_FAILED" || result.code === "IDEMPOTENCY_CONFLICT"
    ? apiError(c, result.code, { reason: result.reason })
    : apiError(c, result.code);
}

async function handleUpload(c: Context<WorkerEnv>, fileId: string | undefined): Promise<Response> {
  try {
    const result = await uploadFileRevision(c.env, {
      userId: c.get("principal").user.id,
      transport: "web",
      idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
      fileId,
      filename: c.req.query("filename"),
      contentLength: c.req.header("content-length") ?? null,
      body: c.req.raw.body,
    });
    return uploadResponse(c, result);
  } catch (error) {
    logFailure(c, "file upload failed closed", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
}

/** `POST /api/v1/files?filename=…`: raw body, exact `Content-Length` and `Idempotency-Key` required. */
export function handleCreateFile(c: Context<WorkerEnv>): Promise<Response> {
  return handleUpload(c, undefined);
}

/** `POST /api/v1/files/:fileId/revisions?filename=…`: adds a replacing revision. */
export function handleReplaceFile(c: Context<WorkerEnv>): Promise<Response> {
  return handleUpload(c, c.req.param("fileId") ?? "");
}

/**
 * `DELETE /api/v1/files/:fileId` with an `Idempotency-Key` header: tombstones the attachment reference;
 * `422 TRANSITION_REJECTED` `file_published` while a client link can serve it (TASK-100),
 * `file_in_use` while run proof or a published document uses it (TASK-201).
 */
export async function handleTombstoneFile(c: Context<WorkerEnv>): Promise<Response> {
  try {
    const result = await tombstoneFileReference(c.env.DB, {
      userId: c.get("principal").user.id,
      fileId: c.req.param("fileId") ?? "",
      transport: "web",
      idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    });
    if (result.ok) {
      return c.json({ ok: true }, 200);
    }
    return "reason" in result
      ? apiError(c, result.code, { reason: result.reason })
      : apiError(c, result.code);
  } catch (error) {
    logFailure(c, "file tombstone failed closed", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
}

async function handleDownload(
  c: Context<WorkerEnv>,
  revisionId: string | null,
): Promise<Response> {
  try {
    const revision = await findDownloadableRevision(
      c.env.DB,
      c.req.param("fileId") ?? "",
      revisionId,
      c.get("principal").user.id,
    );
    if (!revision) {
      return apiError(c, "NOT_FOUND");
    }
    const object = await c.env.FILES.get(revision.objectKey);
    if (!object) {
      // The attachment exists but its bytes are unavailable: an explicit
      // unavailable state, never the object key (docs/spec/06 §File lifecycle).
      console.error("attached file revision has no object", requestIdOf(c), revision.revisionId);
      return apiError(c, "TEMPORARILY_UNAVAILABLE");
    }
    if (object.size !== revision.byteSize) {
      object.body.cancel().catch(() => undefined);
      console.error(
        "file object size differs from its revision",
        requestIdOf(c),
        revision.revisionId,
      );
      return apiError(c, "TEMPORARILY_UNAVAILABLE");
    }
    return new Response(object.body, {
      status: 200,
      headers: {
        "Content-Type": revision.contentType,
        "Content-Length": String(revision.byteSize),
        "Content-Disposition": attachmentContentDisposition(revision.originalFilename),
      },
    });
  } catch (error) {
    logFailure(c, "file download failed closed", error);
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
}

/** `GET /files/:fileId`: latest revision of a live attachment. */
export function handleDownloadLatestRevision(c: Context<WorkerEnv>): Promise<Response> {
  return handleDownload(c, null);
}

/** `GET /files/:fileId/revisions/:revisionId`: one pinned revision. */
export function handleDownloadPinnedRevision(c: Context<WorkerEnv>): Promise<Response> {
  return handleDownload(c, c.req.param("revisionId") ?? "");
}
