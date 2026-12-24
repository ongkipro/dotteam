import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLIENT_JOURNEY_PRINT_SCRIPT,
  CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE,
  CLIENT_JOURNEY_STYLES,
  CLIENT_JOURNEY_STYLE_CSP_SOURCE,
  renderClientJourneyDocument,
} from "../../src/lib/client-journey/render";
import { fixtureAssetUrl, renderFixture } from "../e2e/fixtures/client-journey/render-fixtures";

// `ui.client-journey-render` stylesheet and print script (TASK-098,
// `B04-L1-04`, `B04-L1-12`): one token source (`theme.css`), and CSP hash
// sources that match the exact strings the document emits.

const THEME_PATH = new URL("../../src/app/styles/theme.css", import.meta.url);
const HEX_LITERAL = /#[0-9a-fA-F]{3,8}\b/g;
const COLOR_DECLARATION = /--color-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\b/g;

function themeTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const [, slug, hex] of css.matchAll(COLOR_DECLARATION)) tokens.set(slug!, hex!.toUpperCase());
  return tokens;
}

function cssVariable(css: string, name: string): string | undefined {
  return new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css)?.[1]?.trim();
}

function cspSource(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
}

/** Every `<tag>…</tag>` body of the rendered document. */
function elementBodies(document: string, tag: "style" | "script"): string[] {
  return [...document.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((match) => match[1]!);
}

const theme = readFileSync(THEME_PATH, "utf8");

describe("client journey stylesheet tokens", () => {
  it("declares every color as an A1a token whose hex equals theme.css, with no other hex", () => {
    const tokens = themeTokens(theme);
    const declared = [...CLIENT_JOURNEY_STYLES.matchAll(COLOR_DECLARATION)];
    expect(declared.length).toBeGreaterThan(0);
    const problems: string[] = [];
    for (const [, slug, hex] of declared) {
      const expected = tokens.get(slug!);
      if (expected === undefined) problems.push(`--color-${slug} is not an A1a token in theme.css`);
      else if (expected !== hex!.toUpperCase()) problems.push(`--color-${slug}: ${hex} differs from theme.css ${expected}`);
    }
    // A hex outside a `--color-*` declaration is a color that bypasses the token source.
    const allHex = CLIENT_JOURNEY_STYLES.match(HEX_LITERAL) ?? [];
    if (allHex.length !== declared.length) {
      problems.push(`${allHex.length - declared.length} hex value(s) outside a --color-* token declaration`);
    }
    expect(problems).toEqual([]);
  });

  it("uses the theme system font stack and radius tokens only", () => {
    expect(cssVariable(CLIENT_JOURNEY_STYLES, "--font-sans")).toBe(cssVariable(theme, "--font-sans"));
    for (const radius of ["--radius-sm", "--radius-md", "--radius-lg"]) {
      expect(cssVariable(CLIENT_JOURNEY_STYLES, radius), radius).toBe(cssVariable(theme, radius));
    }
    expect(CLIENT_JOURNEY_STYLES).not.toMatch(/font-family:(?!\s*(?:var\(--font-sans\)|inherit))/);
    expect(CLIENT_JOURNEY_STYLES).not.toMatch(/@font-face|@import|url\(/);
    expect(CLIENT_JOURNEY_STYLES).not.toMatch(/border-radius:(?!\s*(?:var\(--radius-(?:sm|md|lg)\)|50%))/);
  });

  it("keeps a 16 px body, no motion by default and the print rules", () => {
    expect(CLIENT_JOURNEY_STYLES).toMatch(/body \{[^}]*font-size: 1rem;/);
    expect(CLIENT_JOURNEY_STYLES).not.toMatch(/transition(?:-property)?:\s*all\b/);
    expect(CLIENT_JOURNEY_STYLES).not.toMatch(/gradient\(|backdrop-filter|filter:\s*blur/);
    // Motion is declared only inside the no-preference block, so reduced motion gets none.
    const motionFree = CLIENT_JOURNEY_STYLES.replace(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*\{[^}]*\}\s*\}/, "");
    expect(motionFree).not.toMatch(/transition|animation/);
    expect(CLIENT_JOURNEY_STYLES).toContain("@page { margin: 16mm; }");
    const print = /@media print \{([\s\S]*)\}\s*$/.exec(CLIENT_JOURNEY_STYLES)?.[1] ?? "";
    expect(print).toMatch(/\.cj-print \{ display: none; \}/);
    // A printed draft keeps its "not published" banner.
    expect(print).not.toContain("cj-draft-banner");
    expect(print).toMatch(/\.cj-card[^{]*\{ break-inside: avoid; \}/);
  });

  it("cannot close its own <style> element", () => {
    expect(CLIENT_JOURNEY_STYLES).not.toContain("<");
    expect(CLIENT_JOURNEY_PRINT_SCRIPT).not.toMatch(/<\/script|<!--/i);
  });
});

describe("client journey print script", () => {
  it("only toggles the print button, prints and opens details", () => {
    expect(CLIENT_JOURNEY_PRINT_SCRIPT).toContain('document.getElementById("cj-print")');
    expect(CLIENT_JOURNEY_PRINT_SCRIPT).toContain("window.print()");
    expect(CLIENT_JOURNEY_PRINT_SCRIPT).not.toMatch(
      /fetch|XMLHttpRequest|sendBeacon|WebSocket|cookie|localStorage|sessionStorage|location|innerHTML|eval|import\(/,
    );
  });
});

describe("client journey CSP hash sources", () => {
  it("equal the SHA-256 of the exported stylesheet and print script", () => {
    expect(CLIENT_JOURNEY_STYLE_CSP_SOURCE, `expected ${cspSource(CLIENT_JOURNEY_STYLES)}`).toBe(
      cspSource(CLIENT_JOURNEY_STYLES),
    );
    expect(
      CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE,
      `expected ${cspSource(CLIENT_JOURNEY_PRINT_SCRIPT)}`,
    ).toBe(cspSource(CLIENT_JOURNEY_PRINT_SCRIPT));
  });

  it("match the exact <style> and <script> bodies the document emits", () => {
    const fixture = renderFixture("finite-50");
    const common = { assetUrl: fixtureAssetUrl, now: fixture.now, cadenceDays: fixture.cadenceDays };
    const publicDocument = renderClientJourneyDocument(fixture.snapshot, { ...common, mode: "public" });
    const previewDocument = renderClientJourneyDocument(fixture.snapshot, { ...common, mode: "preview" });

    expect(elementBodies(publicDocument, "style").map(cspSource)).toEqual([CLIENT_JOURNEY_STYLE_CSP_SOURCE]);
    expect(elementBodies(publicDocument, "script").map(cspSource)).toEqual([CLIENT_JOURNEY_PRINT_SCRIPT_CSP_SOURCE]);
    expect(elementBodies(previewDocument, "style").map(cspSource)).toEqual([CLIENT_JOURNEY_STYLE_CSP_SOURCE]);
    expect(elementBodies(previewDocument, "script")).toEqual([]);
    // A `style` attribute would need 'unsafe-inline' or 'unsafe-hashes'; an inline handler would need 'unsafe-inline'.
    for (const document of [publicDocument, previewDocument]) {
      expect(document).not.toMatch(/\sstyle=/);
      expect(document).not.toMatch(/\son[a-z]+=/i);
    }
  });
});
