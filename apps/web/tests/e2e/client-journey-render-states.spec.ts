import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type Page } from "@playwright/test";
import {
  FIXTURE_PAGE_PATH,
  isAllowedFixtureRequest,
  openFixturePage,
  startFixtureOrigin,
  type FixtureOrigin,
} from "./client-journey-render-fixture-origin";
import { CLIENT_JOURNEY_RENDER_FIXTURES, renderFixture } from "./fixtures/client-journey/render-fixtures";
import { REPO_ROOT, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-098: the `UI-09` Client Journey document (`renderClientJourneyDocument`)
// for every Visual Contract fixture at 360/390/1366/1536 px on a routed origin
// under the `B04-L1-04` hash CSP: the wordmark loads, the hashed print script
// runs (the `Print PDF` button appears), zero CSP violations, no request
// outside the page, `/brand/*` and its media, no page-level horizontal
// scroll, a 16 px body, at most 8 sections, and the summary inside the
// 390×844 first viewport ahead of any media. Each page is saved as a
// `public-*` UI gate snapshot (`gate:client-journey-render`). Preview mode has
// no `href` on pdf or link cards; print emulation keeps version, period, time
// zone and generation time. With `CLIENT_JOURNEY_RENDER_EVIDENCE_DIR` set (for
// example `docs/evidence/task-098`, relative to the repository root), the
// PNGs are written there too, so an ordinary run never rewrites evidence.

const GATE_GROUP = "client-journey-render";
const EVIDENCE_DIR = process.env.CLIENT_JOURNEY_RENDER_EVIDENCE_DIR
  ? path.resolve(REPO_ROOT, process.env.CLIENT_JOURNEY_RENDER_EVIDENCE_DIR)
  : null;
const PHONE = { width: 390, height: 844 } as const;
/** `B04-L1-11` widths; heights as the other screen suites. */
const VIEWPORTS = [{ width: 360, height: 800 }, PHONE, { width: 1366, height: 768 }, { width: 1536, height: 864 }] as const;
/** Fixtures whose summary (status hero and progress at a glance) may run past the 390×844 first viewport. */
const LONG_FIXTURES = new Set(["long-content"]);

interface PageRecord {
  problems: string[];
  violations: string[];
}

let fixtureOrigin: FixtureOrigin;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  fixtureOrigin = await startFixtureOrigin();
});

test.afterAll(async () => {
  await fixtureOrigin?.close();
});

/** Console errors and warnings, page errors, failed or unexpected requests and CSP violations of `page`. */
async function recordPage(page: Page): Promise<PageRecord> {
  const record: PageRecord = { problems: [], violations: [] };
  await page.exposeBinding("__reportCspViolation", (_source, violation: string) => {
    record.violations.push(violation);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __reportCspViolation: (value: string) => void }).__reportCspViolation(
        `${event.effectiveDirective} ${event.blockedURI} ${event.sample}`,
      );
    });
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      record.problems.push(`console ${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => record.problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => record.problems.push(`requestfailed: ${request.url()}`));
  page.on("request", (request) => {
    if (!isAllowedFixtureRequest(fixtureOrigin.origin, request)) record.problems.push(`unexpected request: ${request.url()}`);
  });
  return record;
}

async function writeEvidence(page: Page, name: string): Promise<void> {
  if (EVIDENCE_DIR) await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`), fullPage: true });
}

