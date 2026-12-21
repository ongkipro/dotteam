import { PAGE_CURSOR_MAX_LENGTH } from "@dotteam/shared/contracts/common";
import { requireSecret } from "../auth/require-secret";
import { sha256PayloadDigest } from "../payload-digest";

// Signed list cursors (`api.pagination`, docs/spec/07 §Lists/search, AC-INT-12).
// Format: `<base64url(payload JSON)>.<base64url(HMAC-SHA-256(payload JSON))>`.
// The HMAC key is HKDF-SHA-256-derived from `BETTER_AUTH_SECRET` (empty salt,
// info `dotteam-cursor-v1`), so the cursor key never equals the auth secret.
// A cursor binds the actor, the list resource, a hash of the filters and sort,
// and the last row's sort value and `id`; any other caller, list or query
// cannot reuse it. A multi-column sort (TASK-060 task list: priority, due
// date nulls last, `id`) signs its key as a tuple in the same payload
// version, so every single-value cursor keeps its format and binding.

const CURSOR_KEY_INFO = "dotteam-cursor-v1";
const CURSOR_PAYLOAD_VERSION = 1;

/** `BETTER_AUTH_SECRET` is missing, too short or the example placeholder. */
export class CursorSecretError extends Error {
  constructor() {
    super("BETTER_AUTH_SECRET is not usable for cursor signing");
    this.name = "CursorSecretError";
  }
}

/** Who reads which list with which filters and sort. */
export interface CursorScope {
  actorId: string;
  /** List resource name, e.g. `projects`. */
  resource: string;
  /** Allowed filters as applied (absent filters omitted or `undefined`). */
  filters: Readonly<Record<string, unknown>>;
  /** Sort order as applied, e.g. `updated_at:desc,id:desc`. */
  sort: string;
}

/** One column value of a sort key. */
export type CursorSortScalar = string | number | null;

/** Upper bound of columns in a tuple sort key (before the `id` tiebreaker). */
export const MAX_CURSOR_SORT_TUPLE_LENGTH = 4;

/** A multi-column sort key in sort-column order, 1 to `MAX_CURSOR_SORT_TUPLE_LENGTH` values. */
export type CursorSortTuple = readonly CursorSortScalar[];

export type CursorSortValue = CursorSortScalar | CursorSortTuple;

/** The last row of a page: its sort value and its `id` tiebreaker. */
export interface CursorPosition {
  sortValue: CursorSortValue;
  id: string;
}

interface CursorPayload {
  v: typeof CURSOR_PAYLOAD_VERSION;
  actor: string;
  resource: string;
  query: string;
  sortValue: CursorSortValue;
  id: string;
}

const encoder = new TextEncoder();

/** Derives the cursor HMAC key; throws `CursorSecretError` for an unusable secret. */
export async function deriveCursorKey(secret: string | undefined): Promise<CryptoKey> {
  let trimmed: string;
  try {
    trimmed = requireSecret(secret);
  } catch {
    throw new CursorSecretError();
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(trimmed),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: encoder.encode(CURSOR_KEY_INFO),
    },
    keyMaterial,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

function queryDigest(scope: CursorScope): Promise<string> {
  return sha256PayloadDigest({ filters: scope.filters, sort: scope.sort });
}

export async function signCursor(
  key: CryptoKey,
  scope: CursorScope,
  position: CursorPosition,
): Promise<string> {
  const payload: CursorPayload = {
    v: CURSOR_PAYLOAD_VERSION,
    actor: scope.actorId,
    resource: scope.resource,
    query: await queryDigest(scope),
    sortValue: position.sortValue,
    id: position.id,
  };
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, payloadBytes));
  return `${toBase64Url(payloadBytes)}.${toBase64Url(signature)}`;
}

/**
 * Returns the position a cursor encodes, or `null` when the cursor is
 * empty or longer than `PAGE_CURSOR_MAX_LENGTH` (checked before any
 * decoding), malformed, altered, signed under another key, or bound to
 * another actor, resource, filter set or sort.
 */
export async function verifyCursor(
  key: CryptoKey,
  scope: CursorScope,
  cursor: string,
): Promise<CursorPosition | null> {
  if (cursor.length === 0 || cursor.length > PAGE_CURSOR_MAX_LENGTH) {
    return null;
  }
  const parts = cursor.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const payloadBytes = fromBase64Url(parts[0] ?? "");
  const signature = fromBase64Url(parts[1] ?? "");
  if (!payloadBytes || !signature) {
    return null;
  }
  if (!(await crypto.subtle.verify("HMAC", key, signature, payloadBytes))) {
    return null;
  }
  const payload = parsePayload(payloadBytes);
  if (
    !payload ||
    payload.actor !== scope.actorId ||
    payload.resource !== scope.resource ||
    payload.query !== (await queryDigest(scope))
  ) {
    return null;
  }
  return { sortValue: payload.sortValue, id: payload.id };
}

function parsePayload(bytes: Uint8Array): CursorPayload | null {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const { v, actor, resource, query, sortValue, id } = record;
  if (
    v !== CURSOR_PAYLOAD_VERSION ||
    typeof actor !== "string" ||
    typeof resource !== "string" ||
    typeof query !== "string" ||
    !isCursorSortValue(sortValue) ||
    typeof id !== "string" ||
    id.length === 0
  ) {
    return null;
  }
  return { v, actor, resource, query, sortValue, id };
}

function isCursorSortScalar(value: unknown): value is CursorSortScalar {
  return value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function isCursorSortValue(value: unknown): value is CursorSortValue {
  if (!Array.isArray(value)) {
    return isCursorSortScalar(value);
  }
  return (
    value.length >= 1 &&
    value.length <= MAX_CURSOR_SORT_TUPLE_LENGTH &&
    value.every((item: unknown) => isCursorSortScalar(item))
  );
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Strict unpadded base64url: any other character, an impossible length or a
 * non-canonical final character (unused low bits set) is rejected, so every
 * accepted cursor string has exactly one byte sequence.
 */
function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const padded =
    text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return toBase64Url(bytes) === text ? bytes : null;
}
