/**
 * Canonical JSON for idempotency digests: object keys sorted by UTF-16 code
 * unit (JS default sort, as in RFC 8785), no whitespace, numbers and strings as
 * `JSON.stringify` writes them. Object properties whose value is `undefined`
 * are omitted, as on the wire. Values JSON cannot represent faithfully
 * (non-finite numbers, bigint, functions, symbols, `undefined` array items,
 * sparse arrays, class instances such as `Date` or `Map`) throw a `TypeError`.
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonical(value, "$");
}

/** Lowercase hex SHA-256 of `canonicalJson(value)`, via Web Crypto. */
export async function sha256PayloadDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function serializeCanonical(value: unknown, path: string): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) {
        throw new TypeError(`canonical JSON rejects non-finite number at ${path}`);
      }
      return JSON.stringify(value);
    case "object":
      return Array.isArray(value)
        ? serializeCanonicalArray(value, path)
        : serializeCanonicalObject(value, path);
    default:
      throw new TypeError(`canonical JSON rejects ${typeof value} at ${path}`);
  }
}

function serializeCanonicalArray(items: readonly unknown[], path: string): string {
  const parts: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (!Object.hasOwn(items, index) || items[index] === undefined) {
      throw new TypeError(`canonical JSON rejects a missing or undefined item at ${path}[${index}]`);
    }
    parts.push(serializeCanonical(items[index], `${path}[${index}]`));
  }
  return `[${parts.join(",")}]`;
}

function serializeCanonicalObject(value: object, path: string): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`canonical JSON rejects a non-plain object at ${path}`);
  }
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${serializeCanonical(record[key], `${path}.${key}`)}`);
  return `{${members.join(",")}}`;
}