/** Loads every lazy deliverable image and returns the ones that did not decode. */
async function brokenImages(page: Page): Promise<string[]> {
  const images = page.locator("img");
  for (let index = 0; index < (await images.count()); index += 1) {
    await images.nth(index).scrollIntoViewIfNeeded();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect
    .poll(() => page.evaluate(() => [...document.images].every((image) => image.complete)))
    .toBe(true);
  return page.evaluate(() =>
    [...document.images].filter((image) => image.naturalWidth === 0).map((image) => image.getAttribute("src") ?? ""),
  );
}

for (const fixture of CLIENT_JOURNEY_RENDER_FIXTURES) {
  for (const viewport of VIEWPORTS) {
    test(`public ${fixture.name} at ${viewport.width} px renders under the hash CSP and saves a public-* UI gate snapshot`, async ({
      page,
    }) => {
      const record = await recordPage(page);
      await page.setViewportSize(viewport);
      await openFixturePage(page, fixtureOrigin.origin, fixture, "public");

      const wordmark = page.locator("header img.cj-wordmark");
      await expect(wordmark).toHaveAttribute("alt", "dotteam.");
      await expect.poll(() => wordmark.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      // The print button is hidden until the hash-allowed script runs.
      await expect(page.getByRole("button", { name: "Print PDF" })).toBeVisible();

      const layout = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
        const summary = box("[data-cj-summary]")!;
        // Progress at a glance: the percent and its basis line, or the first KPI row.
        const progress = (box("[data-cj-progress-basis]") ?? box("[data-cj-kpis] tbody tr") ?? box("#cj-progress"))!;
        const media = box(".cj-card-media");
        const title = document.querySelector("h1")!;
        return {
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
          bodyFontSize: getComputedStyle(document.body).fontSize,
          bodyBackground: getComputedStyle(document.body).backgroundColor,
          titleFontSize: Number.parseFloat(getComputedStyle(title).fontSize),
          headers: document.querySelectorAll("body > header").length,
          footers: document.querySelectorAll("body > footer").length,
          sections: document.querySelectorAll("main section").length,
          summaryTop: summary.top + window.scrollY,
          summaryBottom: progress.bottom + window.scrollY,
          mediaTop: media ? media.top + window.scrollY : null,
          progressBars: document.querySelectorAll("progress, [role='progressbar']").length,
          appLinks: [...document.querySelectorAll("a[href]")].filter((link) => /^\/(?:app|api)\b/.test(new URL((link as HTMLAnchorElement).href).pathname)).length,
        };
      });
      expect(layout.horizontalOverflow).toBeLessThanOrEqual(0);
      expect(layout.bodyFontSize).toBe("16px");
      expect(layout.bodyBackground).toBe("rgb(255, 255, 255)");
      expect(layout.titleFontSize).toBeGreaterThanOrEqual(32);
      expect(layout.titleFontSize).toBeLessThanOrEqual(40);
      expect(layout.headers).toBe(1);
      expect(layout.footers).toBe(1);
      expect(layout.sections).toBeLessThanOrEqual(8);
      expect(layout.appLinks).toBe(0);
      // Summary before heavy media; on the phone the whole summary sits in the first viewport.
      expect(layout.summaryTop).toBeLessThan(viewport.height);
      if (layout.mediaTop !== null) expect(layout.summaryBottom).toBeLessThanOrEqual(layout.mediaTop);
      if (viewport.width === PHONE.width && !LONG_FIXTURES.has(fixture.name)) {
        expect(layout.summaryBottom).toBeLessThanOrEqual(PHONE.height);
      }
      if (fixture.snapshot.progress.reportingMode === "retainer") {
        expect(layout.progressBars).toBe(0);
        await expect(page.locator("[data-cj-kpis]")).toContainText("Unknown");
      }

      expect(await brokenImages(page)).toEqual([]);
      await writeEvidence(page, `public-${fixture.name}-${viewport.width}`);
      expect(record.violations).toEqual([]);
      expect(record.problems).toEqual([]);
      // The gate measures the expanded update too: text inside a closed <details> has no paint to measure.
      await page.evaluate(() => document.querySelectorAll("details").forEach((details) => (details.open = true)));
      // Last: the helper rewrites image URLs on a detached clone, which makes the browser fetch them once more.
      await saveUiGateSnapshot(page, GATE_GROUP, `public-${fixture.name}`);
    });
  }
}

