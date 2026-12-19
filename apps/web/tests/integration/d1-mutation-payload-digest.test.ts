import { describe, expect, it } from "vitest";
import { canonicalJson, sha256PayloadDigest } from "../../src/lib/payload-digest";

describe("canonicalJson", () => {
  it("sorts object keys recursively and keeps array order", () => {
    const first = { b: [true, null, "x"], a: 1, c: { e: -0.5, d: "é" } };
    const second = { c: { d: "é", e: -0.5 }, a: 1, b: [true, null, "x"] };

    expect(canonicalJson(first)).toBe('{"a":1,"b":[true,null,"x"],"c":{"d":"é","e":-0.5}}');
    expect(canonicalJson(second)).toBe(canonicalJson(first));
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it("omits undefined object properties like the wire format", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it.each([
    ["NaN", { value: Number.NaN }],
    ["Infinity", [Number.POSITIVE_INFINITY]],
    ["undefined array item", [1, undefined]],
    // eslint-disable-next-line no-sparse-arrays
    ["sparse array", [1, , 3]],
    ["Date instance", { at: new Date(0) }],
    ["Map instance", new Map()],
    ["bigint", { amount: 1n }],
    ["function", { run: () => 1 }],
    ["top-level undefined", undefined],
  ])("rejects a %s", (_label, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });
});

describe("sha256PayloadDigest", () => {
  it("hashes the canonical serialization with SHA-256 (lowercase hex)", async () => {
    // printf '%s' '{"a":1,"b":[true,null,"x"],"c":{"d":"é","e":-0.5}}' | sha256sum
    expect(await sha256PayloadDigest({ c: { e: -0.5, d: "é" }, b: [true, null, "x"], a: 1 })).toBe(
      "3db0a057073b6928ea3cbf5318498fe78d96a5ff0873f3fc4c7799390f2a459d",
    );
    expect(await sha256PayloadDigest({})).toBe(
      "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    );
  });

  it("changes when any payload value changes", async () => {
    const base = await sha256PayloadDigest({ expectedVersion: 1, changes: { title: "A" } });
    expect(await sha256PayloadDigest({ changes: { title: "A" }, expectedVersion: 1 })).toBe(base);
    expect(await sha256PayloadDigest({ expectedVersion: 2, changes: { title: "A" } })).not.toBe(base);
    expect(await sha256PayloadDigest({ expectedVersion: 1, changes: { title: "B" } })).not.toBe(base);
  });
});
