import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// TASK-059 (finishing the TASK-053 carry): no `ui.primitives` component under
// `src/components/ui/` fades itself with an `opacity-` utility. Disabled
// controls are `text-muted` on `muted` (docs/spec/03 "Component states": "no
// global opacity reduction"), and the danger states use the solid A1a danger
// tokens instead of `/90` tints.

const UI_DIR = fileURLToPath(new URL("../../src/components/ui/", import.meta.url));

/** Any Tailwind opacity utility, with or without variants (`opacity-50`, `disabled:opacity-50`, `md:opacity-0`). */
const OPACITY_UTILITY = /(?<![\w-])opacity-(?:\d+|\[[^\]]*\])/g;

/** A translucent destructive tint (`bg-destructive/90`, `text-destructive/90`). */
const DESTRUCTIVE_TINT = /\b(?:bg|text)-destructive\/\d+/g;

function primitive(name: string): string {
  return readFileSync(join(UI_DIR, name), "utf8");
}

function primitiveFiles(): string[] {
  return readdirSync(UI_DIR).filter((name) => name.endsWith(".tsx"));
}

/** `<file>: <match>` for each opacity utility in the file. */
function opacityUtilities(name: string, source: string): string[] {
  return [...source.matchAll(OPACITY_UTILITY)].map((match) => `${name}: ${match[0]}`);
}

describe("opacity utility scanner", () => {
  it("flags opacity utilities with and without variants, and passes non-opacity classes", () => {
    for (const snippet of [
      "'disabled:opacity-50'",
      "className='size-4 opacity-50'",
      "'group-data-[collapsible=icon]:opacity-0'",
      "'md:opacity-0 hover:opacity-100'",
      "data-disabled:opacity-50",
    ]) {
      expect(opacityUtilities("probe.tsx", snippet).length, snippet).toBeGreaterThan(0);
    }
    for (const snippet of ["'transition-opacity'", "'disabled:bg-muted disabled:text-muted-foreground'", "md:invisible"]) {
      expect(opacityUtilities("probe.tsx", snippet), snippet).toEqual([]);
    }
  });
});

describe("src/components/ui", () => {
  it("has the ported primitives", () => {
    expect(primitiveFiles().length).toBeGreaterThanOrEqual(23);
  });

  it("no primitive reduces opacity", () => {
    expect(primitiveFiles().flatMap((name) => opacityUtilities(name, primitive(name)))).toEqual([]);
  });

  it.each(["input.tsx", "textarea.tsx"])("%s is text-muted on the muted surface when disabled", (name) => {
    const source = primitive(name);
    expect(source).toContain("disabled:bg-muted");
    expect(source).toContain("disabled:text-muted-foreground");
  });

  it.each(["checkbox.tsx", "dropdown-menu.tsx", "label.tsx", "tabs.tsx", "sidebar.tsx"])(
    "%s dims disabled content with text-muted",
    (name) => {
      expect(primitive(name)).toMatch(/(?:disabled|data-disabled|aria-disabled|peer-disabled|group-data-\[disabled=true\]):text-muted-foreground/);
    },
  );

  it("the select chevron is text-muted, not faded", () => {
    expect(primitive("select.tsx")).toContain("<ChevronDownIcon className='size-4 text-muted-foreground' />");
  });

  it("alert and button use solid danger tokens: no /90 tint; destructive hover and pressed are danger hover and danger pressed", () => {
    expect([...primitive("alert.tsx").matchAll(DESTRUCTIVE_TINT)].map((match) => match[0])).toEqual([]);
    const button = primitive("button.tsx");
    expect([...button.matchAll(DESTRUCTIVE_TINT)].map((match) => match[0])).toEqual([]);
    expect(button).toMatch(/destructive:\s*'[^']*hover:bg-danger-hover[^']*active:bg-danger-pressed/);
  });
});

// TASK-059 integration: the same "no global opacity reduction" rule for a
// disabled state in the feature screens of this task (the assign-owner radio
// rows faded with `has-[:disabled]:opacity-70`).
const DISABLED_OPACITY = /(?<![\w-])(?:[\w-]*\[:disabled\]|disabled|data-disabled|aria-disabled):opacity-(?:\d+|\[[^\]]*\])/g;
const TASK_059_FEATURE_DIRS = [
  "project-directory",
  "project-overview",
  "workspace-overview",
  "member-admin",
  "team-admin",
  "auth-pages",
] as const;

describe("feature screens of TASK-059", () => {
  it("flags disabled opacity variants and passes muted disabled states", () => {
    for (const snippet of ["has-[:disabled]:opacity-70", "disabled:opacity-50", "aria-disabled:opacity-60"]) {
      expect([...snippet.matchAll(DISABLED_OPACITY)].length, snippet).toBe(1);
    }
    expect([..."has-[:disabled]:bg-muted group-has-[:disabled]:text-muted-foreground".matchAll(DISABLED_OPACITY)]).toEqual([]);
  });

  it("no disabled state reduces opacity", () => {
    const featuresDir = fileURLToPath(new URL("../../src/app/features/", import.meta.url));
    const found = TASK_059_FEATURE_DIRS.flatMap((dir) =>
      readdirSync(join(featuresDir, dir), { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".tsx"))
        .flatMap((name) =>
          [...readFileSync(join(featuresDir, dir, name), "utf8").matchAll(DISABLED_OPACITY)].map(
            (match) => `${dir}/${name}: ${match[0]}`,
          ),
        ),
    );
    expect(found).toEqual([]);
  });
});