test("preview mode shows the draft banner, runs no script and renders pdf and link cards without href", async ({ page }) => {
  const record = await recordPage(page);
  for (const viewport of [PHONE, { width: 1366, height: 768 }]) {
    await page.setViewportSize(viewport);
    await openFixturePage(page, fixtureOrigin.origin, renderFixture("finite-50"), "preview");
    await expect(page.getByText("Draft preview — not published")).toBeVisible();
    await expect(page.locator("script")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Print PDF" })).toHaveCount(0);
    // A draft claims neither freshness nor a publication date.
    const status = page.locator("[data-cj-freshness]");
    await expect(status).toHaveAttribute("data-cj-freshness", "preview");
    await expect(status.locator(".cj-badge")).toHaveText("Not published yet");
    await expect(status).toContainText("Preview of Version 3");
    await expect(page.locator(".cj-badge--current, .cj-badge--awaiting")).toHaveCount(0);
    await expect(page.locator(".cj-badge").filter({ hasText: /^Current$/ })).toHaveCount(0);
    const facts = page.locator("[data-cj-print-facts]");
    await expect(facts.locator("dt")).toHaveText(["Version", "Status", "Reporting period", "Time zone", "Generated"]);
    await expect(facts.locator("div", { has: page.getByText("Status", { exact: true }) }).locator("dd")).toHaveText("Not published yet");
    for (const kind of ["pdf", "link"]) {
      const card = page.locator(`[data-cj-deliverable="${kind}"]`);
      await expect(card).toHaveCount(1);
      await expect(card.locator("[href]")).toHaveCount(0);
    }
    await expect(page.locator("[data-cj-deliverable='link']")).toContainText("Link · staging.example.com");
    // No link anywhere in the preview document body.
    await expect(page.locator("body [href]")).toHaveCount(0);
    expect(await brokenImages(page)).toEqual([]);
    await writeEvidence(page, `preview-finite-50-${viewport.width}`);
    // A printed draft still says it is not published.
    await page.emulateMedia({ media: "print" });
    await expect(page.getByText("Draft preview — not published")).toBeVisible();
    await page.emulateMedia({ media: null });
  }
  expect(record.violations).toEqual([]);
  expect(record.problems).toEqual([]);
});

test("print emulation hides the print button, opens details and keeps version, period, time zone and generation time", async ({
  page,
}) => {
  const record = await recordPage(page);
  await page.setViewportSize({ width: 1366, height: 768 });
  await openFixturePage(page, fixtureOrigin.origin, renderFixture("finite-50"), "public");
  await expect(page.getByRole("button", { name: "Print PDF" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  // The fixed print script opens every collapsed detail before printing.
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await expect(page.locator("details.cj-details")).toHaveAttribute("open", "");
  await expect(page.getByRole("button", { name: "Print PDF" })).toBeHidden();
  const facts = page.locator("[data-cj-print-facts]");
  await expect(facts).toBeVisible();
  for (const text of ["Version 3", "23 Dec 2026, 14:05 WIB", "1 Dec 2026 – 31 Dec 2026", "Asia/Jakarta (WIB)", "24 Dec 2026, 09:00 WIB"]) {
    await expect(facts).toContainText(text);
  }
  await expect(page.locator("#cj-update")).toContainText("In progress: the two-step checkout");
  expect(await brokenImages(page)).toEqual([]);
  await writeEvidence(page, "print-finite-50-1366");
  expect(record.violations).toEqual([]);
  expect(record.problems).toEqual([]);
});

test("keyboard order follows the reading order with a visible focus ring, and reduced motion removes transitions", async ({
  page,
}) => {
  const record = await recordPage(page);
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openFixturePage(page, fixtureOrigin.origin, renderFixture("finite-50"), "public");
  await expect(page.getByRole("button", { name: "Print PDF" })).toBeVisible();

  const order: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      const style = getComputedStyle(element);
      return { text: element.textContent?.trim() ?? "", outline: `${style.outlineStyle} ${style.outlineWidth}` };
    });
    expect(focused.outline, focused.text).toBe("solid 2px");
    order.push(focused.text);
  }
  expect(order).toEqual([
    "Read the full update",
    "Download PDF: Content plan",
    "Visit staging.example.com: Staging preview",
    "Print PDF",
  ]);
  const transition = await page.locator(".cj-card-action").first().evaluate((link) => getComputedStyle(link).transitionDuration);
  expect(transition).toBe("0s");
  expect(page.url()).toBe(`${fixtureOrigin.origin}${FIXTURE_PAGE_PATH}`);
  expect(record.violations).toEqual([]);
  expect(record.problems).toEqual([]);
});
