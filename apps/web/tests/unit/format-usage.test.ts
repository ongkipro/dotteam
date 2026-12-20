import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// TASK-059: every Batch 01 screen formats dates only through `ui.format`
// (`src/app/lib/format.ts`) and shows role names only through `ROLE_LABELS`
// (`packages/shared`), so no screen renders a second date style or role label.

const FEATURES_DIR = fileURLToPath(new URL("../../src/app/features/", import.meta.url));

/** A local date formatter: `Intl.DateTimeFormat` or a `toLocale*String` call. */
const LOCAL_DATE_FORMAT = /\bIntl\s*\.\s*DateTimeFormat\b|\.toLocale(?:Date|Time)?String\s*\(/g;

/** A role name written as its own string literal instead of `ROLE_LABELS[role]`. */
const LOCAL_ROLE_LABEL = /(["'`])(?:Owner|Workspace owner|Director|CTO|Staff)\1/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** `<path>:<line>: <match>` for each match of `pattern` in `source`. */
function findMatches(path: string, source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => {
    const line = source.slice(0, match.index).split("\n").length;
    return `${path}:${line}: ${match[0]}`;
  });
}

function scanFeatures(pattern: RegExp): string[] {
  return sourceFiles(FEATURES_DIR).flatMap((file) =>
    findMatches(relative(FEATURES_DIR, file), readFileSync(file, "utf8"), pattern),
  );
}

describe("format usage scanner", () => {
  it("flags local date formatters and role literals, and passes the shared ones", () => {
    const flagged = [
      'const f = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });',
      "const f = new Intl . DateTimeFormat(undefined);",
      "date.toLocaleDateString();",
      "date.toLocaleString('en');",
      "date.toLocaleTimeString();",
    ];
    for (const snippet of flagged) {
      expect(findMatches("probe.ts", snippet, LOCAL_DATE_FORMAT), snippet).toHaveLength(1);
    }
    for (const snippet of ['const label = "Workspace owner";', "role: 'CTO',", "`Director`"]) {
      expect(findMatches("probe.ts", snippet, LOCAL_ROLE_LABEL), snippet).toHaveLength(1);
    }
    const passing = [
      'import { formatCalendarDate, formatWibInstant } from "../../lib/format";',
      "formatWibInstant(project.updatedAt);",
      "ROLE_LABELS[member.role];",
      'role === "owner" || role === "director";',
      "`Staff work on assigned tasks`",
    ];
    for (const snippet of passing) {
      expect(findMatches("probe.ts", snippet, LOCAL_DATE_FORMAT), snippet).toEqual([]);
      expect(findMatches("probe.ts", snippet, LOCAL_ROLE_LABEL), snippet).toEqual([]);
    }
  });
});

describe("src/app/features", () => {
  it("has feature sources to scan", () => {
    expect(sourceFiles(FEATURES_DIR).length).toBeGreaterThan(20);
  });

  it("formats no date locally: no Intl.DateTimeFormat or toLocale*String outside lib/format.ts", () => {
    expect(scanFeatures(LOCAL_DATE_FORMAT)).toEqual([]);
  });

  it("writes no role label of its own: role names come from ROLE_LABELS", () => {
    expect(scanFeatures(LOCAL_ROLE_LABEL)).toEqual([]);
  });
});
