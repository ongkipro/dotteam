import { describe, expect, it } from "vitest";
import { excerptParts } from "../../src/app/features/search/excerpt-parts";

// TASK-192 (`ui.message-search`, AC-26): the marked matches of an excerpt.

const marked = (excerpt: string, q: string) => excerptParts(excerpt, q).flatMap(({ text, hit }) => (hit ? [text] : []));
const joined = (excerpt: string, q: string) =>
  excerptParts(excerpt, q)
    .map(({ text }) => text)
    .join("");

describe("excerptParts", () => {
  it("marks every match as it was written and loses no text", () => {
    expect(excerptParts("Draft, then the draft.", " DRAFT ")).toEqual([
      { text: "Draft", hit: true },
      { text: ", then the ", hit: false },
      { text: "draft", hit: true },
      { text: ".", hit: false },
    ]);
  });

  it("finds the place when normalizing changes lengths", () => {
    for (const [excerpt, q, hit] of [
      ["… the Ｗｉｄｅ banner", "wide", "Ｗｉｄｅ"],
      ["…İzmir office", "office", "office"],
      ["👍🏽 the ﬁle", "file", "ﬁle"],
      ["a\u00a0long name", "a long", "a\u00a0long"],
    ] as const) {
      expect(marked(excerpt, q), excerpt).toEqual([hit]);
      expect(joined(excerpt, q), excerpt).toBe(excerpt);
    }
  });

  it("marks a character once when two matches end and start in it", () => {
    expect(marked("ﬀ", "f")).toEqual(["ﬀ"]);
    expect(joined("ﬀ", "f")).toBe("ﬀ");
  });

  it("marks nothing without a match or a query, and takes the query as text", () => {
    expect(excerptParts("Plain text", "other")).toEqual([{ text: "Plain text", hit: false }]);
    expect(excerptParts("Plain text", "  ")).toEqual([{ text: "Plain text", hit: false }]);
    expect(excerptParts("Plain text", undefined)).toEqual([{ text: "Plain text", hit: false }]);
    expect(marked("a.b axb", "a.b")).toEqual(["a.b"]);
  });
});
