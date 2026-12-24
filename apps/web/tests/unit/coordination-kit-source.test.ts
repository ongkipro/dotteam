import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Source guards of the coordination kit (`ui.coordination-kit`, TASK-086) and
// the kit `CommentThread` it plugs into: presentational only (no fetch, data
// only through shared contracts and `src/app/api/` types), dates only through
// `format.ts`, functional lucide-react icons only (DEC-029 (3): never
// Sparkles, Stars or wand glyphs), no `opacity-` utility (A1a solid tokens)
// and no `<header>` element inside screen content.

const COMPONENTS_DIR = fileURLToPath(new URL("../../src/components/", import.meta.url));
const KIT_DIR = join(COMPONENTS_DIR, "coordination");
const COMMENT_THREAD = join(COMPONENTS_DIR, "execution", "comment-thread.tsx");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const KIT_FILES = sourceFiles(KIT_DIR).map((file) => ({ path: relative(COMPONENTS_DIR, file), source: readFileSync(file, "utf8") }));
const GUARDED_FILES = [...KIT_FILES, { path: relative(COMPONENTS_DIR, COMMENT_THREAD), source: readFileSync(COMMENT_THREAD, "utf8") }];

function matches(files: typeof GUARDED_FILES, pattern: RegExp): string[] {
  return files.flatMap(({ path, source }) =>
    [...source.matchAll(pattern)].map((match) => `${path}:${source.slice(0, match.index).split("\n").length}: ${match[0]}`),
  );
}

/** Module specifiers the coordination kit may import. */
const ALLOWED_IMPORT =
  /^(?:react|lucide-react|@dotteam\/shared(?:\/contracts\/[a-z-]+)?|@\/components\/ui\/[a-z-]+|@\/lib\/utils|\.\.\/\.\.\/app\/lib\/format|\.\.\/\.\.\/\.\.\/app\/lib\/format|\.\.\/execution\/logic\/[a-z-]+|\.\.\/\.\.\/execution\/logic\/[a-z-]+|\.\/[a-z-]+|\.\/logic\/[a-z-]+)$/;

describe("components/coordination source", () => {
  it("has every kit component and its logic", () => {
    expect(KIT_FILES.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
      "coordination/assign-comment-dialog.tsx",
      "coordination/assigned-comment-bar.tsx",
      "coordination/handover-badges.tsx",
      "coordination/handover-escalation-badge.tsx",
      "coordination/logic/assigned-comment.ts",
      "coordination/logic/handover.ts",
      "coordination/logic/health.ts",
      "coordination/logic/milestone.ts",
      "coordination/logic/progress.ts",
      "coordination/milestone-row.tsx",
      "coordination/project-health-badge.tsx",
      "coordination/project-progress-display.tsx",
      "coordination/status-dot.tsx",
      "coordination/workload-disclaimer.tsx",
      ]),
    );
  });

  it("is presentational: no fetch, no API client and only allowed imports", () => {
    const imports = KIT_FILES.flatMap(({ path, source }) =>
      [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => ({ path, specifier: match[1] ?? "" })),
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter(({ specifier }) => !ALLOWED_IMPORT.test(specifier))).toEqual([]);
    expect(matches(KIT_FILES, /\bfetch\s*\(|\bapiRequest\b|\buse(?:Query|Mutation|InfiniteQuery|QueryClient)\b/g)).toEqual([]);
  });

  it("never renders HTML and formats dates only through format.ts", () => {
    expect(matches(GUARDED_FILES, /dangerouslySetInnerHTML|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML/g)).toEqual([]);
    expect(matches(GUARDED_FILES, /\bIntl\s*\.\s*DateTimeFormat\b|\.toLocale(?:Date|Time)?String\s*\(|\bnew Date\s*\(/g)).toEqual([]);
  });

  it("uses no opacity- utility and no <header> element", () => {
    expect(matches(GUARDED_FILES, /\bopacity-/g)).toEqual([]);
    expect(matches(GUARDED_FILES, /<header\b/g)).toEqual([]);
  });

  it("imports only functional lucide-react icons, never Sparkles, Stars or wand glyphs", () => {
    const lucideImports = GUARDED_FILES.flatMap(({ source }) =>
      [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react[^"]*"/g)].flatMap((match) =>
        (match[1] ?? "").split(",").map((name) => name.replace(/^\s*type\s+/, "").trim()),
      ),
    ).filter((name) => name !== "" && name !== "LucideIcon");
    expect(lucideImports.length).toBeGreaterThan(0);
    expect(lucideImports.filter((name) => /Sparkle|Stars|Wand/i.test(name))).toEqual([]);
    // No namespace, default or deep-path import could reach another glyph.
    expect(matches(GUARDED_FILES, /import\s+(?:\*\s+as\s+\w+|\w+)\s+from\s+"lucide-react|from\s+"lucide-react\//g)).toEqual([]);
    expect(matches(GUARDED_FILES, /sparkle|\bstars\b|\bwand\b|magic/gi)).toEqual([]);
  });
});

// TASK-099 (Batch 03 carries): the assign/reopen comment dialog and the
// handover escalation badge exist once, in the kit, and every screen that
// shows them imports that copy. A second copy reopens TASK-099.
const APP_DIR = fileURLToPath(new URL("../../src/app/", import.meta.url));
const APP_FILES = sourceFiles(APP_DIR).map((file) => ({ path: relative(APP_DIR, file), source: readFileSync(file, "utf8") }));

/** Markers only the kit's copies may carry: their test hooks and the reopen reason's length cap. */
const DEDUPED_MARKERS =
  /data-slot="handover-escalation"|data-comment-assignee-choice|data-slot="assignment-assignee"|COMMENT_REOPEN_REASON_MAX_LENGTH|\bfunction\s+(?:HandoverEscalation\w*|Assign(?:Comment)?Form|Reopen\w*Form|AssignCommentDialog|Assignment\w*Dialog)\b/g;

const KIT_IMPORTS = {
  "@/components/coordination/assign-comment-dialog": [
    "features/project-updates/update-comment-assignment.tsx",
    "features/task-detail/task-comments-section.tsx",
  ],
  "@/components/coordination/handover-escalation-badge": [
    "features/inbox/inbox-page.tsx",
    "features/project-handovers/handover-detail-sheet.tsx",
    "features/project-handovers/project-handovers-page.tsx",
    "features/team-workspace/team-workspace-sections.tsx",
    "features/workspace-overview/overview-handovers.tsx",
  ],
} as const;

describe("one copy of AssignCommentDialog and HandoverEscalationBadge (TASK-099)", () => {
  it("finds the markers in the kit copies, so the scan below can see a second copy", () => {
    const kit = KIT_FILES.filter(({ path }) => /assign-comment-dialog|handover-escalation-badge/.test(path));
    expect(matches(kit, DEDUPED_MARKERS).length).toBeGreaterThanOrEqual(5);
  });

  it("has no second copy under src/app", () => {
    expect(matches(APP_FILES, DEDUPED_MARKERS)).toEqual([]);
    expect(APP_FILES.map(({ path }) => path).filter((path) => /escalation-badge|assign-comment-dialog/.test(path))).toEqual([]);
  });

  it("is imported from the kit by every screen that shows it", () => {
    for (const [specifier, files] of Object.entries(KIT_IMPORTS)) {
      const importers = APP_FILES.filter(({ source }) => source.includes(`from "${specifier}"`)).map(({ path }) => path);
      expect(importers.sort(), specifier).toEqual([...files]);
    }
  });
});
