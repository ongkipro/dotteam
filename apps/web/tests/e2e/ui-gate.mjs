// UI gate (TASK-049, DEC-031 (7)), run from the repository root:
//
//   node apps/web/tests/e2e/ui-gate.mjs design/compare/ui-gate/<group>
//
// Gates every `<name>-<width>.html` snapshot under the directory (written by
// `saveUiGateSnapshot` in helpers/ui-gate-snapshot.ts) at its own width:
//
//   1. internal screens: `ui-audit check <file> --surface admin --contract
//      design/admin-contract.json --viewports <width>` (floor gates plus the
//      `volum-default` geometry contract: text >= 12 px, radius <= 10 px, no
//      gradient, no icon tile, ...). Snapshots named `public-*` are the
//      no-login `UI-09` client page, "the exception to internal shell"
//      (docs/spec/03, `B04-L1-11`): `ui-audit check <file> --surface public
//      --viewports <width>` without the admin contract (public floor gates,
//      16 px body, hero, section-count and first-viewport signals);
//   2. for every snapshot, the A1a light-canvas check, which ui-audit does not make: rendered under
//      both the light and the dark `prefers-color-scheme`, the page canvas stays
//      #FFFFFF and no dark surface covers 10 % or more of the viewport, so a dark
//      variant or a dark theme cannot pass (DEC-009, DEC-029). A translucent
//      modal scrim (the dialog, alert-dialog and sheet overlay, alpha below
//      0.75) is not a surface; an opaque one is.
//
// Exit: 0 every snapshot passes, 1 any FAIL, 2 usage error or a check that
// could not run (no snapshot, bad file name, width below 320 px, ui-audit
// error, no browser).
import { spawn } from "node:child_process";
import console from "node:console";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { chromium } from "@playwright/test";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CONTRACT = path.join(REPO_ROOT, "design", "admin-contract.json");
const SNAPSHOT_FILE = /^[a-z0-9][a-z0-9-]*-(\d+)\.html$/;
/** Snapshot names of the public client page (`B04-L1-11`); every other snapshot is an internal screen. */
const PUBLIC_SNAPSHOT_PREFIX = "public-";
/** Narrowest snapshot width the gate accepts (the smallest phone viewport). */
const MIN_SNAPSHOT_WIDTH = 320;
const UI_AUDIT_TIMEOUT_MS = 300_000;
/**
 * Snapshots gated at the same time. One check takes about 5 s, nearly all of it waiting for its own
 * headless Chrome (own profile and port) to settle: a pool of 32 keeps about 4 CPU threads busy and
 * peaked at 7 GB, and cuts the full gate from over an hour to minutes without changing any check.
 */
const POOL_SIZE = 32;
/** Relative luminance at or below which a background counts as dark (#7C8CA3 is about 0.25). */
const DARK_LUMINANCE_MAX = 0.2;
/** Share of the viewport a dark surface may not reach. */
const DARK_AREA_SHARE = 0.1;
/** Modal scrims of the ported dialog, alert-dialog and sheet primitives (`bg-foreground/50`). */
const SCRIM_SELECTOR =
  '[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"]';
/** Background alpha from which a scrim counts as an opaque dark surface. */
const SCRIM_OPAQUE_ALPHA = 0.75;

class UsageError extends Error {}

async function findSnapshots(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findSnapshots(full)));
    } else if (entry.name.endsWith(".html")) {
      const match = SNAPSHOT_FILE.exec(entry.name);
      if (!match) {
        throw new UsageError(`snapshot name must be <name>-<width>.html: ${full}`);
      }
      const width = Number(match[1]);
      if (width < MIN_SNAPSHOT_WIDTH) {
        throw new UsageError(`snapshot width must be at least ${MIN_SNAPSHOT_WIDTH} px: ${full}`);
      }
      const surface = entry.name.startsWith(PUBLIC_SNAPSHOT_PREFIX) ? "public" : "admin";
      found.push({ file: full, width, surface });
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file));
}

/** ui-audit's own viewport height for a width (`parseViewports`). */
function viewportHeight(width) {
  return width < 768 ? 844 : 900;
}

/** ui-audit arguments: the admin surface and geometry contract, or the public surface without a contract. */
function uiAuditArgs(snapshot) {
  const contract = snapshot.surface === "admin" ? ["--contract", CONTRACT] : [];
  return ["check", snapshot.file, "--surface", snapshot.surface, ...contract, "--viewports", String(snapshot.width)];
}

