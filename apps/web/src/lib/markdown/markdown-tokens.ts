import { Lexer, type MarkedToken, Tokenizer, type Token, type Tokens, type TokensList } from "marked";

// Safe Markdown reading (`ui.markdown`, TASK-206, B06-L1-06). The only file
// that imports `marked`, and only its lexer: the parser and renderer, which
// build HTML strings, are never called. The lexer's tokens become the small
// tree below; the page (`components/markdown/markdown-text.ts`) and
// `plainTextOf()` both read that tree, so they show the same words.
//
// Raw HTML is text here. A text no reader may lose is kept as `source`: HTML
// blocks, a table row with more cells than its header, and a link definition
// that no link uses (`[Note]: urgent`).

export type MarkdownNode =
  | { kind: "text" | "code"; text: string }
  | { kind: "break" | "rule" }
  | { kind: "task"; done: boolean }
  | { kind: "strong" | "emphasis" | "strike" | "quote"; children: MarkdownNode[] }
  /** `target` is as written and not checked: only `safeLink()` may turn it into an `href`. */
  | { kind: "link"; target: string; title: string | null; children: MarkdownNode[] }
  /** `level` 2 to 6: the page title is the only level 1. */
  | { kind: "heading"; level: number; children: MarkdownNode[] }
  /** `tight`: a line of a list item without a paragraph of its own. */
  | { kind: "paragraph"; tight: boolean; children: MarkdownNode[] }
  /** `start` is `null` for a bullet list. */
  | { kind: "list"; start: number | null; items: MarkdownNode[][] }
  | { kind: "codeBlock"; info: string; text: string }
  | { kind: "table"; align: ("left" | "center" | "right" | null)[]; header: MarkdownNode[][]; rows: MarkdownNode[][][] }
  | { kind: "source"; text: string };

/** Quotes, lists, emphasis and links inside each other. One level more shows the plain source. */
export const MAX_LEVELS = 12;
/** Tokens, list items and table cells of one text. One more shows the plain source. */
export const MAX_TOKENS = 20_000;
/**
 * Characters the lexer may look ahead, all times together, for the end of
 * emphasis, strike, code, a list line, a comment or an address. `marked` 18.4.1 looks again from
 * every mark or line, so 50,000 characters can cost seconds; a counted limit, unlike a
 * clock, gives the page and the search text the same answer.
 */
const MAX_LOOKAHEAD = 10_000_000;

class TooMuchMarkdown extends Error {}

class BoundedTokenizer extends Tokenizer {
  private lookahead = 0;

  charge(length: number): void {
    this.lookahead += length;
    if (this.lookahead > MAX_LOOKAHEAD) throw new TooMuchMarkdown();
  }

  override emStrong(src: string, maskedSrc: string, prevChar?: string): Tokens.Em | Tokens.Strong | undefined {
    if (src.startsWith("*") || src.startsWith("_")) this.charge(src.length);
    return super.emStrong(src, maskedSrc, prevChar);
  }

  override del(src: string, maskedSrc: string, prevChar?: string): Tokens.Del | undefined {
    if (src.startsWith("~")) this.charge(src.length);
    return super.del(src, maskedSrc, prevChar);
  }

  override list(src: string): Tokens.List | undefined {
    const token = super.list(src);
    // A quote reads its list once more for every line that continues it.
    if (token && this.lexer.state.inBlockquote) this.charge(src.length);
    return token;
  }

  override lheading(src: string): Tokens.Heading | undefined {
    if (!this.lexer.state.top) this.charge(src.length);
    return super.lheading(src);
  }

  override url(src: string): Tokens.Link | undefined {
    if (!this.lexer.state.inLink) {
      // Every address is read to its end, although `(` may cut it off early. Behind the
      // cut the marks are taken off one by one, with the whole address read again each time.
      const address = /^(?:https?:\/\/|ftp:\/\/|www\.)[a-z0-9-][^\s<]*/i.exec(src)?.[0] ?? "";
      this.charge(address.length * (1 + longestRunOfMarks(address)));
    }
    return super.url(src);
  }
}

