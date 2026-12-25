import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

/** Repository root (this file is `apps/web/tests/e2e/helpers/ui-gate-snapshot.ts`). */
export const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));

/** Git-ignored output directory of the UI gate snapshots (`design/compare/` is ignored). */
export const UI_GATE_DIR = path.join(REPO_ROOT, "design", "compare", "ui-gate");

const SNAPSHOT_SEGMENT = /^[a-z0-9][a-z0-9-]*$/;

/** A same-origin asset the snapshot references, written beside it under its URL path. */
interface SnapshotAsset {
  url: string;
  relativePath: string;
}

/**
 * Writes the rendered page to `design/compare/ui-gate/<group>/<name>-<width>.html`
 * for `ui-gate.mjs`: scripts and module preloads are removed, and the built
 * CSS (plus same-origin images and icons) is copied beside the snapshot under
 * its URL path, with the references rewritten to relative paths (also inside
 * `srcdoc` frames), and checkboxes and radios keep their live state, so the gate
 * renders the same styles without running the app. Returns the snapshot path.
 */
export async function saveUiGateSnapshot(page: Page, group: string, name: string): Promise<string> {
  if (!SNAPSHOT_SEGMENT.test(group) || !SNAPSHOT_SEGMENT.test(name)) {
    throw new Error(`saveUiGateSnapshot: group and name must match ${SNAPSHOT_SEGMENT}`);
  }
  const width = page.viewportSize()?.width;
  if (!width) {
    throw new Error("saveUiGateSnapshot: the page has no fixed viewport width");
  }

  const { html, assets, inlineStyles } = await page.evaluate(() => {
    const root = document.documentElement.cloneNode(true) as HTMLElement;
    // Markup holds only the initial checked state. Typed text is left out on purpose: it may hold a share address.
    const toggles = "input[type='checkbox'], input[type='radio']";
    const live = document.documentElement.querySelectorAll<HTMLInputElement>(toggles);
    root.querySelectorAll(toggles).forEach((copy, index) => copy.toggleAttribute("checked", live[index]!.checked));
    for (const node of root.querySelectorAll("script, link[rel='modulepreload']")) {
      node.remove();
    }
    const found = new Map<string, { url: string; relativePath: string }>();
    const rewrite = (element: Element, attribute: "href" | "src") => {
      const value = element.getAttribute(attribute);
      if (!value) return;
      const url = new URL(value, document.baseURI);
      if (url.origin !== location.origin) return;
      const relativePath = url.pathname.replace(/^\/+/, "");
      element.setAttribute(attribute, relativePath);
      // A local copy needs no CORS mode (it would block the stylesheet on file://).
      element.removeAttribute("crossorigin");
      found.set(url.href, { url: url.href, relativePath });
    };
    for (const link of root.querySelectorAll("link[rel='stylesheet'], link[rel='icon']")) {
      rewrite(link, "href");
    }
    for (const image of root.querySelectorAll("img[src]")) {
      rewrite(image, "src");
    }
    // A `srcdoc` frame resolves its URLs against this document, so the same relative paths work inside it.
    for (const frame of root.querySelectorAll("iframe[srcdoc]")) {
      const inner = new DOMParser().parseFromString(frame.getAttribute("srcdoc")!, "text/html");
      for (const image of inner.querySelectorAll("img[src]")) {
        rewrite(image, "src");
      }
      frame.setAttribute("srcdoc", `<!doctype html>\n${inner.documentElement.outerHTML}`);
    }
    return {
      html: `<!doctype html>\n${root.outerHTML}\n`,
      assets: [...found.values()],
      inlineStyles: root.querySelectorAll("style").length,
    };
  });

  // The public `UI-09` page carries one hash-allowed inline `<style>` instead of a built stylesheet (`B04-L1-04`).
  if (!assets.some((asset) => asset.relativePath.endsWith(".css")) && inlineStyles === 0) {
    throw new Error("saveUiGateSnapshot: the page links no built stylesheet");
  }

  const groupDir = path.join(UI_GATE_DIR, group);
  await mkdir(groupDir, { recursive: true });
  for (const asset of assets as SnapshotAsset[]) {
    const target = path.resolve(groupDir, asset.relativePath);
    if (!target.startsWith(groupDir + path.sep) || asset.relativePath.split("/").some((part) => part.startsWith("."))) {
      throw new Error(`saveUiGateSnapshot: refusing asset path ${asset.relativePath}`);
    }
    const response = await page.request.get(asset.url);
    if (!response.ok()) {
      throw new Error(`saveUiGateSnapshot: ${asset.url} returned ${response.status()}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await response.body());
  }

  const file = path.join(groupDir, `${name}-${width}.html`);
  await writeFile(file, html);
  return file;
}
