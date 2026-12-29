import { Lexer } from "marked";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MarkdownText } from "../../src/components/markdown/markdown-text";
import { MAX_LEVELS, MAX_TOKENS, readMarkdown } from "../../src/lib/markdown/markdown-tokens";
import { plainTextOf } from "../../src/lib/markdown/plain-text";

// `ui.markdown` (TASK-206): no text is ever cut, page and search text hold the
// same words, and no text of 50,000 characters keeps a reader waiting.

const SIZE = 50_000;

function render(source: string): string {
  return renderToStaticMarkup(createElement(MarkdownText, { source, origin: "https://dotteam.test" }));
}

/** The text of the page: React escapes exactly these characters. */
function pageText(source: string): string {
  return render(source)
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

const withoutSpace = (text: string) => text.replace(/\s/g, "");

function expectWholeSource(source: string): void {
  expect(readMarkdown(source)).toBeNull();
  expect(render(source)).toMatch(/^<div [^>]*><p data-slot="markdown-source" class="whitespace-pre-wrap [^>]*>/);
  expect(pageText(source)).toBe(source);
  expect(plainTextOf(source)).toBe(source);
}

describe("plainTextOf", () => {
  it("drops the marks and keeps the words of every element", () => {
    const source = [
      "# Title *one*", "Text **two** ~~three~~ `four` [five](/app/x) ![six](/files/1) \\* &amp;", "- a\n- [x] b\n  - c",
      "1. d", "> e", "|f|g|\n|-|-|\n|h|i|", "```sql\nj\n```", "---", "<b>k</b> <!-- l -->",
    ].join("\n\n");
    expect(plainTextOf(source)).toBe(
      "Title one\nText two three four five six * &\na\nb\nc\nd\ne\nf\tg\nh\ti\nsql\nj\n<b>k</b> <!-- l -->",
    );
  });

  it("is empty for a text without words", () => {
    expect(plainTextOf("")).toBe("");
    expect(plainTextOf(" \n\n---\n")).toBe("");
  });
});

describe("no text is cut", () => {
  it.each([
    ["cells beyond the header", "|a|\n|-|\n|b|lost|", "|a|\n|-|\n|b|lost|"],
    ["a definition nobody uses", "[Note]: urgent", "[Note]: urgent"],
    ["a second definition of a label", "[a]\n\n[a]: /app/x\n[a]: /app/y", "a\n[a]: /app/y"],
    ["a definition whose address another link has", "[b](/app/x)\n\n[Note]: /app/x", "b\n[Note]: /app/x"],
    ["the words behind a code fence", "``` read this\nb\n```", "read this\nb"],
  ])("keeps %s", (_name, source, words) => {
    expect(plainTextOf(source)).toBe(words);
    expect(withoutSpace(pageText(source))).toBe(withoutSpace(words));
  });

  it("shows every word of mixed Markdown, and the same words in the search text", () => {
    const pieces = [
      "*", "**", "_", "__", "~~", "`", "``", "[", "]", "(", ")", "](", "![", "<b>", "<a ", "</a>", "<pre>", "<!--", "-->", "<div>\n", "\n", "\n\n", "\n    ", "\n  ",
      "> ", "- ", "1. ", "- [ ] ", "- [x] ", "# ", "\n---\n", "\n===\n", "```\n", "\n```", "|", "|", "\n|-|-|\n", "\n|-|\n", "\\", "&amp;", "  \n", "\t", "\r\n", "\n[z]: ", "[z]", " ",
      "](/app/x)", "](https://a.example/)", "](/api/x)", "<https://a.example/>",
    ];
    let state = 1;
    const random = (below: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor(((state >>> 8) / 0x1000000) * below);
    };
    for (let round = 0; round < 5000; round += 1) {
      let words = 0;
      const source = Array.from({ length: 3 + random(20) }, () => (pieces[random(pieces.length)] ?? "") + (random(2) ? `w${words++}q` : "")).join("");
      const text = pageText(source);
      expect(withoutSpace(plainTextOf(source)), JSON.stringify(source)).toBe(withoutSpace(text));
      // Only the address and title of a link or image are not words of the page.
      const addresses = JSON.stringify(new Lexer().lex(source), (key, value: unknown) =>
        key === "text" || key === "raw" || (value as { type?: string } | null)?.type === "def" ? undefined : value,
      );
      for (let word = 0; word < words; word += 1) {
        if (!text.includes(`w${word}q`)) expect(addresses, JSON.stringify(source)).toContain(`w${word}q`);
      }
    }
  });
});

describe("limits", () => {
  const nestedList = (levels: number) => Array.from({ length: levels }, (_, level) => `${"  ".repeat(level)}- a`).join("\n");

  it.each([
    ["quotes", (levels: number) => `${"> ".repeat(levels)}a`],
    ["lists", nestedList],
    ["quotes, a list and emphasis", (levels: number) => `${"> ".repeat(levels - 3)}- **a *b* c**`],
    ["emphasis", (levels: number) => `${"*a **b ".repeat(levels / 2)}c${"** *".repeat(levels / 2).replaceAll(" ", "")}`],
  ])("shows 12 levels of %s, and two more as plain source", (_name, nest) => {
    expect(MAX_LEVELS).toBe(12);
    expect(readMarkdown(nest(12))).not.toBeNull();
    expectWholeSource(nest(14));
  });

  it.each(["> a", "- a", "*a*", "**a**", "~~a~~", "[a](/app/x)", "![a](/app/x)"])("counts %s as one level", (inner) => {
    expect(readMarkdown(`${"> ".repeat(11)}${inner}`)).not.toBeNull();
    expectWholeSource(`${"> ".repeat(12)}${inner}`);
  });

  it("adds the levels of blocks and of the words in them", () => {
    expect(readMarkdown(`${"> ".repeat(10)}- *a*`)).not.toBeNull();
    expectWholeSource(`${"> ".repeat(11)}- *a*`);
  });

  it("shows a text over the token budget as plain source", () => {
    // A paragraph and its text are two tokens, the blank line between two is one.
    const paragraphs = (count: number) => Array.from({ length: count }, () => "a").join("\n\n");
    const most = Math.floor((MAX_TOKENS + 1) / 3);
    expect(readMarkdown(paragraphs(most))).toHaveLength(most);
    expectWholeSource(paragraphs(most + 1));
    // Items, their lines and their texts, and the cells of a table, count too.
    const items = (count: number) => Array.from({ length: count }, () => "- a").join("\n");
    expect(readMarkdown(items(Math.floor((MAX_TOKENS - 1) / 3)))).toHaveLength(1);
    expectWholeSource(items(Math.floor((MAX_TOKENS - 1) / 3) + 1));
    const table = (cells: number) => `|a|\n|-|${"\n|b|".repeat(cells - 1)}`;
    expect(readMarkdown(table((MAX_TOKENS - 2) / 2))).toHaveLength(1);
    expectWholeSource(table(MAX_TOKENS / 2));
    // Empty cells at the end count as well.
    const rulesAndTable = (rules: number) => `${"***\n".repeat(rules)}|a|b|\n|-|-|${"\n|".repeat(50)}`;
    expect(readMarkdown(rulesAndTable(MAX_TOKENS - 105))).not.toBeNull();
    expectWholeSource(rulesAndTable(MAX_TOKENS - 104));
  });

  it("stops at a table of millions of empty cells before it is built", () => {
    const columns = 6000;
    const source = `${"|a".repeat(columns)}\n${"|-".repeat(columns)}\n${"b\n".repeat(13_000)}`;
    const started = performance.now();
    expectWholeSource(source);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("stops the lexer at the 13th level instead of running until the call stack is full", () => {
    const blockRuns = vi.spyOn(Lexer.prototype, "blockTokens");
    const inlineRuns = vi.spyOn(Lexer.prototype, "inlineTokens");
    // `expectWholeSource` reads the text four times.
    const most = 4 * (MAX_LEVELS + 1);
    try {
      expectWholeSource(`${"- ".repeat(1000)}a`);
      expect(blockRuns.mock.calls.length).toBeLessThanOrEqual(most);
      expectWholeSource("*a ".repeat(300) + "a* ".repeat(300));
      expect(inlineRuns.mock.calls.length).toBeLessThanOrEqual(most);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each(["blockTokens", "inlineTokens"] as const)("shows the plain source after an error in %s of the lexer", (step) => {
    const source = "a **b** [c](/app/x)";
    expect(readMarkdown(source)).not.toBeNull();
    const failing = vi.spyOn(Lexer.prototype, step).mockImplementation(() => {
      throw new Error("Infinite loop on byte: 97");
    });
    try {
      expectWholeSource(source);
      expect(failing).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  const filled = (piece: string, rest = "") => piece.repeat(Math.floor((SIZE - rest.length) / piece.length)) + rest;
  const half = (open: string, close: string) => open.repeat(SIZE / 2 / open.length) + close.repeat(SIZE / 2 / close.length);
  it.each<[name: string, source: string]>([
    ["open brackets", filled("[")],
    ["brackets", half("[", "]")],
    ["open links", filled("[a](b", ")")],
    ["images in links", filled("[![")],
    ["stars", filled("*", "a")],
    ["open emphasis", filled("**a *b")],
    ["emphasis in emphasis", "*a ".repeat(8000) + "a* ".repeat(8000)],
    ["strong and emphasis", "*a **b ".repeat(3500) + "c** d* ".repeat(3500)],
    ["strike", filled("~~a\\")],
    ["strike and emphasis", filled("~a _")],
    ["underscores", filled("__a ")],
    ["list marks in one line", filled("- ", "a")],
    ["mixed list marks", filled("+ - * ")],
    ["numbered marks", filled("1. ")],
    ["a list in a list", nestedList(220)],
    ["list items", filled("- a\n")],
    ["an item of many lines", `- a\n${filled("a\n").slice(4)}`],
    ["quote marks", filled(">")],
    ["quotes and lazy lines", filled("> - a\nb\n")],
    ["quoted list marks and lazy lines", filled(">-\nb\n")],
    ["open instructions in link labels", `${"[".repeat(11)}${"<?".repeat(24_000)}${"](/app/x)".repeat(11)}`],
    ["open comments in image labels", `${"![".repeat(11)}${"<!--".repeat(12_000)}${"](/app/x)".repeat(11)}`],
    ["backticks in link labels", `${"[".repeat(11)}${"`".repeat(48_000)}${"](/app/x)".repeat(11)}`],
    ["brackets after an address", `https://a.example/${filled(")").slice(20)}`],
    ["character references after an address", `https://a.example/${filled("&a;").slice(20)}`],
    // Tried again because the clock also counts what else the machine does.
  ])("renders 50,000 characters of %s within 1 second", { retry: 2 }, (_name, source) => {
    expect(source.length).toBeLessThanOrEqual(SIZE);
    const started = performance.now();
    const html = render(source);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(html.length).toBeGreaterThan(100);
  });

  it.each([
    ["brackets", `https://a.example/${")".repeat(49_980)}`],
    ["character references", `https://a.example/${"&a;".repeat(16_660)}`],
    ["mixed marks", `https://a.example/${")*&a;.".repeat(8_330)}`],
    ["brackets before an open one", `https://a.example/${")".repeat(49_980)}(`],
    ["stars before an open bracket and a word", `https://a.example/${"*".repeat(49_970)}(tail`],
    ["character references before an open bracket", `https://a.example/${"&a;".repeat(16_660)}(`],
    ["addresses cut off by an open bracket", "http://a.b(".repeat(4_500)],
    ["short addresses before a long tail", `${"www.a.b(".repeat(3_000)}${"x".repeat(26_000)}`],
  ])("shows the source of an address with %s", (_name, source) => {
    expect(source.length).toBeLessThanOrEqual(SIZE);
    expect(readMarkdown(source)).toBeNull();
  });

  it.each([
    ["no domain", `${"www.!".repeat(9_999)}x`],
    ["a link around them", `[${"www.a".repeat(9_990)}](/app/x)`],
  ])("reads 50,000 characters of addresses with %s within 1 second", { retry: 2 }, (_name, source) => {
    const started = performance.now();
    expect(readMarkdown(source)).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("still links a long address with 40 marks behind it, 24 long addresses and 400 short ones", () => {
    const address = `https://a.example/${"b".repeat(1981)}`;
    expect(render(`${address}${")".repeat(40)}`)).toContain(`href="${address}"`);
    expect(render(`${address}. `.repeat(24)).split(`href="${address}"`)).toHaveLength(25);
    expect(render("https://a.example/b). ".repeat(400)).split('href="https://a.example/b"')).toHaveLength(401);
  });

  it.each(["`b` a ", "<!-- b --> a ", "<?b?> a "])("still renders one long paragraph of %j", (piece) => {
    // Behind a word, because a comment at the start of a line is a block.
    expect(readMarkdown(`a ${filled(piece)}`)).toHaveLength(1);
  });

  it.each(["<?", "<!--", "<![CDATA[", "<!a ", "``a```"])("shows thousands of %j without an end as plain source", (piece) => {
    expectWholeSource(`a ${filled(piece)}`);
  });

  it("still renders a long and ordinary document", () => {
    const section = "## Step\n\nOpen **the page** and *check* the [list](/app/x) with ~~old~~ new values.\n\n- one\n- two\n\n|a|b|\n|-|-|\n|1|2|\n\n";
    const nodes = readMarkdown(section.repeat(Math.floor(SIZE / section.length)));
    expect(nodes?.length).toBeGreaterThan(1500);
  });
});