/** The most marks and character references (`&amp;`) in a row: `marked` takes off no more of an address. */
function longestRunOfMarks(address: string): number {
  let longest = 0;
  for (const [run] of address.matchAll(/(?:[?!.,:;*_'"~)]|&[a-z0-9]+;)+/gi)) {
    longest = Math.max(longest, run.replace(/&[a-z0-9]+;/gi, ";").length);
  }
  return longest;
}

/** Inline HTML that runs to a closing mark, and that mark. */
const OPEN_ENDED_HTML: readonly [open: RegExp, close: string][] = [
  [/<\?/g, "?>"],
  [/<!--/g, "-->"],
  [/<!\[CDATA\[/g, "]]>"],
  [/<![a-z]/gi, ">"],
];

/** Stops while lexing, before deep nesting or a table of millions of empty cells costs time and memory. */
class BoundedLexer extends Lexer {
  private level = 0;
  private inlineRuns = 0;
  private readonly bounds: BoundedTokenizer;

  constructor() {
    // Own options and tokenizer: nothing depends on the global `marked` state.
    const tokenizer = new BoundedTokenizer();
    super({ gfm: true, tokenizer });
    this.bounds = tokenizer;
  }

  private nested<Result>(run: () => Result): Result {
    // The outermost run is no level of its own.
    if (this.level > MAX_LEVELS) throw new TooMuchMarkdown();
    this.level += 1;
    try {
      return run();
    } finally {
      this.level -= 1;
    }
  }

  override blockTokens(src: string, tokens?: Token[], lastParagraphClipped?: boolean): TokensList {
    return this.nested(() => super.blockTokens(src, tokens as TokensList, lastParagraphClipped) as TokensList);
  }

  override inlineTokens(src: string, tokens?: Token[]): Token[] {
    // Behind the last closing mark each opening one is searched to the end, in
    // every link label around it again.
    for (const [open, close] of OPEN_ENDED_HTML) {
      const closed = src.lastIndexOf(close) + 1;
      for (const match of src.slice(closed).matchAll(open)) this.bounds.charge(src.length - closed - match.index);
    }
    // In a link label a code span is searched again from every backtick of a run.
    for (const { 0: run, index } of src.matchAll(/`{2,}/g)) this.bounds.charge(run.length * (src.length - index));
    return this.nested(() => super.inlineTokens(src, tokens));
  }

  override inline(src: string, tokens?: Token[]): Token[] {
    this.inlineRuns += 1;
    if (this.inlineRuns > MAX_TOKENS) throw new TooMuchMarkdown();
    return super.inline(src, tokens);
  }
}

/** The tree of a Markdown text, or `null` when it is too deep, too large or not readable: show the source. */
export function readMarkdown(source: string): MarkdownNode[] | null {
  try {
    const tokens = new BoundedLexer().lex(source);
    const usedDefinitions = new Set<string>();
    measure(tokens, 0, { count: 0 }, usedDefinitions);
    return nodesOf(tokens, { usedDefinitions, inLink: false });
  } catch {
    // The limits above, "Infinite loop" of the lexer or a full call stack.
    return null;
  }
}

/** The text of nodes without any mark: their words as the page shows them, blocks and cells on their own lines. */
export function textOfNodes(nodes: readonly MarkdownNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
        case "code":
          return node.text;
        case "source":
          return `${node.text}\n`;
        case "codeBlock":
          return `${node.info === "" ? "" : `${node.info}\n`}${node.text}\n`;
        case "break":
          return "\n";
        case "rule":
        case "task":
          return "";
        case "strong":
        case "emphasis":
        case "strike":
        case "link":
        case "quote":
          return textOfNodes(node.children);
        case "heading":
        case "paragraph":
          return `${textOfNodes(node.children)}\n`;
        case "list":
          return node.items.map((item) => `${textOfNodes(item).trimEnd()}\n`).join("");
        case "table":
          return [node.header, ...node.rows].map((row) => `${row.map(textOfNodes).join("\t")}\n`).join("");
      }
    })
    .join("");
}

const LEVEL_TYPES = new Set(["blockquote", "list", "em", "strong", "del", "link", "image"]);

function definitionKey(link: { href: string; title?: string | null }): string {
  return `${link.href}\n${link.title ?? ""}`;
}

/** Applies both limits to the whole tree and notes which definitions a reference link (`[a]`, `[a][b]`) uses. */
function measure(tokens: readonly Token[], level: number, total: { count: number }, usedDefinitions: Set<string>): void {
  total.count += tokens.length;
  if (total.count > MAX_TOKENS) throw new TooMuchMarkdown();
  for (const token of tokens as readonly Tokens.Generic[]) {
    const inner = LEVEL_TYPES.has(token.type) ? level + 1 : level;
    if (inner > MAX_LEVELS) throw new TooMuchMarkdown();
    if ((token.type === "link" || token.type === "image") && token.raw.endsWith("]")) {
      usedDefinitions.add(definitionKey(token as Tokens.Link));
    }
    if (token.tokens) measure(token.tokens, inner, total, usedDefinitions);
    if (token.type === "list") measure((token as Tokens.List).items, inner, total, usedDefinitions);
    if (token.type === "table") {
      const { header, rows } = token as Tokens.Table;
      const cells = [header, ...rows].flat();
      total.count += cells.length;
      // Checked by the next call, also when a cell is empty.
      for (const cell of cells) measure(cell.tokens, inner, total, usedDefinitions);
    }
  }
}

type Context = { usedDefinitions: ReadonlySet<string>; inLink: boolean };

function nodesOf(tokens: readonly Token[], context: Context): MarkdownNode[] {
  return (tokens as readonly MarkedToken[]).flatMap((token) => nodeOf(token, context));
}

function nodeOf(token: MarkedToken, context: Context): MarkdownNode | MarkdownNode[] {
  switch (token.type) {
    case "space":
      return [];
    case "hr":
      return { kind: "rule" };
    case "br":
      return { kind: "break" };
    case "checkbox":
      return { kind: "task", done: token.checked };
    case "escape":
      return { kind: "text", text: token.text };
    case "text":
      // Lines of a list item. `text` of an inline token is half decoded for an
      // HTML renderer (`&` as `&amp;`), so inline text is read from the source.
      return token.tokens
        ? { kind: "paragraph", tight: true, children: nodesOf(token.tokens, context) }
        : { kind: "text", text: decodeReferences(token.raw) };
    case "html":
      return token.block ? { kind: "source", text: token.raw.trimEnd() } : { kind: "text", text: token.raw };
    case "codespan":
      return { kind: "code", text: token.text };
    case "code":
      return { kind: "codeBlock", info: decodeReferences(token.lang ?? ""), text: token.text };
    case "strong":
      return { kind: "strong", children: nodesOf(token.tokens, context) };
    case "em":
      return { kind: "emphasis", children: nodesOf(token.tokens, context) };
    case "del":
      return { kind: "strike", children: nodesOf(token.tokens, context) };
    case "blockquote":
      return { kind: "quote", children: nodesOf(token.tokens, context) };
    case "paragraph":
      return { kind: "paragraph", tight: false, children: nodesOf(token.tokens, context) };
    case "heading": {
      const children = nodesOf(token.tokens, context);
      // `##` alone names nothing: a paragraph with what was typed.
      return children.length === 0
        ? { kind: "source", text: token.raw }
        : { kind: "heading", level: Math.min(token.depth + 1, 6), children };
    }
    case "list":
      return {
        kind: "list",
        start: token.start === "" ? null : token.start,
        items: token.items.map((item) => nodesOf(item.tokens, context)),
      };
    case "table":
      return isWholeTable(token)
        ? {
            kind: "table",
            align: token.align,
            header: token.header.map((cell) => nodesOf(cell.tokens, context)),
            rows: token.rows.map((row) => row.map((cell) => nodesOf(cell.tokens, context))),
          }
        : { kind: "source", text: token.raw };
    case "def":
      return context.usedDefinitions.has(definitionKey(token)) ? [] : { kind: "source", text: token.raw };
    case "link":
    case "image":
      return linkOf(token, context);
    default:
      // A token this file does not know must not vanish.
      return { kind: "source", text: (token as Token).raw };
  }
}

function linkOf(token: Tokens.Link | Tokens.Image, context: Context): MarkdownNode | MarkdownNode[] {
  // The address of `<https://…>` and of a bare one is literal, like its label.
  const literal = token.type === "link" && token.autolink === true;
  const target = literal ? token.href : decodeReferences(token.href);
  let children: MarkdownNode[] = literal
    ? [{ kind: "text", text: token.text }]
    : nodesOf(token.tokens, { ...context, inLink: true });
  if (token.type === "image") children = [{ kind: "text", text: textOfNodes(children) }];
  // A label nobody can see (empty, spaces, zero-width characters) is replaced by the address.
  if (/^[\s\p{Cf}]*$/u.test(textOfNodes(children))) children = [{ kind: "text", text: target || token.raw }];
  if (context.inLink) return children;
  return { kind: "link", target, title: token.title ? decodeReferences(token.title) : null, children };
}

/** The lexer drops the cells a row has beyond its header. Compares all characters except cell marks and spaces. */
function isWholeTable(token: Tokens.Table): boolean {
  const characters = (text: string) => text.replace(/[\s|\\]/g, "");
  const [header = "", , ...rows] = token.raw.split("\n");
  const cells = [token.header, ...token.rows].flat().map((cell) => cell.text);
  return characters([header, ...rows].join("")) === characters(cells.join(""));
}

// The named references people type; the browser's own list is only reachable
// through its HTML parser. Any other name stays as typed.
const NAMED_REFERENCES = new Map(
  Object.entries({
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
    copy: "©", reg: "®", trade: "™", hellip: "…", ndash: "–", mdash: "—", bull: "•", middot: "·",
    lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
    larr: "←", rarr: "→", times: "×", divide: "÷", plusmn: "±", deg: "°", euro: "€", pound: "£", yen: "¥",
  }),
);

/** Character references (`&amp;`, `&#64;`, `&#x40;`) as characters, once: `&amp;lt;` is the text `&lt;`. */
function decodeReferences(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z]{2,6}));/g,
    (typed: string, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) return NAMED_REFERENCES.get(name) ?? typed;
      const code = decimal === undefined ? Number.parseInt(hex ?? "", 16) : Number.parseInt(decimal, 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
      const character = String.fromCodePoint(code);
      // A control character nobody may type is not made from a reference either.
      return /[^\P{Cc}\t\n\r]/u.test(character) ? typed : character;
    },
  );
}
