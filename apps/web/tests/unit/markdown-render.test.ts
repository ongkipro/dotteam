import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownText } from "../../src/components/markdown/markdown-text";
import { safeLink } from "../../src/lib/markdown/markdown-link";
import { plainTextOf } from "../../src/lib/markdown/plain-text";

// `ui.markdown` (TASK-206): what a Markdown text may become on a page. Every
// tag and attribute of the output is compared with a list, because a text is
// hostile until proven otherwise.

const ORIGIN = "https://dotteam.test";

function render(source: string): string {
  return renderToStaticMarkup(createElement(MarkdownText, { source, origin: ORIGIN }));
}

/** The output without the outer `div` and without classes. */
function tree(source: string): string {
  return render(source)
    .replace(/ class="[^"]*"/g, "")
    .replace(/^<div data-slot="markdown-text">|<\/div>$/g, "");
}

const ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  a: ["href", "rel", "target", "title"],
  div: ["data-slot", "role", "aria-label", "tabindex"],
  input: ["type", "disabled", "readOnly", "aria-label", "checked"],
  ol: ["start"],
  p: ["data-slot"],
  th: ["scope"],
  ...Object.fromEntries(
    ["blockquote", "br", "code", "del", "em", "h2", "h3", "h4", "h5", "h6", "hr", "li", "pre", "strong", "table", "tbody", "td", "thead", "tr", "ul"].map(
      (tag) => [tag, []],
    ),
  ),
};

/** React escapes exactly these characters in text and values. */
function unescape(html: string): string {
  return html.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}

/** The words a reader sees, without the spaces between blocks. */
function pageWords(source: string): string {
  return withoutSpace(unescape(render(source).replace(/<[^>]*>/g, "")));
}

const withoutSpace = (text: string) => text.replace(/\s/g, "");

