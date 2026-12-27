// GitHub webhook secrets and signatures (TASK-123, `B05-L1-07`), the one helper
// mapping commands, the secret reveal (`TASK-124`) and the webhook receiver
// (`TASK-128`) import. A mapping's secret is derived from the Worker secret
// `GITHUB_WEBHOOK_MASTER_SECRET` and the mapping id, so D1 stores none and one
// repository's secret is useless for another mapping. Changing the master
// secret changes every mapping's secret.

const MASTER_SECRET_MIN_LENGTH = 32;
const WEBHOOK_SECRET_BYTES = 32;
/** HKDF `info` prefix; changing it changes every derived secret. */
const HKDF_INFO_PREFIX = "dotteam:github-webhook-secret:v1:";
/** GitHub's `X-Hub-Signature-256`: `sha256=` and the HMAC as lowercase hex. */
const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;

const encoder = new TextEncoder();

/**
 * The trimmed master secret, or `null` when it is missing or shorter than 32
 * characters after trimming (the `requireSecret` rule). A caller answers `null`
 * with `503` before any write.
 */
export function usableWebhookMasterSecret(secret: string | undefined): string | null {
  const trimmed = secret?.trim() ?? "";
  return trimmed.length >= MASTER_SECRET_MIN_LENGTH ? trimmed : null;
}

/** The webhook secret of one mapping (HKDF-SHA-256, 64 hex characters); throws without a usable master secret. */
export async function deriveWebhookSecret(masterSecret: string | undefined, mappingId: string): Promise<string> {
  const usable = usableWebhookMasterSecret(masterSecret);
  if (usable === null) {
    throw new Error(`GITHUB_WEBHOOK_MASTER_SECRET must be at least ${MASTER_SECRET_MIN_LENGTH} characters`);
  }
  if (mappingId === "") {
    throw new TypeError("a webhook secret needs a mapping id");
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(usable), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      // The master secret is already random; RFC 5869 allows an empty salt then.
      salt: new Uint8Array(0),
      info: encoder.encode(`${HKDF_INFO_PREFIX}${mappingId}`),
    },
    key,
    WEBHOOK_SECRET_BYTES * 8,
  );
  return [...new Uint8Array(bits)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * `true` when `signatureHeader` is GitHub's HMAC-SHA256 of the raw `body`
 * under this mapping's secret. `crypto.subtle.verify` compares in constant
 * time; the header shape is public, so checking it first reveals nothing.
 * Throws without a usable master secret, like `deriveWebhookSecret`.
 */
export async function verifyWebhookSignature(
  masterSecret: string | undefined,
  mappingId: string,
  body: BufferSource,
  signatureHeader: string | null | undefined,
): Promise<boolean> {
  const secret = await deriveWebhookSecret(masterSecret, mappingId);
  const hex = SIGNATURE_PATTERN.exec(signatureHeader ?? "")?.[1];
  if (hex === undefined) {
    return false;
  }
  const signature = Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "verify",
  ]);
  return crypto.subtle.verify("HMAC", key, signature, body);
}
