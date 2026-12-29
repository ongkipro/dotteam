import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };

// Source guards of `ui.markdown` (TASK-206): no HTML string anywhere in the
// app, one file that knows `marked`, and only its lexer.

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const TOKENS = "lib/markdown/markdown-tokens.ts";

const FILES = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .map((file) => ({ path: relative(SRC, file), source: readFileSync(file, "utf8") }));

function filesWith(pattern: RegExp): string[] {
  return FILES.filter(({ source }) => pattern.test(source)).map(({ path }) => path);
}

/** Every module name of `marked` in code, whatever the quotes or the kind of import. Comments may name it. */
function markedNames(source: string): string[] {
  const code = source.replace(/^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  return [...code.matchAll(/(["'`])(?:[^"'`\n]*\/)?marked(?:\/[^"'`\n]*)?\1/g)].map((match) => match[0]);
}

/** One plain named import is the only mention, and its values are the lexer and its tokenizer. */
function onlyLexer(source: string): boolean {
  const names = /^import \{([^}]*)\} from "marked";$/m.exec(source)?.[1]?.split(",").map((name) => name.trim()) ?? [];
  const values = names.filter((name) => name !== "" && !name.startsWith("type "));
  return markedNames(source).length === 1 && values.toSorted().join() === "Lexer,Tokenizer";
}

describe("Markdown source", () => {
  it("never makes or reads an HTML string", () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(filesWith(/dangerouslySetInnerHTML|\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML|createContextualFragment|\bDOMParser\b/)).toEqual([]);
  });

  it("names marked in one file only, and imports nothing but the lexer", () => {
    expect(FILES.filter(({ source }) => markedNames(source).length > 0).map(({ path }) => path)).toEqual([TOKENS]);
    expect(onlyLexer(FILES.find(({ path }) => path === TOKENS)?.source ?? "")).toBe(true);
  });

  it.each([
    'import marked from "marked";',
    'import * as m from "marked";',
    'import m, { Lexer } from "marked";',
    "import { parse } from 'marked';",
    'import { Lexer as L, parse } from "marked";',
    'import "marked";',
    'import { x } from "marked/lib/marked.esm.js";',
    'import x from "../../../node_modules/marked/lib/marked.esm.js";',
    'const m = await import("marked");',
    "const m = await import(`marked`);",
    'const m = require("marked");',
    'export * from "marked";',
    'export { parse } from "marked";',
  ])("finds %s", (added) => {
    expect(markedNames(added)).toHaveLength(1);
    expect(onlyLexer(added)).toBe(false);
    expect(onlyLexer(`import { Lexer, type Token, Tokenizer } from "marked";\n${added}`)).toBe(false);
  });

  it("pins marked to one exact version", () => {
    expect(packageJson.dependencies.marked).toBe("18.4.1");
  });
});
