import { API_BODY_MAX_BYTES } from "@dotteam/shared/contracts/common";
import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { API_FILE_REVISIONS_PATH, API_FILES_PATH } from "./files";

// Request body limits (`worker.request-limits`, REPAIR-BODY-LIMIT; AC-19).
// Bytes are counted as they arrive: a `Content-Length` can only refuse a
// request early, never let one through. Hono's own `bodyLimit` is not used,
// because it trusts that header whenever it is present.

/** The raw body, or `null` as soon as it is larger than `maxBytes`; nothing past the cap is kept. */
export async function readCappedBody(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (declared > maxBytes) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (request.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader?.read()) {
    size += read.value.byteLength;
    if (size > maxBytes) {
      reader?.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(read.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * The only `/api/v1` writes outside the limit: an upload streams its file
 * under its own cap (`src/lib/files/upload-stream.ts`). Every other route is
 * limited without being named anywhere, also one that takes no body.
 */
const UNLIMITED_ROUTES: ReadonlySet<string> = new Set([
  `POST ${API_FILES_PATH}`,
  `POST ${API_FILE_REVISIONS_PATH}`,
]);

/**
 * Caps the body of every `/api/v1` command at `API_BODY_MAX_BYTES`; a larger
 * one is `413 PAYLOAD_TOO_LARGE`. It is mounted after the member gate, so a
 * caller without access gets the gate's own answer and none of their body is
 * read, and before every handler, so the answer never depends on whether the
 * named record exists. The handler reads the same bytes from the replaced
 * request.
 */
export const limitCommandBody: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const { raw, method } = c.req;
  const route = matchedRoutes(c).find((match) => match.method !== "ALL");
  if (raw.body === null || method === "GET" || method === "HEAD" || UNLIMITED_ROUTES.has(`${method} ${route?.path}`)) {
    return next();
  }
  const body = await readCappedBody(raw, API_BODY_MAX_BYTES);
  if (body === null) {
    return apiError(c, "PAYLOAD_TOO_LARGE");
  }
  c.req.raw = new Request(raw, { body });
  return next();
};