function runUiAudit(snapshot) {
  const args = uiAuditArgs(snapshot);
  return new Promise((resolve) => {
    const child = spawn("ui-audit", args, { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), UI_AUDIT_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, output: `${output}ui-gate: cannot run ui-audit: ${error.message}\n` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Runs in the page: canvas color, color scheme and large dark surfaces. */
function measureCanvas({ darkLuminanceMax, darkAreaShare, scrimSelector, scrimOpaqueAlpha }) {
  // Evaluated in the browser, where `globalThis` is the window.
  const view = globalThis;
  const document = view.document;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  // Normalizes any CSS color syntax (rgb, oklab, color-mix, ...) to sRGB bytes.
  const toRgba = (color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "rgba(0, 0, 0, 0)";
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  };
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const css = ({ r, g, b, a }) => `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;

  const htmlStyle = view.getComputedStyle(document.documentElement);
  const bodyBackground = toRgba(view.getComputedStyle(document.body).backgroundColor);
  const htmlBackground = toRgba(htmlStyle.backgroundColor);
  const canvas = bodyBackground.a > 0 ? bodyBackground : htmlBackground.a > 0 ? htmlBackground : null;
  const viewportArea = view.innerWidth * view.innerHeight;
  // Area of the element's box inside the viewport; off-screen parts do not count.
  const visibleArea = (rect) => {
    const width = Math.min(rect.right, view.innerWidth) - Math.max(rect.left, 0);
    const height = Math.min(rect.bottom, view.innerHeight) - Math.max(rect.top, 0);
    return width > 0 && height > 0 ? width * height : 0;
  };
  const darkSurfaces = [];
  for (const element of document.body.querySelectorAll("*")) {
    const style = view.getComputedStyle(element);
    const area = visibleArea(element.getBoundingClientRect());
    if (style.visibility !== "visible" || Number(style.opacity) === 0 || area === 0) {
      continue;
    }
    const background = toRgba(style.backgroundColor);
    if (background.a < 0.5 || luminance(background) > darkLuminanceMax) continue;
    if (background.a < scrimOpaqueAlpha && element.matches(scrimSelector)) continue;
    if (area >= darkAreaShare * viewportArea) {
      darkSurfaces.push(
        `${element.tagName.toLowerCase()} ${css(background)} "${(element.textContent ?? "").trim().slice(0, 40)}"`,
      );
    }
  }
  return {
    // No painted body or html background: the browser canvas, dark only under a dark color-scheme.
    canvas: canvas ? css(canvas) : "browser default",
    canvasIsWhite: canvas
      ? canvas.r === 255 && canvas.g === 255 && canvas.b === 255 && canvas.a === 1
      : !htmlStyle.colorScheme.includes("dark"),
    darkSurfaces: darkSurfaces.slice(0, 5),
  };
}

async function checkLightCanvas(browser, snapshot) {
  const failures = [];
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: snapshot.width, height: viewportHeight(snapshot.width) },
      colorScheme,
    });
    try {
      const page = await context.newPage();
      await page.goto(pathToFileURL(snapshot.file).href, { waitUntil: "load" });
      const result = await page.evaluate(measureCanvas, {
        darkLuminanceMax: DARK_LUMINANCE_MAX,
        darkAreaShare: DARK_AREA_SHARE,
        scrimSelector: SCRIM_SELECTOR,
        scrimOpaqueAlpha: SCRIM_OPAQUE_ALPHA,
      });
      if (!result.canvasIsWhite) {
        failures.push(`${colorScheme} scheme: canvas ${result.canvas}, expected #FFFFFF`);
      }
      for (const surface of result.darkSurfaces) {
        failures.push(`${colorScheme} scheme: dark surface >= 10% of viewport: ${surface}`);
      }
    } finally {
      await context.close();
    }
  }
  return failures;
}

/** Runs both checks of one snapshot; its output is one block, so pooled checks never interleave lines. */
async function gateSnapshot(browser, snapshot) {
  const relative = path.relative(process.cwd(), snapshot.file);
  const label = `${relative.startsWith("..") ? snapshot.file : relative} (${snapshot.width} px)`;
  const audit = await runUiAudit(snapshot);
  const canvasFailures = await checkLightCanvas(browser, snapshot);
  const canvasLines = canvasFailures.length
    ? canvasFailures.map((failure) => `- FAIL ${snapshot.width}px light-canvas (${failure})\n`)
    : [`- PASS ${snapshot.width}px light-canvas (light and dark scheme: canvas #FFFFFF)\n`];
  const status =
    audit.code !== 0 && audit.code !== 1
      ? "ERROR"
      : audit.code === 1 || canvasFailures.length
        ? "FAIL"
        : "PASS";
  const heading = `\n=== ui-gate: ${label} [${snapshot.surface} surface${snapshot.surface === "admin" ? " + admin contract" : ", no contract"}]\n`;
  return {
    output: `${heading}${audit.output}${canvasLines.join("")}`,
    result: { label, status, auditCode: audit.code },
  };
}

async function main() {
  const [dirArg, ...extra] = process.argv.slice(2);
  if (!dirArg || extra.length) {
    throw new UsageError("usage: node apps/web/tests/e2e/ui-gate.mjs <snapshot-dir>");
  }
  const dir = path.resolve(dirArg);
  if (!(await stat(dir).catch(() => null))?.isDirectory()) {
    throw new UsageError(`not a directory: ${dir}`);
  }
  const snapshots = await findSnapshots(dir);
  if (!snapshots.length) {
    throw new UsageError(`no <name>-<width>.html snapshot under ${dir}`);
  }

  // Results keep the sorted snapshot order, whichever check finishes first.
  const results = new Array(snapshots.length);
  let next = 0;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const drainQueue = async () => {
      while (next < snapshots.length) {
        const index = next++;
        const { output, result } = await gateSnapshot(browser, snapshots[index]);
        process.stdout.write(output);
        results[index] = result;
      }
    };
    await Promise.all(Array.from({ length: Math.min(POOL_SIZE, snapshots.length) }, drainQueue));
  } finally {
    await browser.close();
  }

  console.log("\nui-gate summary:");
  for (const result of results) {
    const detail = result.status === "ERROR" ? ` (ui-audit exit ${result.auditCode})` : "";
    console.log(`${result.status} ${result.label}${detail}`);
  }
  if (results.some((result) => result.status === "ERROR")) return 2;
  return results.some((result) => result.status === "FAIL") ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`ui-gate: ${error instanceof UsageError ? error.message : error.stack ?? error}`);
    process.exit(2);
  },
);
