import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, type Page } from "@playwright/test";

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

/** How long a preview frame's lazy images may take to load before the capture goes on without them. */
const FRAME_IMAGES_TIMEOUT_MS = 10_000;

/** What a full-page capture changed on the live page, kept on `window` until it is put back. */
interface FullPageCaptureState {
  style: HTMLStyleElement;
  frames: { frame: HTMLIFrameElement; style: string | null }[];
  images: { image: HTMLImageElement; loading: string | null }[];
}

type CaptureWindow = Window & { __e2eFullPageCapture?: FullPageCaptureState };

/**
 * Evidence PNG of the page. A viewport capture (`fullPage: false`, a dialog)
 * is taken as is. A full-page capture would show the fixed mobile tab bar in
 * the middle of a long page and cut a `srcdoc` preview at its frame height, so
 * for the time of the screenshot only: the tab bar sits at the end of the page,
 * each visible preview frame loads its lazy images and grows to its document,
 * and the page is scrolled to the top. Every changed `style` and `loading`
 * attribute is put back afterwards, also when the screenshot fails. The app's
 * own styles are not changed.
 */
export async function captureEvidenceScreenshot(page: Page, filePath: string, options: { fullPage: boolean }): Promise<void> {
  if (!options.fullPage) {
    await page.screenshot({ path: filePath, fullPage: false });
    return;
  }
  try {
    await page.evaluate(async (timeoutMs) => {
      const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe[srcdoc]")].filter(
        (frame) => frame.getClientRects().length > 0,
      );
      const style = document.createElement("style");
      style.setAttribute("data-e2e-fullpage-capture", "");
      style.textContent =
        '[data-slot="mobile-tab-bar"] { position: absolute !important; bottom: 0 !important; top: auto !important; }';
      const state: FullPageCaptureState = {
        style,
        frames: frames.map((frame) => ({ frame, style: frame.getAttribute("style") })),
        images: [],
      };
      // Stored before anything changes, so a failure below is still undone.
      (window as CaptureWindow).__e2eFullPageCapture = state;
      document.head.append(style);

      for (const frame of frames) {
        const inner = frame.contentDocument?.documentElement;
        if (!inner) continue;
        const lazy = [...inner.querySelectorAll<HTMLImageElement>("img")].filter((image) => image.loading === "lazy");
        for (const image of lazy) {
          state.images.push({ image, loading: image.getAttribute("loading") });
          image.loading = "eager";
        }
        // Polled, not listened to: the sandbox runs no listener on a node of the frame.
        const deadline = Date.now() + timeoutMs;
        while (lazy.some((image) => !image.complete) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (inner.scrollHeight > frame.clientHeight) {
          frame.style.height = `${inner.scrollHeight + 8}px`;
        }
      }
      window.scrollTo(0, 0);
      // Two frames: the new heights are laid out and painted before the screenshot.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, FRAME_IMAGES_TIMEOUT_MS);
    await page.screenshot({ path: filePath, fullPage: true });
  } finally {
    await page.evaluate(() => {
      const capture = window as CaptureWindow;
      const state = capture.__e2eFullPageCapture;
      delete capture.__e2eFullPageCapture;
      document.querySelectorAll("style[data-e2e-fullpage-capture]").forEach((style) => style.remove());
      const restore = (element: Element, attribute: string, value: string | null) => {
        if (value === null) element.removeAttribute(attribute);
        else element.setAttribute(attribute, value);
      };
      for (const { frame, style } of state?.frames ?? []) restore(frame, "style", style);
      for (const { image, loading } of state?.images ?? []) restore(image, "loading", loading);
    });
  }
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
  // `run-shards.mjs` reads the group from the report: two shards must not write one group.
  test.info().annotations.push({ type: "ui-gate-group", description: group });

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
