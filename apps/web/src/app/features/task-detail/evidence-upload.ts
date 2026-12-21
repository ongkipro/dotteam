import { apiErrorBodySchema } from "@dotteam/shared/contracts/common";
import { z } from "zod";
import { ApiError } from "../../api/client";

// File evidence upload for UI-06 (`ui.task-detail`, TASK-068): the raw
// `POST /api/v1/files?filename=…` of TASK-009/TASK-058, whose body is the
// file bytes (not JSON, so it cannot go through `apiRequest`). The browser
// sets the exact `Content-Length` of a `File` body. The returned revision id
// is then linked with `POST /api/v1/tasks/:taskId/evidence`; a failed upload
// is never linked, so it never appears as evidence.

const FILES_PATH = "/api/v1/files";

/** Types the Worker accepts (magic-byte allowlist in `src/lib/files/file-signature.ts`). */
export const EVIDENCE_FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp";
const EVIDENCE_FILE_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "webp"] as const;
/** `MAX_UPLOAD_BYTES` of `src/lib/files/upload-stream.ts`. */
export const EVIDENCE_FILE_MAX_BYTES = 25 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 255;

const uploadResponseSchema = z.object({
  ok: z.literal(true),
  file: z.object({ id: z.string().min(1) }),
  revision: z.object({ id: z.string().min(1) }),
});

const UPLOAD_FAILED_MESSAGE = "The file could not be uploaded. Check your connection, then try again.";

/** Upload refusals (`VALIDATION_FAILED` reasons) in words. */
const UPLOAD_REASON_MESSAGES: Readonly<Record<string, string>> = {
  FILENAME_INVALID: "Rename the file: the name is too long or has characters that are not allowed.",
  TYPE_NOT_ALLOWED: "Upload a PDF, PNG, JPEG or WebP file.",
  EMPTY_FILE: "The file is empty.",
  SIZE_LIMIT_EXCEEDED: "The file is larger than 25 MB.",
  SIGNATURE_REJECTED: "The file content is not a PDF, PNG, JPEG or WebP file.",
  TYPE_MISMATCH: "The file content does not match its name. Check the file type, then try again.",
};

/** A problem the browser can see before sending; `null` when the file may be sent. */
export function evidenceFileProblem(file: File): string | null {
  const dot = file.name.lastIndexOf(".");
  const extension = dot < 0 ? "" : file.name.slice(dot + 1).toLowerCase();
  if (!(EVIDENCE_FILE_EXTENSIONS as readonly string[]).includes(extension)) {
    return UPLOAD_REASON_MESSAGES.TYPE_NOT_ALLOWED ?? null;
  }
  if (file.size === 0) return UPLOAD_REASON_MESSAGES.EMPTY_FILE ?? null;
  if (file.size > EVIDENCE_FILE_MAX_BYTES) return UPLOAD_REASON_MESSAGES.SIZE_LIMIT_EXCEEDED ?? null;
  if (file.name.length > MAX_FILENAME_LENGTH || file.name.trim() !== file.name) {
    return UPLOAD_REASON_MESSAGES.FILENAME_INVALID ?? null;
  }
  return null;
}

/** Message for a failed upload, shown in the dialog (the file is not listed). */
export function uploadFailureMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === "VALIDATION_FAILED") {
    return (error.reason ? UPLOAD_REASON_MESSAGES[error.reason] : undefined) ?? error.message;
  }
  return UPLOAD_FAILED_MESSAGE;
}

/** Uploads `file` as a new attachment; resolves with its first revision id or throws `ApiError`. */
export async function uploadEvidenceFile(file: File, idempotencyKey: string): Promise<{ revisionId: string }> {
  let response: Response;
  try {
    response = await fetch(`${FILES_PATH}?filename=${encodeURIComponent(file.name)}`, {
      method: "POST",
      body: file,
      credentials: "same-origin",
      headers: { Accept: "application/json", "Idempotency-Key": idempotencyKey },
    });
  } catch {
    throw new ApiError({ status: 0, code: "TEMPORARILY_UNAVAILABLE", message: UPLOAD_FAILED_MESSAGE, requestId: null });
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const envelope = apiErrorBodySchema.safeParse(body);
    throw new ApiError(
      envelope.success
        ? {
            status: response.status,
            code: envelope.data.error,
            message: envelope.data.message,
            requestId: envelope.data.requestId,
            reason: envelope.data.reason,
          }
        : { status: response.status, code: "TEMPORARILY_UNAVAILABLE", message: UPLOAD_FAILED_MESSAGE, requestId: null },
    );
  }
  const parsed = uploadResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError({ status: response.status, code: "TEMPORARILY_UNAVAILABLE", message: UPLOAD_FAILED_MESSAGE, requestId: null });
  }
  return { revisionId: parsed.data.revision.id };
}