/** Every `href` of the output. Fails on a tag or attribute outside the list, an unsafe address or a link in a link. */
function checkedLinks(source: string): string[] {
  const hrefs: string[] = [];
  let openLinks = 0;
  // React escapes `<` and `"` in text and values, so each `<` starts a tag.
  for (const [tag, closing, name = "", rest = ""] of render(source).matchAll(/<(\/?)([a-zA-Z0-9]*)([^>]*)>/g)) {
    expect(Object.keys(ALLOWED_ATTRIBUTES), `${tag} from ${source}`).toContain(name);
    if (name === "a") openLinks += closing ? -1 : 1;
    expect(openLinks, `link in a link from ${source}`).toBeLessThanOrEqual(1);
    const attributes = new Map([...rest.matchAll(/([^\s"=/]+)="([^"]*)"/g)].map(([, key = "", value = ""]) => [key, unescape(value)]));
    expect(rest.replace(/([^\s"=/]+)="([^"]*)"/g, "").replace(/[\s/]/g, ""), tag).toBe("");
    for (const attribute of attributes.keys()) {
      expect([...(ALLOWED_ATTRIBUTES[name] ?? []), "class"], `${tag} from ${source}`).toContain(attribute);
    }
    if (name !== "a" || closing) continue;
    const href = attributes.get("href") ?? "";
    hrefs.push(href);
    const url = new URL(href, ORIGIN);
    if (url.origin === ORIGIN) {
      // Ours: short, already normalized, and only in the two open places.
      expect(href, source).toBe(`${url.pathname}${url.search}${url.hash}`);
      expect(decodeURIComponent(url.pathname), source).toMatch(/^\/(?:app|files)\/(?!.*(?:\\|\/\.\.?(?:\/|$)))/);
    } else {
      expect(href, source).toBe(url.href);
      expect(["https:", "mailto:"], source).toContain(url.protocol);
      expect(attributes.get("rel"), source).toBe("noopener noreferrer");
    }
  }
  return hrefs;
}

/** `[source, words on the page, links]` */
const HOSTILE: [source: string, words: string, links?: string[]][] = [
  // Raw HTML is text.
  ["<script>alert(1)</script>", "<script>alert(1)</script>"],
  ["a <script src=https://evil.example/x.js></script>", "a <script src=https://evil.example/x.js></script>"],
  ["<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"],
  ["a <img src=x onerror=alert(1)> b", "a <img src=x onerror=alert(1)> b"],
  ["<svg onload=alert(1)><style>*{}</style>", "<svg onload=alert(1)><style>*{}</style>"],
  ["<iframe srcdoc='<b>'></iframe>", "<iframe srcdoc='<b>'></iframe>"],
  ['<a href="javascript:alert(1)">x</a>', '<a href="javascript:alert(1)">x</a>'],
  ["<!-- hidden --> <!--><img src=x>-->", "<!-- hidden --> <!--><img src=x>-->"],
  ["&lt;img src=x onerror=alert(1)&gt; &#60;b&#62;", "<img src=x onerror=alert(1)> <b>"],
  ["&amp;lt;b&amp;gt;", "&lt;b&gt;"],
  ["```\"><img/onerror=x\n</code><script>\n```", "\"><img/onerror=x\n</code><script>"],
  // Schemes.
  ["[a](javascript:alert(1))", "a"],
  ["[a](JaVaScRiPt:alert(1))", "a"],
  ["[a](<javascript:alert(1)>)", "a"],
  ["[a](< javascript:alert(1)>)", "a"],
  ["[a](javascript&#58;alert(1))", "a"],
  ["[a](&#x6a;avascript&colon;alert(1))", "a"],
  ["[a](&amp;#106;avascript:alert(1))", "a"],
  ["[a](java&#9;script:alert(1))", "a"],
  ["[a](java&#10;script:alert(1))", "a"],
  ["[a](&#1;javascript:alert(1))", "a"],
  ["[a](%6aavascript:alert(1))", "a"],
  ["[a](javascript\\:alert(1))", "a"],
  ["![a](javascript:alert(1))", "a"],
  ["![a](data:image/svg+xml;base64,PHN2Zz4=)", "a"],
  ["[a](data:text/html,<script>alert(1)</script>)", "a"],
  ["[a](vbscript:msgbox(1))", "a"],
  ["[a](blob:https://dotteam.test/1)", "a"],
  ["[a](http://evil.example/)", "a"],
  ["<javascript:alert(1)>", "javascript:alert(1)"],
  ["www.evil.example http://evil.example", "www.evil.example http://evil.example"],
  // Other hosts and other parts of ours.
  ["[a](/\\evil.example/app/)", "a"],
  ["[a](/\\\\evil.example/app/)", "a"],
  ["[a](/&#92;evil.example/app/)", "a"],
  ["[a](\\/\\/evil.example/app/)", "a"],
  ["[a](//evil.example/app/)", "a"],
  ["[a](//dotteam.test/app/x)", "a"],
  ["[a](&#47;/evil.example/app/)", "a"],
  ["[a](/&#9;/evil.example/app/)", "a"],
  ["[a](/api/v1/x)", "a"],
  ["[a](/app/../api/v1/x)", "a"],
  ["[a](/app/%2e%2e/api/v1/x)", "a"],
  ["[a](/files/..%2fapi/v1/x)", "a"],
  ["[a](/files/%5C..%5capi)", "a"],
  ["[a](https://dotteam.test/app/../api/v1/x)", "a"],
  ["[a](https://dotteam.test/&#37;61pi/v1/x)", "a"],
  ["[a](https://dotteam.test/app/..%2fapi/v1/x)", "a"],
  ["[a](https://dotteam.test//api/v1/x)", "a"],
  ["[a](https:/api/v1/x)", "a", ["https://api/v1/x"]],
  ["[a](https://dotteam.test@evil.example/)", "a"],
  ["[a](foo/bar) [b](#x) [c](?x) [d](/app) [e](/application/x)", "a b c d e"],
  ["[a](/app/\u0001x) [b](</app/\u0085x>)", "[a](/app/\u0001x) b"],
  ["[a](</app/\u0001x>) [b](</app/\u007fx>)", "a b"],
  ["[a](/&#9;/dotteam.test/app/x)", "a"],
  // Attributes, links in links, images.
  ['[a](/app/x "\\" onclick=\\"alert(1)")', "a", ["/app/x"]],
  ['[a](/app/x"onclick="alert(1))', "a", ["/app/x%22onclick=%22alert(1)"]],
  ["[a [b](/app/b) c](/app/a)", "[a b c](/app/a)", ["/app/b"]],
  ["[a <https://b.example/> c](/app/a)", "a https://b.example/ c", ["/app/a"]],
  ["[![a](https://img.example/x.png)](/app/a)", "a", ["/app/a"]],
  ["[![a [b](/app/b)](/app/i)](/app/a)", "a b", ["/app/a"]],
  ["![a [b](/app/b) <img>](https://img.example/x.png)", "a b <img>", ["https://img.example/x.png"]],
  ["[a][x] ![b][x] [x]\n\n[x]: javascript:alert(1)", "a b x"],
  ["[a][x]\n\n[x]: /app/ok\n[x]: javascript:alert(1)", "a\n[x]: javascript:alert(1)", ["/app/ok"]],
  ["[__proto__] [constructor][toString]", "[proto] [constructor][toString]"],
];

describe("hostile Markdown", () => {
  it.each(HOSTILE)("%j", (source, words, links = []) => {
    expect(checkedLinks(source)).toEqual(links);
    expect(pageWords(source)).toBe(withoutSpace(words));
    expect(plainTextOf(source)).toBe(words);
  });

  it("stays harmless however the pieces are put together", () => {
    const pieces = [...HOSTILE.map(([source]) => source), "[", "](", ")", "![", "]", "*", "**", "_", "~~", "`", "\n", "\n\n", "> ", "- ", "- [ ] ", "|", "\n|-|\n", "<", ">", "\\", "[x]: "];
    const random = seededRandom(206);
    for (let round = 0; round < 3000; round += 1) {
      const source = Array.from({ length: 2 + Math.floor(random() * 8) }, () => pieces[Math.floor(random() * pieces.length)]).join("");
      checkedLinks(source);
      expect(pageWords(source), source).toBe(withoutSpace(plainTextOf(source)));
    }
  });
});

describe("safeLink", () => {
  it.each([
    ["https://example.test/a?b=1#c", { href: "https://example.test/a?b=1#c", foreign: true }],
    ["HTTPS://Example.test", { href: "https://example.test/", foreign: true }],
    ["mailto:ana@example.test", { href: "mailto:ana@example.test", foreign: true }],
    ["/app/tasks/1?tab=x#y", { href: "/app/tasks/1?tab=x#y", foreign: false }],
    // Written without the slash it would depend on the page the reader is on.
    ["app/tasks", { href: "/app/tasks", foreign: false }],
    ["/files/a b", { href: "/files/a%20b", foreign: false }],
    ["/x/../files/1", { href: "/files/1", foreign: false }],
    ["https://dotteam.test/app/x", { href: "/app/x", foreign: false }],
    ["https://DOTTEAM.test:443/files/1?a=b#c", { href: "/files/1?a=b#c", foreign: false }],
    ["https://dotteam.test.evil.example/api/x", { href: "https://dotteam.test.evil.example/api/x", foreign: true }],
    ["http://dotteam.test/app/x", null],
    [" https://evil.example/app/", null],
    [" //evil.example/app/", null],
    ["ftp://example.test/app/", null],
    ["https://", null],
    ["/app/a\\b", null],
    ["https://example.test\\@evil.example/", null],
    ["", null],
  ])("%j", (target, link) => {
    expect(safeLink(target, ORIGIN)).toEqual(link);
  });

  it.each([
    "/api/v1/x", "/api", "/api?x=1", "//api/v1/x", "/%61pi/v1/x", "/api%2fv1/x", "/app/..%2fapi/v1/x", "/app/..%5Capi/v1/x",
    "/app/../api/v1/x", "/app/%2e%2e/api/v1/x", "/app", "/admin", "/",
  ])("refuses our %s, short and in full", (path) => {
    expect(safeLink(path, ORIGIN)).toBeNull();
    expect(safeLink(`${ORIGIN}${path}`, ORIGIN)).toBeNull();
  });

  it("refuses every control character before the parser drops or encodes it", () => {
    const controls = Array.from({ length: 0xa0 }, (_, code) => code).filter((code) => code < 0x20 || code > 0x7e);
    expect(controls).toHaveLength(65);
    for (const control of controls.map((code) => String.fromCharCode(code))) {
      for (const target of [`/app/${control}x`, `https://example.test/a${control}b`, `/${control}/dotteam.test/app/x`, `${control}/app/x`]) {
        expect(safeLink(target, ORIGIN), JSON.stringify(target)).toBeNull();
      }
    }
  });

  it("reads short links against the origin it is given", () => {
    expect(safeLink("/app/x", "http://localhost:5173")).toEqual({ href: "/app/x", foreign: false });
    expect(safeLink("https://dotteam.test/api/x", "http://localhost:5173")?.foreign).toBe(true);
  });
});

describe("supported Markdown", () => {
  it.each([
    ["headings from level 2", "# A\n\n## B\n\n### C\n\n#### D\n\n##### E\n\n###### F\n\nG\n===", "<h2>A</h2><h3>B</h3><h4>C</h4><h5>D</h5><h6>E</h6><h6>F</h6><h2>G</h2>"],
    ["a heading without words", "##", "<p>##</p>"],
    ["paragraphs and line breaks", "a  \nb\\\nc\nd\n\ne", "<p>a<br/>b<br/>c\nd</p><p>e</p>"],
    ["strong, emphasis, strike and code", "**a** *b* ~~c~~ `d<&amp;`", "<p><strong>a</strong> <em>b</em> <del>c</del> <code>d&lt;&amp;amp;</code></p>"],
    ["a bullet list in a list", "- a\n- b\n  - c", "<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>"],
    ["a numbered list and its start", "3. a\n4. b", '<ol start="3"><li>a</li><li>b</li></ol>'],
    ["a list with paragraphs", "- a\n\n- b", "<ul><li><p>a</p></li><li><p>b</p></li></ul>"],
    [
      "task marks",
      "- [ ] a\n- [x] b",
      '<ul><li><input type="checkbox" disabled="" readOnly="" aria-label="Not done"/>a</li><li><input type="checkbox" disabled="" readOnly="" aria-label="Done" checked=""/>b</li></ul>',
    ],
    [
      "a table",
      "| a | b |\n|:-:|---|\n| 1 | x\\|y |\n| 2 |",
      '<div role="region" aria-label="Table" tabindex="0"><table><thead><tr><th scope="col">a</th><th scope="col">b</th></tr></thead><tbody><tr><td>1</td><td>x|y</td></tr><tr><td>2</td><td></td></tr></tbody></table></div>',
    ],
    ["a quote", "> a\n> > b", "<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>"],
    ["a code block with its label", "```sql\nselect 1 < 2;\n```", "<div><p>sql</p><pre><code>select 1 &lt; 2;</code></pre></div>"],
    ["an indented code block", "    a\n      b", "<div><pre><code>a\n  b</code></pre></div>"],
    ["a rule", "a\n\n---\n\nb", "<p>a</p><hr/><p>b</p>"],
    ["an own link", '[a **b**](/app/x "T")', '<p><a href="/app/x" title="T">a <strong>b</strong></a></p>'],
    ["a foreign link", "[a](https://example.test/?a=1&amp;b=2)", '<p><a href="https://example.test/?a=1&amp;b=2" rel="noopener noreferrer" target="_blank">a</a></p>'],
    ["a mail link", "<ana@example.test>", '<p><a href="mailto:ana@example.test" rel="noopener noreferrer">ana@example.test</a></p>'],
    ["a bare address as typed", "https://example.test/?a&amp;b", '<p><a href="https://example.test/?a&amp;amp;b" rel="noopener noreferrer" target="_blank">https://example.test/?a&amp;amp;b</a></p>'],
    ["an image as a link", "![a *b*](/files/1)", '<p><a href="/files/1">a b</a></p>'],
    ["a link without a visible label", "[](/app/x) [\u200b](https://example.test/) ![](/api/x)", '<p><a href="/app/x">/app/x</a> <a href="https://example.test/" rel="noopener noreferrer" target="_blank">https://example.test/</a> /api/x</p>'],
    ["escapes and references", "\\*a\\* \\&lt; &copy; &bogus; &#0; &#7; &#xD800;", "<p>*a* &amp;lt; © &amp;bogus; \ufffd &amp;#7; \ufffd</p>"],
    ["raw HTML as typed", "<div>\n&amp;\n</div>\n\na <b>c</b>", "<p>&lt;div&gt;\n&amp;amp;\n&lt;/div&gt;</p><p>a &lt;b&gt;c&lt;/b&gt;</p>"],
    ["a used definition", "[a][b]\n\n[b]: /app/x", '<p><a href="/app/x">a</a></p>'],
  ])("renders %s", (_name, source, expected) => {
    expect(tree(source)).toBe(expected);
  });

  it("aligns table cells by their column", () => {
    const html = render("|a|b|c|\n|:-|:-:|-:|\n|1|2|3|");
    expect([...html.matchAll(/<t[hd][^>]*(text-(?:left|center|right))/g)].map((match) => match[1])).toEqual([
      "text-left", "text-center", "text-right", "text-left", "text-center", "text-right",
    ]);
  });

  it("uses the address of the page when no origin is given", () => {
    const page = globalThis as { location?: unknown };
    page.location = { origin: ORIGIN };
    try {
      expect(renderToStaticMarkup(createElement(MarkdownText, { source: "[a](https://dotteam.test/app/x)" }))).toMatch(
        /<a href="\/app\/x" class="[^"]*">a<\/a>/,
      );
    } finally {
      delete page.location;
    }
  });
});

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) / 0x1000000;
  };
}
