import type { ClientSnapshot } from "../contracts/client-journey";

// Canonical JSON and the publication content hash (`B04-L1-01`): the hash of
// a snapshot is the SHA-256 hex of its canonical JSON without the top-level
// `publishedAt` and `pubVersion` and without every `computedAt`, so a preview
// and a publish of the same draft and source state share one hash, and an
// unchanged re-publish is detectable.

/** Snapshot keys outside the hash at the top level only (a release-log entry keeps its `publishedAt`). */
export const CONTENT_HASH_IGNORED_TOP_LEVEL_KEYS = ["publishedAt", "pubVersion"] as const;
/** Snapshot key outside the hash at every depth. */
export const CONTENT_HASH_IGNORED_NESTED_KEY = "computedAt";

type CanonicalJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJsonValue[]
  | { readonly [key: string]: CanonicalJsonValue };

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalize(value: unknown, path: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonical JSON cannot encode ${String(value)} at ${path}`);
      }
      // ECMAScript number-to-string is the shortest round-trip form; -0 becomes 0.
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        const items: readonly unknown[] = value;
        const parts: string[] = [];
        for (let index = 0; index < items.length; index += 1) {
          if (!Object.hasOwn(items, index) || items[index] === undefined) {
            throw new TypeError(`canonical JSON cannot encode a missing or undefined item at ${path}[${index}]`);
          }
          parts.push(canonicalize(items[index], `${path}[${index}]`));
        }
        return `[${parts.join(",")}]`;
      }
      if (!isPlainObject(value)) {
        throw new TypeError(`canonical JSON accepts plain objects only at ${path}`);
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(record[key], `${path}.${key}`)}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonical JSON cannot encode a ${typeof value} at ${path}`);
  }
}

/**
 * JSON text with object keys sorted by UTF-16 code unit at every depth (as in
 * RFC 8785), no whitespace, array order kept and `undefined` object members
 * dropped; the same rules as the Worker's idempotency digest
 * (`apps/web/src/lib/payload-digest.ts`). Throws on a non-finite number, a
 * missing or `undefined` array item, a non-plain object (Date, Map) or a
 * function.
 */
export function canonicalJson(value: unknown): string {
  return canonicalize(value, "$");
}

function withoutNestedKey(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutNestedKey(item, key));
  // Non-plain objects pass through untouched so `canonicalJson()` still refuses them.
  if (value === null || typeof value !== "object" || !isPlainObject(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(value)) {
    if (name !== key) copy[name] = withoutNestedKey(member, key);
  }
  return copy;
}

/** The part of a snapshot `contentHash()` covers. */
export function contentHashInput(snapshot: ClientSnapshot): CanonicalJsonValue {
  const stripped = withoutNestedKey(snapshot, CONTENT_HASH_IGNORED_NESTED_KEY) as Record<string, unknown>;
  for (const key of CONTENT_HASH_IGNORED_TOP_LEVEL_KEYS) {
    delete stripped[key];
  }
  return stripped as CanonicalJsonValue;
}

// The shared package compiles against ES2023 only; Web Crypto and TextEncoder
// exist in workerd, Node 24 and browsers.
interface WebCryptoPlatform {
  readonly crypto: { readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> } };
  readonly TextEncoder: new () => { encode(input: string): Uint8Array };
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Lowercase hex SHA-256 of the UTF-8 bytes of `text`. */
export async function sha256Hex(text: string): Promise<string> {
  const platform = globalThis as unknown as WebCryptoPlatform;
  const bytes = new platform.TextEncoder().encode(text);
  return hex(await platform.crypto.subtle.digest("SHA-256", bytes));
}

/** `client_publication.content_hash` of a snapshot (64 lowercase hex characters). */
export async function contentHash(snapshot: ClientSnapshot): Promise<string> {
  return sha256Hex(canonicalJson(contentHashInput(snapshot)));
}
