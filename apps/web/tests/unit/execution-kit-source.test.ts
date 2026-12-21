import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source guards of the daily-execution kit (`ui.execution-kit`,
// `ui.comment-thread`, TASK-067): no HTML rendering path for comment bodies,
// data only through the `src/app/api/` hooks and dates only through
// `format.ts`, and no AI-slop icon (DEC-029 (3)).

const KIT_DIR = fileURLToPath(new URL("../../src/components/execution/", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const FILES = sourceFiles(KIT_DIR).map((file) => ({
  path: relative(KIT_DIR, file),
  source: readFileSync(file, "utf8"),
}));

function matches(pattern: RegExp): string[] {
  return FILES.flatMap(({ path, source }) =>
    [...source.matchAll(pattern)].map((match) => `${path}:${source.slice(0, match.index).split("\n").length}: ${match[0]}`),
  );
}

/** Module specifiers the kit may import. */
const ALLOWED_IMPORT =
  /^(?:react|react-dom|lucide-react|@tanstack\/react-query|@dotteam\/shared(?:\/contracts\/[a-z-]+)?|@\/components\/ui\/[a-z-]+|@\/lib\/utils|\.\.\/\.\.\/app\/api\/[a-z-]+|\.\.\/\.\.\/\.\.\/app\/api\/client|\.\.\/\.\.\/app\/lib\/format|\.\.\/\.\.\/\.\.\/app\/lib\/format|\.\/[a-z-]+|\.\/logic\/[a-z-]+|\.\.\/logic\/[a-z-]+)$/;

describe("components/execution source", () => {
  it("has the kit and its logic files", () => {
    expect(FILES.map(({ path }) => path).toSorted()).toEqual(
      expect.arrayContaining([
        "comment-body.ts",
        "comment-composer.tsx",
        "comment-thread.tsx",
        "due-date.tsx",
        "person-picker.tsx",
        "task-card.tsx",
        "task-labels.tsx",
        "task-row.tsx",
        "logic/comment-body.ts",
        "logic/comment-draft.ts",
        "logic/due-date.ts",
        "logic/person-picker.ts",
        "logic/task-labels.ts",
      ]),
    );
  });

  it("never renders HTML", () => {
    expect(matches(/dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|DOMParser|createContextualFragment/g)).toEqual([]);
  });

  it("formats dates only through format.ts", () => {
    expect(matches(/\bIntl\s*\.\s*DateTimeFormat\b|\.toLocale(?:Date|Time)?String\s*\(/g)).toEqual([]);
  });

  it("imports data only through src/app/api and the shared contracts", () => {
    const imports = FILES.flatMap(({ path, source }) =>
      [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => ({ path, specifier: match[1] ?? "" })),
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(({ specifier }) => !ALLOWED_IMPORT.test(specifier))).toEqual([]);
    expect(matches(/\bfetch\s*\(|\bapiRequest\s*\(/g)).toEqual([]);
  });

  it("imports only functional lucide-react icons, never Sparkles, Stars or wand glyphs", () => {
    const icons = FILES.flatMap(({ source }) =>
      [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g)].flatMap((match) =>
        (match[1] ?? "").split(",").map((name) => name.replace(/^\s*type\s+/, "").trim()),
      ),
    ).filter((name) => name !== "" && name !== "LucideIcon");
    expect(icons.length).toBeGreaterThan(0);
    expect(icons.filter((name) => /Sparkle|Stars|Wand/i.test(name))).toEqual([]);
  });
});
