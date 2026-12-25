import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer, loadConfigFromFile } from "vite";
import { REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

const GROUP = "ui-gate-root";
const GROUP_DIR = path.join(UI_GATE_DIR, GROUP);
const UI_GATE_SCRIPT = fileURLToPath(new URL("./ui-gate.mjs", import.meta.url));
const FIXTURES_DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));
const APP_ROOT = fileURLToPath(new URL("../../", import.meta.url));

// DEC-031 (7) gate widths; heights as in app-boot.spec.ts.
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
] as const;

/** Runs `ui-gate.mjs <dir>` the way the `gate:<f>` check does, from the repository root. */
function runUiGate(dir: string): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [UI_GATE_SCRIPT, dir], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
}

/** Ids of the failed checks in ui-gate output: ui-audit floor gates and contract/canvas lines. */
function failedCheckIds(output: string): string[] {
  const ids = new Set<string>();
  for (const line of output.split("\n")) {
    const floor = /^FAIL {2,}([a-z-]+)/.exec(line);
    const measured = /^- FAIL \d+px ([a-z-]+) /.exec(line);
    const id = floor?.[1] ?? measured?.[1];
    if (id) ids.add(id);
  }
  return [...ids].sort();
}

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      errors.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) =>
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText ?? ""}`),
  );
  return errors;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(GROUP_DIR, { recursive: true, force: true });
});

for (const viewport of VIEWPORTS) {
  test(`/ at ${viewport.width} px mounts the toaster without layout shift and saves UI gate snapshots`, async ({
    page,
  }, testInfo) => {
    const errors = collectPageErrors(page);
    await page.addInitScript(() => {
      const record = { shift: 0 };
      (window as unknown as { __layoutShift: typeof record }).__layoutShift = record;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
          if (!entry.hadRecentInput) record.shift += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.setViewportSize(viewport);
    await page.goto("/");

    const wordmark = page.getByRole("heading", { level: 1 }).getByRole("img", { name: "dotteam." });
    await expect(wordmark).toBeVisible();
    // Sonner's live region is mounted by __root.tsx and holds no toast list yet.
    const toaster = page.locator("section[aria-label^='Notifications']");
    await expect(toaster).toBeAttached();
    await expect(toaster).toHaveAttribute("aria-live", "polite");
    await expect(page.locator("[data-sonner-toaster]")).toHaveCount(0);
    await page.waitForLoadState("networkidle");

    const layout = await page.evaluate(() => {
      const box = document.querySelector("h1 img")!.getBoundingClientRect();
      return {
        layoutShift: (window as unknown as { __layoutShift: { shift: number } }).__layoutShift.shift,
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        verticalOverflow: document.documentElement.scrollHeight - window.innerHeight,
        offsetX: box.left + box.width / 2 - window.innerWidth / 2,
        offsetY: box.top + box.height / 2 - window.innerHeight / 2,
      };
    });
    expect(layout.layoutShift).toBe(0);
    expect(layout.bodyBackground).toBe("rgb(255, 255, 255)");
    expect(layout.horizontalOverflow).toBe(0);
    expect(layout.verticalOverflow).toBe(0);
    expect(Math.abs(layout.offsetX)).toBeLessThanOrEqual(1);
    expect(Math.abs(layout.offsetY)).toBeLessThanOrEqual(1);

    await saveUiGateSnapshot(page, GROUP, "root");
    await page.screenshot({ path: testInfo.outputPath(`root-${viewport.width}.png`) });

    // An undeclared path renders the root notFoundComponent (DataState "not-available").
    await page.goto("/synthetic-undeclared-path");
    const notFound = page.locator("[data-slot='data-state'][data-status='not-available']");
    await expect(notFound).toHaveText("This page is not available.");
    await expect(page).toHaveTitle("DotTeam");
    await saveUiGateSnapshot(page, GROUP, "not-found");
    await page.screenshot({ path: testInfo.outputPath(`not-found-${viewport.width}.png`) });

    expect(errors).toEqual([]);
  });
}

test("the saved / and not-found snapshots pass the UI gate at 390, 1366 and 1536 px", async () => {
  test.setTimeout(300_000);
  const snapshots = (await readdir(GROUP_DIR)).filter((name) => name.endsWith(".html")).sort();
  expect(snapshots).toEqual(
    VIEWPORTS.flatMap((viewport) => [`not-found-${viewport.width}.html`, `root-${viewport.width}.html`]).sort(),
  );

  const { status, output } = await runUiGate(GROUP_DIR);
  expect(failedCheckIds(output), output).toEqual([]);
  expect(status, output).toBe(0);
  expect(output.match(/^PASS .+\(\d+ px\)$/gm)).toHaveLength(snapshots.length);
});

/** Copies a fixture into a fresh directory as `<name>-<width>.html` and runs the gate on it. */
async function gateFixture(fixture: string, width: number): Promise<{ status: number | null; output: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dotteam-ui-gate-"));
  try {
    const snapshotDir = path.join(dir, "fixture");
    await mkdir(snapshotDir);
    const name = fixture.replace(/^ui-gate-/, "").replace(/\.html$/, `-${width}.html`);
    await copyFile(path.join(FIXTURES_DIR, fixture), path.join(snapshotDir, name));
    return await runUiGate(snapshotDir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Radius is a desktop-only contract check, so every fixture is gated at 1366 px.
const FIXTURE_WIDTH = 1366;

// Each fixture is an A1a page with exactly one Visual Contract breach; the gate
// must fail on that breach alone.
const BREACH_FIXTURES = [
  { fixture: "ui-gate-gradient.html", failedChecks: ["gradient"] },
  { fixture: "ui-gate-radius.html", failedChecks: ["radius"] },
  { fixture: "ui-gate-tiny-text.html", failedChecks: ["text-floor", "tiny-text"] },
  { fixture: "ui-gate-icon-tile.html", failedChecks: ["icon-tile"] },
  { fixture: "ui-gate-dark.html", failedChecks: ["light-canvas"] },
  // A modal overlay that is opaque is a dark surface, whatever its data-slot.
  { fixture: "ui-gate-scrim-opaque.html", failedChecks: ["light-canvas"] },
  // The translucent scrim color is exempt only on a dialog, alert-dialog or sheet overlay.
  { fixture: "ui-gate-scrim-unslotted.html", failedChecks: ["light-canvas"] },
] as const;

for (const breach of BREACH_FIXTURES) {
  test(`ui-gate.mjs exits 1 on ${breach.fixture}`, async () => {
    test.setTimeout(120_000);
    const { status, output } = await gateFixture(breach.fixture, FIXTURE_WIDTH);
    expect(failedCheckIds(output), output).toEqual([...breach.failedChecks]);
    expect(status, output).toBe(1);
  });
}

// A1a pages without a breach that a naive dark-surface scan would fail.
const PASS_FIXTURES = [
  // An open dialog over the compiled `bg-foreground/50` scrim of dialog.tsx, alert-dialog.tsx and sheet.tsx.
  "ui-gate-scrim.html",
  // A large dark box entirely outside the viewport.
  "ui-gate-offscreen.html",
] as const;

for (const fixture of PASS_FIXTURES) {
  test(`ui-gate.mjs exits 0 on ${fixture}`, async () => {
    test.setTimeout(120_000);
    const { status, output } = await gateFixture(fixture, FIXTURE_WIDTH);
    expect(failedCheckIds(output), output).toEqual([]);
    expect(status, output).toBe(0);
  });
}

test("a saved snapshot keeps images inside srcdoc frames and the live checkbox and radio state", async ({ page }) => {
  const group = "ui-gate-snapshot-state";
  try {
    await page.setViewportSize(VIEWPORTS[0]);
    await page.goto("/");
    await page.evaluate(async () => {
      const host = document.createElement("div");
      host.innerHTML =
        "<input type=checkbox id=ticked><input type=checkbox id=cleared checked><input type=radio id=picked>" +
        "<input id=typed><iframe></iframe>";
      document.body.append(host);
      for (const [id, checked] of [["ticked", true], ["cleared", false], ["picked", true]] as const) {
        host.querySelector<HTMLInputElement>(`#${id}`)!.checked = checked;
      }
      host.querySelector<HTMLInputElement>("#typed")!.value = "synthetic typed text";
      const frame = host.querySelector("iframe")!;
      frame.setAttribute("sandbox", "allow-same-origin");
      const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      frame.srcdoc = '<!doctype html><title>Preview</title><img src="/brand/dotteam-wordmark.svg" alt="dotteam.">';
      await loaded;
    });
    const file = await saveUiGateSnapshot(page, group, "state");
    expect(await readFile(file, "utf8")).not.toContain("synthetic typed text");

    await page.goto(pathToFileURL(file).href);
    await expect(page.locator("#ticked")).toBeChecked();
    await expect(page.locator("#cleared")).not.toBeChecked();
    await expect(page.locator("#picked")).toBeChecked();
    const image = page.frameLocator("iframe").getByRole("img", { name: "dotteam." });
    await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  } finally {
    // Not a screen: it must not reach the full gate.
    await rm(path.join(UI_GATE_DIR, group), { recursive: true, force: true });
  }
});

