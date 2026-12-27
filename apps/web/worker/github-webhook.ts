import { GITHUB_WEBHOOK_BODY_MAX_BYTES } from "@dotteam/shared/contracts/github-evidence";
import { Hono, type Context } from "hono";
import { usableWebhookMasterSecret, verifyWebhookSignature } from "../src/lib/integrations/github-signature";
import { receiveGithubDelivery } from "../src/lib/integrations/github-webhook";
import { apiError, requestIdOf } from "./api-error";
import type { WorkerEnv } from "./auth";

// GitHub webhook receiver (TASK-128, `B05-L1-07`). `worker/index.ts` mounts
// this sub-app at `GITHUB_WEBHOOK_BASE_PATH`, OUTSIDE the member gate: a
// delivery has no session and no token, only its signature.
//
// The order is the control. Path shape, body size and signature are decided
// from the request and the Worker secret alone, so without a valid signature
// an existing, a revoked and an unknown mapping do the same work and get the
// same answer, and D1 is not read. Whatever this app does not serve goes to
// the neutral `/api/*` 404. A log line is the fixed label, the request id and
// the outcome; never a header, body, name or error text.

/** Mount base of `GITHUB_WEBHOOK_PATH_PREFIX`; the mapping id is the next segment. */
export const GITHUB_WEBHOOK_BASE_PATH = "/api/webhooks/github" as const;

export const GITHUB_WEBHOOK_LOG_LABEL = "github webhook delivery";

const MAPPING_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const githubWebhookApp = new Hono<WorkerEnv>();

/** The raw body, or `null` as soon as it is larger than the cap; nothing past the cap is kept. */
async function readCappedBody(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (declared > GITHUB_WEBHOOK_BODY_MAX_BYTES) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (request.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (let read = await reader?.read(); read !== undefined && !read.done; read = await reader?.read()) {
    size += read.value.byteLength;
    if (size > GITHUB_WEBHOOK_BODY_MAX_BYTES) {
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

async function handleDelivery(c: Context<WorkerEnv>, mappingId: string): Promise<{ outcome: string; response: Response }> {
  const body = await readCappedBody(c.req.raw);
  if (body === null) {
    return { outcome: "payload_too_large", response: apiError(c, "PAYLOAD_TOO_LARGE") };
  }
  const masterSecret = c.env.GITHUB_WEBHOOK_MASTER_SECRET;
  if (usableWebhookMasterSecret(masterSecret) === null) {
    return { outcome: "not_configured", response: apiError(c, "TEMPORARILY_UNAVAILABLE") };
  }
  if (!(await verifyWebhookSignature(masterSecret, mappingId, body, c.req.header("X-Hub-Signature-256")))) {
    return { outcome: "bad_signature", response: apiError(c, "AUTH_REQUIRED") };
  }
  const result = await receiveGithubDelivery(c.env.DB, {
    mappingId,
    event: c.req.header("X-GitHub-Event"),
    deliveryId: c.req.header("X-GitHub-Delivery"),
    body,
  });
  if (!result.ok) {
    return { outcome: result.code.toLowerCase(), response: apiError(c, result.code) };
  }
  return {
    outcome: "outcome" in result.response ? result.response.outcome : result.response.event,
    response: c.json(result.response, 200),
  };
}

githubWebhookApp.post("/:mappingId", async (c, next) => {
  const mappingId = c.req.param("mappingId");
  if (!MAPPING_ID_PATTERN.test(mappingId)) {
    return next();
  }
  try {
    const { outcome, response } = await handleDelivery(c, mappingId);
    console.info(GITHUB_WEBHOOK_LOG_LABEL, requestIdOf(c), outcome);
    return response;
  } catch {
    // An interrupted body or a failed D1 batch: nothing is stored and GitHub may redeliver.
    console.error(GITHUB_WEBHOOK_LOG_LABEL, requestIdOf(c), "failed");
    return apiError(c, "TEMPORARILY_UNAVAILABLE");
  }
});
