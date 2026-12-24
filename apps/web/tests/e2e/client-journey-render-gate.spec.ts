import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { renderFixtureDocument } from "./client-journey-render-fixture-origin";
import { renderFixture } from "./fixtures/client-journey/render-fixtures";
import { REPO_ROOT, saveUiGateSnapshot } from "./helpers/ui-gate-snapshot";

// TASK-098 / `B04-L1-11`: `ui-gate.mjs` gates `public-*` snapshots (the
// no-login `UI-09` page) with `ui-audit check --surface public` and no admin
// geometry contract, keeps the A1a light-canvas check for them, and keeps
// `--surface admin --contract design/admin-contract.json` for every other
// snapshot (ui-gate-root.spec.ts proves the admin gate end to end).

const UI_GATE_SCRIPT = fileURLToPath(new URL("./ui-gate.mjs", import.meta.url));
const FIXTURES_DIR = fileURLToPath(new URL("./fixtures/", import.meta.url));
const BRAND_DIR = fileURLToPath(new URL("../../public/brand/", import.meta.url));

function runUiGate(dir: string): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [UI_GATE_SCRIPT, dir], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
}

/** Ids of the failed checks: ui-audit floor gates and measured contract/canvas lines. */
function failedCheckIds(output: string): string[] {
  const ids = new Set<string>();
  for (const line of output.split("\n")) {
    const id = /^FAIL {2,}([a-z-]+)/.exec(line)?.[1] ?? /^- FAIL \d+px ([a-z-]+) /.exec(line)?.[1];
    if (id) ids.add(id);
  }
  return [...ids].sort();
}

/** Ids of the measured `- PASS|FAIL <width>px <id>` lines (geometry contract and light canvas). */
function measuredCheckIds(output: string): string[] {
  return [...new Set([...output.matchAll(/^- (?:PASS|FAIL) \d+px ([a-z-]+) /gm)].map((match) => match[1]!))].sort();
}

/** Writes snapshots into a fresh directory, runs the gate on it and removes it. */
async function gateSnapshots(files: Record<string, string | { copyOf: string }>): Promise<{ status: number | null; output: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dotteam-cj-gate-"));
  try {
    const snapshotDir = path.join(dir, "snapshots");
    await mkdir(path.join(snapshotDir, "brand"), { recursive: true });
    for (const brand of ["dotteam-wordmark.svg", "dotteam-monogram.svg"]) {
      await copyFile(path.join(BRAND_DIR, brand), path.join(snapshotDir, "brand", brand));
    }
    for (const [name, content] of Object.entries(files)) {
      const target = path.join(snapshotDir, name);
      if (typeof content === "string") await writeFile(target, content);
      else await copyFile(path.join(FIXTURES_DIR, content.copyOf), target);
    }
    return await runUiGate(snapshotDir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A renderer document as a file snapshot: no script, `/brand/*` relative to the snapshot. */
function documentSnapshot(): string {
  return renderFixtureDocument(renderFixture("retainer-unknown"), "public")
    .replace(/<script>[\s\S]*?<\/script>/, "")
    .replaceAll('"/brand/', '"brand/');
}

test.describe.configure({ mode: "serial" });

test("a public-* snapshot runs ui-audit --surface public without the admin contract and passes", async () => {
  test.setTimeout(180_000);
  const { status, output } = await gateSnapshots({ "public-retainer-unknown-390.html": documentSnapshot() });
  expect(output).toContain("(390 px) [public surface, no contract]");
  expect(output).not.toContain("mode: --surface admin");
  // Only the light-canvas check is measured; no geometry contract line.
  expect(measuredCheckIds(output)).toEqual(["light-canvas"]);
  expect(failedCheckIds(output), output).toEqual([]);
  expect(status, output).toBe(0);
});

test("the same document under a non-public name keeps the admin surface and geometry contract", async () => {
  test.setTimeout(180_000);
  const { output } = await gateSnapshots({ "client-journey-390.html": documentSnapshot() });
  expect(output).toContain("(390 px) [admin surface + admin contract]");
  expect(output).toContain("mode: --surface admin");
  expect(measuredCheckIds(output).filter((id) => id !== "light-canvas").length).toBeGreaterThan(0);
});

test("a public-* snapshot still fails a floor gate and the A1a light-canvas check", async () => {
  test.setTimeout(180_000);
  const tiny = await gateSnapshots({ "public-tiny-text-1366.html": { copyOf: "ui-gate-tiny-text.html" } });
  expect(tiny.output).toContain("[public surface, no contract]");
  expect(failedCheckIds(tiny.output), tiny.output).toEqual(["tiny-text"]);
  expect(tiny.status, tiny.output).toBe(1);

  const dark = await gateSnapshots({ "public-dark-1366.html": { copyOf: "ui-gate-dark.html" } });
  expect(failedCheckIds(dark.output), dark.output).toContain("light-canvas");
  expect(dark.status, dark.output).toBe(1);
});

test("saveUiGateSnapshot still refuses a page with neither a built stylesheet nor an inline <style>", async ({ page }) => {
  await page.setContent("<!doctype html><html lang=\"en\"><body><h1>Unstyled</h1></body></html>");
  await expect(saveUiGateSnapshot(page, "client-journey-render-unstyled", "public-unstyled")).rejects.toThrow(/no built stylesheet/);
});
