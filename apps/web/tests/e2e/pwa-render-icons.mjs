// One-off renderer of the PWA icons (TASK-043), run from apps/web:
//
//   node tests/e2e/pwa-render-icons.mjs
//
// Draws `public/brand/dotteam-monogram.svg` (the `d.` mark) on a white square
// in the system Chrome (`channel: "chrome"`, as the Playwright suites) and
// writes the PNGs the web app manifest lists under `public/icons/`:
//
//   - dotteam-192.png, dotteam-512.png  (`purpose: "any"`): the mark fills the square;
//   - dotteam-maskable-512.png          (`purpose: "maskable"`): the mark is scaled
//     into the central 80 % safe-zone circle on a full-bleed white background,
//     so a platform mask (circle, squircle) never clips it.
//
// The PNGs are committed; rerun this only when the mark changes, then update
// PRECACHE_REVISION in public/sw.js (pwa-service-worker.spec.ts prints the new value).
import console from "node:console";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "@playwright/test";

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MONOGRAM = path.join(WEB_ROOT, "public", "brand", "dotteam-monogram.svg");
const ICON_DIR = path.join(WEB_ROOT, "public", "icons");

/** `scale`: share of the icon edge the 40 × 40 monogram viewBox spans. */
const ICONS = [
  { file: "dotteam-192.png", size: 192, scale: 1 },
  { file: "dotteam-512.png", size: 512, scale: 1 },
  // The glyphs span about 70 % of the viewBox; at 0.75 their corners stay
  // inside the maskable safe zone (a circle of 40 % radius).
  { file: "dotteam-maskable-512.png", size: 512, scale: 0.75 },
];

async function main() {
  const svg = await readFile(MONOGRAM, "utf8");
  await mkdir(ICON_DIR, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const icon of ICONS) {
      const page = await browser.newPage({
        viewport: { width: icon.size, height: icon.size },
        deviceScaleFactor: 1,
      });
      const mark = Math.round(icon.size * icon.scale);
      const sized = svg.replace(/width="40" height="40"/, `width="${mark}" height="${mark}"`);
      if (sized === svg) {
        throw new Error("monogram SVG no longer declares width=\"40\" height=\"40\"");
      }
      await page.setContent(
        `<!doctype html><html><body style="margin:0;background:#FFFFFF;display:grid;place-items:center;width:${icon.size}px;height:${icon.size}px">${sized}</body></html>`,
      );
      await page.screenshot({
        path: path.join(ICON_DIR, icon.file),
        clip: { x: 0, y: 0, width: icon.size, height: icon.size },
      });
      await page.close();
      console.log(`pwa-render-icons: wrote public/icons/${icon.file} (${icon.size} px)`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`pwa-render-icons: ${error.stack ?? error}`);
  process.exit(1);
});
