import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// TASK-099 (Batch 03 carry): the `ui.primitives` dialog's corner close button
// is a 44 px target below 640 px and 32 px from `sm` (it was a 16 px glyph),
// with a keyboard-only visible focus ring and the accessible name `Close`.
// It shows in the Timeline dialogs and the kit's AssignCommentDialog, as it
// already did in the two handover dialogs; every other Batch 01–03 dialog
// keeps `showCloseButton={false}` and its own full-size Cancel or Close
// (re-enabling them is Batch 09 hardening).

const SRC_DIR = fileURLToPath(new URL("../../src/", import.meta.url));
const DIALOG = readFileSync(join(SRC_DIR, "components", "ui", "dialog.tsx"), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });
}

/** The class list of the corner `DialogPrimitive.Close` in `dialog.tsx`. */
function closeButtonClasses(): string[] {
  const match = /<DialogPrimitive\.Close\s+data-slot='dialog-close'\s+className="([^"]+)"/.exec(DIALOG);
  expect(match, "corner DialogPrimitive.Close with a className").not.toBeNull();
  return (match?.[1] ?? "").split(/\s+/);
}

const FEATURE_FILES = sourceFiles(join(SRC_DIR, "app"))
  .concat(sourceFiles(join(SRC_DIR, "components", "coordination")))
  .map((file) => ({ path: relative(SRC_DIR, file), source: readFileSync(file, "utf8") }));

/** Dialogs that keep the corner button hidden behind their own footer button. */
const HIDDEN_CLOSE_DIALOGS = [
  "app/features/member-admin/member-dialog.tsx",
  "app/features/messages/create-task-dialog.tsx",
  "app/features/messages/new-channel-dialog.tsx",
  "app/features/messages/room-admin.tsx",
  "app/features/project-directory/create-project-dialog.tsx",
  "app/features/project-overview/assign-owner-dialog.tsx",
  "app/features/project-overview/overview-dialog.tsx",
  "app/features/project-tabs/start-discussion-dialog.tsx",
  "app/features/project-tasks/new-task-dialog.tsx",
  "app/features/task-detail/task-command-dialog.tsx",
  "app/features/team-admin/team-dialog.tsx",
];

/** Dialogs that show it: re-enabled in TASK-099, and the handover dialogs that never hid it (TASK-090), and the command palette (TASK-120). */
const SHOWN_CLOSE_DIALOGS = [
  "app/features/project-handovers/create-handover-dialog.tsx",
  "app/features/project-handovers/handover-transition-dialog.tsx",
  "app/features/project-timeline/timeline-dialog.tsx",
  "app/features/shell/shortcuts-palette.tsx",
  "components/coordination/assign-comment-dialog.tsx",
];

describe("dialog corner close button", () => {
  it("is a 44 px target below 640 px and 32 px from sm, the glyph centered", () => {
    const classes = closeButtonClasses();
    expect(classes).toEqual(expect.arrayContaining(["size-11", "sm:size-8", "inline-flex", "items-center", "justify-center"]));
    // No other size utility may shrink the target again.
    expect(classes.filter((name) => /^(?:[a-z]+:)?(?:size|h|w|min-h|min-w)-/.test(name))).toEqual(["size-11", "sm:size-8"]);
  });

  it("shows a visible ring on keyboard focus only and never hides the outline without one", () => {
    const classes = closeButtonClasses();
    expect(classes).toEqual(
      expect.arrayContaining(["outline-none", "focus-visible:ring-2", "focus-visible:ring-ring", "focus-visible:ring-offset-2"]),
    );
    expect(classes.filter((name) => name.startsWith("focus:"))).toEqual([]);
  });

  it("is named Close and hides its glyph from assistive technology", () => {
    expect(DIALOG).toMatch(/<XIcon aria-hidden='true' \/>\s*<span className='sr-only'>Close<\/span>/);
  });

  it("is shown by default and hidden only where a dialog opts out", () => {
    expect(DIALOG).toMatch(/showCloseButton = true/);
    const optedOut = FEATURE_FILES.filter(({ source }) => /showCloseButton=\{false\}/.test(source)).map(({ path }) => path);
    expect(optedOut.sort()).toEqual(HIDDEN_CLOSE_DIALOGS);
    const shown = FEATURE_FILES.filter(
      ({ source }) => /<DialogContent\b/.test(source) && !/showCloseButton/.test(source),
    ).map(({ path }) => path);
    expect(shown.sort()).toEqual(SHOWN_CLOSE_DIALOGS);
  });

  it("keeps the header text clear of the 44 px target below 640 px, only in a dialog that shows it, and leaves wider layouts alone", () => {
    expect(DIALOG).toContain("showCloseButton && 'max-sm:[&>[data-slot=dialog-header]]:pe-10'");
    expect(DIALOG.match(/dialog-header\]\]:/g)).toHaveLength(1);
  });
});
