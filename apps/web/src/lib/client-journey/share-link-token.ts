import { sha256Hex } from "@dotteam/shared";
import { SHARE_LINK_TOKEN_PATTERN } from "@dotteam/shared/contracts/client-journey";

/**
 * Share-link tokens (TASK-097, `B04-L1-03`), the one helper `TASK-101`
 * (create) and `TASK-102` (`/p/:token`) import: 256 random bits from Web
 * Crypto, encoded as base64url without padding (43 characters, the same
 * scheme as `src/lib/auth/invitation-token.ts`). Only the SHA-256 hex digest
 * is stored (`share_link.token_hash`); the plaintext token is returned once
 * in the create response and never stored, logged or audited. A `/p/*` path
 * segment that fails `isShareLinkTokenShape` gets the neutral 404 without a
 * D1 read.
 */

const SHARE_LINK_TOKEN_BYTES = 32;
/** base64url length of {@link SHARE_LINK_TOKEN_BYTES} without padding. */
export const SHARE_LINK_TOKEN_LENGTH = 43;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateShareLinkToken(): string {
  const bytes = new Uint8Array(SHARE_LINK_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** `true` when `value` has the shape of a token from {@link generateShareLinkToken} (`^[A-Za-z0-9_-]{43}$`). */
export function isShareLinkTokenShape(value: unknown): value is string {
  return typeof value === "string" && SHARE_LINK_TOKEN_PATTERN.test(value);
}

/** Lowercase hex SHA-256 of the token's UTF-8 bytes: the stored `share_link.token_hash`. */
export function hashShareLinkToken(token: string): Promise<string> {
  return sha256Hex(token);
}
