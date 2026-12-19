import type { Context } from "hono";
import { findDownloadableRevision } from "../src/db/file-store";
import {
  tombstoneFileReference,
  uploadFileRevision,
  type FileUploadResult,
} from "../src/lib/files/file-upload";
import type { WorkerEnv } from "./auth";

// Private file routes (TASK-009). Uploads and tombstones live under the gated
// `/api/v1/*`; downloads stream through `/files/*` behind the same session +
// active-member gate, and each request re-reads D1 for the allowed revision.
// There is no public R2 URL and no raw object-key parameter.

export const API_FILES_PATH = "/api/v1/files" as const;
export const API_FILE_REVISIONS_PATH = "/api/v1/files/:fileId/revisions" as const;
export const API_FILE_PATH = "/api/v1/files/:fileId" as const;
export const FILE_DOWNLOAD_PATH = "/files/:fileId" as const;
export const FILE_REVISION_DOWNLOAD_PATH = "/files/:fileId/revisions/:revisionId" as const;

const NOT_FOUND_BODY = { ok: false, error: "NOT_FOUND" } as const;
const FORBIDDEN_BODY = { ok: false, error: "FORBIDDEN" } as const;
const TEMPORARILY_UNAVAILABLE_BODY = {
  ok: false,
  error: "TEMPORARILY_UNAVAILABLE",
} as const;

function logFailure(message: string, error: unknown): void {
  console.error(message, error instanceof Error ? error.message : "unknown error");
}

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
  switch (result.code) {
    case "VALIDATION_FAILED":
      return c.json({ ok: false, error: "VALIDATION_FAILED", reason: result.reason }, 422);
    case "FORBIDDEN":
      return c.json(FORBIDDEN_BODY, 403);
    case "NOT_FOUND":
      return c.json(NOT_FOUND_BODY, 404);
    case "TEMPORARILY_UNAVAILABLE":
      return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
  }
}

async function handleUpload(c: Context<WorkerEnv>, fileId: string | undefined): Promise<Response> {
  try {
    const result = await uploadFileRevision(c.env, {
      userId: c.get("principal").user.id,
      fileId,
      filename: c.req.query("filename"),
      contentLength: c.req.header("content-length") ?? null,
      body: c.req.raw.body,
    });
    return uploadResponse(c, result);
  } catch (error) {
    logFailure("file upload failed closed", error);
    return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
  }
}

/** `POST /api/v1/files?filename=…`: raw body, exact `Content-Length` required. */
export function handleCreateFile(c: Context<WorkerEnv>): Promise<Response> {
  return handleUpload(c, undefined);
}

/** `POST /api/v1/files/:fileId/revisions?filename=…`: adds a replacing revision. */
export function handleReplaceFile(c: Context<WorkerEnv>): Promise<Response> {
  return handleUpload(c, c.req.param("fileId") ?? "");
}

/** `DELETE /api/v1/files/:fileId`: tombstones the attachment reference. */
export async function handleTombstoneFile(c: Context<WorkerEnv>): Promise<Response> {
  try {
    const result = await tombstoneFileReference(
      c.env.DB,
      c.req.param("fileId") ?? "",
      c.get("principal").user.id,
    );
    if (result.ok) {
      return c.json({ ok: true }, 200);
    }
    return result.code === "NOT_FOUND"
      ? c.json(NOT_FOUND_BODY, 404)
      : c.json(FORBIDDEN_BODY, 403);
  } catch (error) {
    logFailure("file tombstone failed closed", error);
    return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
  }
}

async function handleDownload(
  c: Context<WorkerEnv>,
  revisionId: string | null,
): Promise<Response> {
  try {
    const revision = await findDownloadableRevision(c.env.DB, c.req.param("fileId") ?? "", revisionId);
    if (!revision) {
      return c.json(NOT_FOUND_BODY, 404);
    }
    const object = await c.env.FILES.get(revision.objectKey);
    if (!object) {
      // The attachment exists but its bytes are unavailable: an explicit
      // unavailable state, never the object key (docs/spec/06 §File lifecycle).
      console.error("attached file revision has no object", revision.revisionId);
      return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
    }
    if (object.size !== revision.byteSize) {
      object.body.cancel().catch(() => undefined);
      console.error("file object size differs from its revision", revision.revisionId);
      return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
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
    logFailure("file download failed closed", error);
    return c.json(TEMPORARILY_UNAVAILABLE_BODY, 503);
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
