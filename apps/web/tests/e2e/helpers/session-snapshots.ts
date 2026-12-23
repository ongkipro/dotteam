import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./ui-gate-snapshot";

// UI-gate snapshots of the TASK-037 pages and states (`gate:session` gates
// `design/compare/ui-gate/session`).

export const SESSION_GATE_GROUP = "session";
const SESSION_GATE_DIR = path.join(UI_GATE_DIR, SESSION_GATE_GROUP);

/** DEC-031 (7) gate widths; heights as in app-boot.spec.ts. */
export const GATE_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
] as const;

/** Removes this suite's earlier snapshots (names starting with one of `prefixes`). */
export async function clearSessionSnapshots(prefixes: readonly string[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(SESSION_GATE_DIR);
  } catch {
    return;
  }
  await Promise.all(
    names
      .filter((name) => name.endsWith(".html") && prefixes.some((prefix) => name.startsWith(`${prefix}-`)))
      .map((name) => rm(path.join(SESSION_GATE_DIR, name), { force: true })),
  );
}

/**
 * Saves `<name>-<width>.html` gate snapshots and a full-page screenshot of the
 * current page state at 390, 1366 and 1536 px (the page keeps the last width).
 */
export async function snapshotAtGateWidths(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    // The `/app` shell picks its tier from `matchMedia` after the resize; clone
    // only once the rendered tier matches the width (bottom tabs exactly below
    // 768 px), or a 1366 px snapshot can still carry the 390 px tab bar.
    await page.waitForFunction((width) => {
      if (document.querySelector('[data-slot="sidebar-wrapper"]') === null) return true;
      return (document.querySelector('[data-slot="mobile-tab-bar"]') !== null) === width < 768;
    }, viewport.width);
    await page.evaluate(() => document.fonts.ready);
    await saveUiGateSnapshot(page, SESSION_GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
  }
}
