/**
 * Invitation tokens (TASK-008): 256 random bits from Web Crypto, encoded as
 * base64url (43 characters). Only the SHA-256 hex digest is stored in D1; the
 * plaintext token is returned once to the inviting owner for manual hand-off.
 */

const INVITATION_TOKEN_BYTES = 32;
/** base64url length of {@link INVITATION_TOKEN_BYTES} without padding. */
export const INVITATION_TOKEN_LENGTH = 43;
const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateInvitationToken(): string {
  const bytes = new Uint8Array(INVITATION_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** `true` when `value` has the shape of a token from {@link generateInvitationToken}. */
export function isInvitationTokenShape(value: unknown): value is string {
  return typeof value === "string" && INVITATION_TOKEN_PATTERN.test(value);
}

export async function hashInvitationToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
