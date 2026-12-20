import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { STATIC_APP_CONTENT_SECURITY_POLICY } from "../../worker/security-headers";
import { OWNER_PERSONA, signInPersona, useSyntheticClientIp } from "./helpers/session-personas";

// TASK-044: CSP measurement with the first modal Radix overlays of the app
// open on the built preview (the "New project" dialog, the project peek sheet,
// the owner select inside the dialog, a filter menu and the mobile filter
// sheet). The current policy must report zero violations; a probe without
// `'unsafe-inline'` in `style-src` measures what those overlays add.

interface CspViolation {
  directive: string;
  blockedURI: string;
  sample: string;
}

async function recordCspViolations(context: BrowserContext): Promise<{ violations: CspViolation[]; console: string[] }> {
  const record = { violations: [] as CspViolation[], console: [] as string[] };
  await context.exposeBinding("__reportCspViolation", (_source, violation: CspViolation) => {
    record.violations.push(violation);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __reportCspViolation: (value: unknown) => void }).__reportCspViolation({
        directive: event.effectiveDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });
  context.on("console", (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) record.console.push(message.text());
  });
  return record;
}

/** Lets a `<style>` element an open overlay injects report its violation. */
async function holdOpen(page: Page): Promise<void> {
  await page.waitForTimeout(500);
}

async function visitDirectory(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/app/projects");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[data-slot=data-table] tbody [data-peek-trigger]").first()).toBeVisible();
}

/** Opens and closes every modal overlay of the loaded directory at 1366 px. */
async function openDesktopOverlays(page: Page): Promise<void> {
  // Filter chip menu (modal Radix dropdown menu).
  await page.locator('[data-filter-chip="Lifecycle"]').click();
  await expect(page.getByRole("menu")).toBeVisible();
  await holdOpen(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Project peek (modal Radix dialog as a sheet).
  await page.locator("[data-slot=data-table] tbody [data-peek-trigger]").first().click();
  const peek = page.locator("[data-project-peek]");
  await expect(peek).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-scroll-locked", /.*/);
  await holdOpen(page);
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);

  // New project dialog, with its owner select open.
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await expect(dialog).toBeVisible();
  await holdOpen(page);
  const owner = dialog.getByRole("combobox", { name: "Accountable owner" });
  await expect(owner).toBeEnabled();
  await owner.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await holdOpen(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

/** Opens and closes the mobile filter sheet at 390 px. */
async function openMobileFilterSheet(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /^Filters/ }).click();
  const sheet = page.getByRole("dialog", { name: "Filter projects" });
  await expect(sheet).toBeVisible();
  await holdOpen(page);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
}

test("the chosen style-src gives zero CSP violations with the directory's modal overlays open", async ({
  page,
  context,
}) => {
  const record = await recordCspViolations(context);
  await useSyntheticClientIp(context);
  await signInPersona(context, OWNER_PERSONA);
  expect((await page.request.get("/app/projects")).headers()["content-security-policy"]).toBe(
    STATIC_APP_CONTENT_SECURITY_POLICY,
  );

  await visitDirectory(page);
  await openDesktopOverlays(page);
  await openMobileFilterSheet(page);

  expect(record.violations).toEqual([]);
  expect(record.console).toEqual([]);
});

test("probe: without 'unsafe-inline' the modal overlays add react-remove-scroll's and Radix Select's injected <style> elements to sonner's", async ({
  browser,
}, testInfo) => {
  const strictPolicy = STATIC_APP_CONTENT_SECURITY_POLICY.replace(
    "style-src 'self' 'unsafe-inline'",
    "style-src 'self' 'report-sample'",
  );
  expect(strictPolicy).not.toBe(STATIC_APP_CONTENT_SECURITY_POLICY);

  // No service worker, so every navigation reaches the route below.
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await context.route("**/*", async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      return route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": strictPolicy },
      });
    });
    const record = await recordCspViolations(context);
    const page = await context.newPage();
    await useSyntheticClientIp(context);
    await signInPersona(context, OWNER_PERSONA);
    await visitDirectory(page);
    const beforeOverlays = record.violations.length;
    await openDesktopOverlays(page);
    await openMobileFilterSheet(page);
    const overlayViolations = record.violations.slice(beforeOverlays);
    await testInfo.attach("csp-strict-probe.json", {
      body: JSON.stringify({ pageLoad: record.violations.slice(0, beforeOverlays), overlays: overlayViolations }, null, 2),
      contentType: "application/json",
    });

    // Inline <style> elements only: no stylesheet file, style attribute or script is blocked.
    expect([...new Set(record.violations.map((violation) => violation.directive))]).toEqual(["style-src-elem"]);
    expect([...new Set(record.violations.map((violation) => violation.blockedURI))]).toEqual(["inline"]);
    // Page load: sonner 2's stylesheet, blocked once when appended empty and once with its CSS.
    const pageLoadSamples = record.violations.slice(0, beforeOverlays).map((violation) => violation.sample);
    expect(pageLoadSamples.some((sample) => sample.startsWith("[data-sonner-toaster]"))).toBe(true);
    expect(pageLoadSamples.filter((sample) => sample !== "" && !sample.startsWith("[data-sonner-toaster]"))).toEqual([]);
    // Overlays: every modal one (menu, sheet, dialog, select) injects react-remove-scroll-bar's
    // scroll-lock stylesheet (`.with-scroll-bars-hidden`, `body[data-scroll-locked]` with the
    // measured scrollbar gap), and the Radix Select adds its viewport scrollbar rule.
    const overlaySamples = [...new Set(overlayViolations.map((violation) => violation.sample.slice(0, 26)))];
    expect(overlaySamples.toSorted()).toEqual([".with-scroll-bars-hidden {", "[data-radix-select-viewpor"]);
  } finally {
    await context.close();
  }
});
