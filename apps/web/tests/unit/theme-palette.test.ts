import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SPEC_PATH = new URL("../../../../docs/spec/03-design-system.md", import.meta.url);
const THEME_PATH = new URL("../../src/app/styles/theme.css", import.meta.url);
const CLIENT_SOURCE_DIR = new URL("../../src/app/", import.meta.url);
const BRAND_DIR = new URL("../../public/brand/", import.meta.url);

const HEX_LITERAL = /#[0-9a-fA-F]{3,8}\b/g;
const COLOR_DECLARATION = /--color-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g;

/** `docs/spec/03` "Token | Value" table as token slug (`control boundary` → `control-boundary`) → uppercase hex. */
function parseSpecTokenTable(markdown: string): Map<string, string> {
  const lines = markdown.split("\n");
  const header = lines.findIndex((line) => /^\|\s*Token\s*\|\s*Value\s*\|$/.test(line.trim()));
  if (header === -1) {
    throw new Error("docs/spec/03 has no `| Token | Value |` table");
  }
  const tokens = new Map<string, string>();
  for (const line of lines.slice(header + 2)) {
    const row = /^\|\s*([^|]+?)\s*\|\s*(#[0-9A-Fa-f]{6})\s*\|$/.exec(line.trim());
    if (!row) {
      break;
    }
    tokens.set(row[1]!.toLowerCase().replace(/\s+/g, "-"), row[2]!.toUpperCase());
  }
  return tokens;
}

/**
 * Differences between the spec palette and a theme stylesheet: every token must
 * be declared once as `--color-<slug>: <hex>` with the spec value, and no other
 * hex may appear in the stylesheet.
 */
function comparePalette(spec: ReadonlyMap<string, string>, css: string): string[] {
  const problems: string[] = [];
  const declared = new Map<string, string[]>();
  for (const [, slug, hex] of css.matchAll(COLOR_DECLARATION)) {
    declared.set(slug!, [...(declared.get(slug!) ?? []), hex!.toUpperCase()]);
  }
  for (const [slug, hex] of spec) {
    const values = declared.get(slug);
    if (!values) {
      problems.push(`missing ${slug} ${hex}`);
    } else if (values.length > 1) {
      problems.push(`duplicate ${slug} ${values.join(" ")}`);
    } else if (values[0] !== hex) {
      problems.push(`changed ${slug} ${values[0]} (spec ${hex})`);
    }
  }
  for (const [slug, values] of declared) {
    if (!spec.has(slug)) {
      problems.push(`extra ${slug} ${values.join(" ")}`);
    }
  }
  const declarationCount = [...declared.values()].reduce((sum, values) => sum + values.length, 0);
  const literals = css.match(HEX_LITERAL) ?? [];
  if (literals.length > declarationCount) {
    problems.push(`extra hex outside --color-* tokens: ${literals.join(" ")}`);
  }
  return problems;
}

/** Hex literals in `text` that are not one of the spec palette values. */
function foreignHexLiterals(spec: ReadonlyMap<string, string>, text: string): string[] {
  const allowed = new Set(spec.values());
  return (text.match(HEX_LITERAL) ?? []).filter((hex) => !allowed.has(hex.toUpperCase()));
}

function listFiles(dir: URL, pattern: RegExp): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

const spec = parseSpecTokenTable(readFileSync(SPEC_PATH, "utf8"));
const themeCss = readFileSync(THEME_PATH, "utf8");

describe("A1a theme palette (docs/spec/03 Token table)", () => {
  it("reads the 33 A1a tokens from the spec", () => {
    expect(spec.size).toBe(33);
    expect(spec.get("canvas")).toBe("#FFFFFF");
    expect(spec.get("brand")).toBe("#4F46E5");
    expect(spec.get("control-boundary")).toBe("#7C8CA3");
  });

  it("theme.css declares exactly the spec palette", () => {
    expect(comparePalette(spec, themeCss)).toEqual([]);
  });

  it("fails on a missing token", () => {
    const css = themeCss.replace(/^\s*--color-soft-cyan:.*$/m, "");
    expect(comparePalette(spec, css)).toEqual(["missing soft-cyan #ECFEFF"]);
  });

  it("fails on a changed hex", () => {
    const css = themeCss.replace("--color-brand: #4F46E5", "--color-brand: #4F46E6");
    expect(comparePalette(spec, css)).toEqual(["changed brand #4F46E6 (spec #4F46E5)"]);
  });

  it("fails on an extra token or a hex outside the tokens", () => {
    expect(comparePalette(spec, `${themeCss}\n:root { --color-slate-900: #0F172A; }`)).toEqual([
      "extra slate-900 #0F172A",
    ]);
    expect(comparePalette(spec, `${themeCss}\nbody { color: #000; }`)).toEqual([
      expect.stringMatching(/^extra hex outside --color-\* tokens: .*#000$/),
    ]);
  });

  it("client sources and brand SVGs use only A1a hex values", () => {
    const files = [
      ...listFiles(CLIENT_SOURCE_DIR, /\.(css|ts|tsx)$/),
      ...listFiles(BRAND_DIR, /\.svg$/),
    ];
    expect(files.length).toBeGreaterThan(0);
    const foreign = files.flatMap((file) =>
      foreignHexLiterals(spec, readFileSync(file, "utf8")).map((hex) => `${file}: ${hex}`),
    );
    expect(foreign).toEqual([]);
  });
});