test("ui-gate.mjs exits 2 on a snapshot narrower than 320 px", async () => {
  const { status, output } = await gateFixture("ui-gate-scrim.html", 319);
  expect(output).toContain("snapshot width must be at least 320 px");
  expect(status, output).toBe(2);
});

// No route renders the loading state yet, so the component is server-rendered
// through Vite with the app's own aliases and checked in the browser.
test("DataState loading keeps its status live region outside the aria-busy container", async ({ page }) => {
  const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, path.join(APP_ROOT, "vite.config.ts"));
  const server = await createServer({
    configFile: false,
    root: APP_ROOT,
    logLevel: "error",
    appType: "custom",
    resolve: { alias: loaded?.config.resolve?.alias },
    server: { middlewareMode: true, ws: false },
  });
  let markup: string;
  try {
    const { DataState } = (await server.ssrLoadModule("/src/components/data-state/data-state.tsx")) as {
      DataState: ComponentType<{ state: "loading" }>;
    };
    markup = renderToStaticMarkup(createElement(DataState, { state: "loading" }));
  } finally {
    await server.close();
  }
  await page.setContent(`<!doctype html><html lang="en"><body>${markup}</body></html>`);

  const container = page.locator("[data-slot='data-state'][data-status='loading']");
  await expect(container).toHaveAttribute("aria-busy", "true");
  await expect(container).not.toHaveAttribute("role");
  const status = page.getByRole("status");
  await expect(status).toHaveText("Loading…");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).not.toHaveAttribute("aria-busy");
});
