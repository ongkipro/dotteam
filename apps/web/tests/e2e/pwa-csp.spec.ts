import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { STATIC_APP_CONTENT_SECURITY_POLICY } from "../../worker/security-headers";
import { OWNER_PERSONA, signInPersona, useSyntheticClientIp } from "./helpers/session-personas";

// TASK-043: Content-Security-Policy `style-src` of the built app. The chosen
// policy (STATIC_APP_CONTENT_SECURITY_POLICY, mirrored in public/_headers) must
// produce zero violations on every page; a probe with `'unsafe-inline'` removed
// measures why it is still needed.

interface CspViolation {
  page: string;
  directive: string;
  blockedURI: string;
  sample: string;
}

const PUBLIC_PAGES = ["/", "/sign-in", "/invite", "/reset-password", "/synthetic-undeclared-path", "/offline.html"];
const APP_PAGES = [
  "/app",
  "/app/work",
  "/app/inbox",
  "/app/more",
  "/app/projects",
  "/app/projects/synthetic-project-1",
  "/app/settings/members",
  "/app/settings/teams",
];

/** Collects `securitypolicyviolation` events and CSP console lines of every page of `context`. */
async function recordCspViolations(context: BrowserContext): Promise<{ violations: CspViolation[]; console: string[] }> {
  const record = { violations: [] as CspViolation[], console: [] as string[] };
  await context.exposeBinding("__reportCspViolation", ({ page }, violation: Omit<CspViolation, "page">) => {
    record.violations.push({ page: new URL(page.url()).pathname, ...violation });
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

async function visit(page: Page, pathname: string): Promise<void> {
  await page.goto(pathname);
  await page.waitForLoadState("networkidle");
}

/**
 * Opens the shell's account menu, a Radix popover (`aria-haspopup="dialog"`,
 * non-modal), and closes it with Escape. The built app has no modal Radix
 * overlay (dialog, sheet, select or dropdown menu) yet.
 */
async function openAndCloseAccountMenu(page: Page): Promise<void> {
  const trigger = page.getByRole("button", { name: /^Account menu/ });
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await trigger.click();
  const popover = page.getByRole("dialog", { name: "Account" });
  await expect(popover).toBeVisible();
  // Lets a style element the open overlay might inject report its violation.
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
}

test("the chosen style-src gives zero CSP violations on every page, a toast and an open overlay", async ({
  page,
  context,
}) => {
  const record = await recordCspViolations(context);

  for (const pathname of PUBLIC_PAGES) {
    await visit(page, pathname);
  }
  expect((await page.request.get("/")).headers()["content-security-policy"]).toBe(
    STATIC_APP_CONTENT_SECURITY_POLICY,
  );

  await useSyntheticClientIp(context);
  await signInPersona(context, OWNER_PERSONA);
  for (const pathname of APP_PAGES) {
    await visit(page, pathname);
  }

  // The shell's account menu (TASK-038) opens its Radix popover overlay.
  await page.setViewportSize({ width: 1366, height: 768 });
  await visit(page, "/app/work");
  await openAndCloseAccountMenu(page);

  // A failed sign-out raises the sonner error toast.
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page, "/app/more");
  await page.route("**/api/auth/sign-out", (route) => route.abort("connectionrefused"), { times: 1 });
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("Sign-out did not complete");

  expect(record.violations).toEqual([]);
  expect(record.console).toEqual([]);
});

test("probe: without 'unsafe-inline' only sonner's injected <style> element is blocked; the account popover adds none", async ({
  browser,
}) => {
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
    for (const pathname of ["/", "/sign-in"]) {
      await visit(page, pathname);
    }
    await useSyntheticClientIp(context);
    await signInPersona(context, OWNER_PERSONA);
    await page.setViewportSize({ width: 1366, height: 768 });
    await visit(page, "/app/work");
    const beforeOverlay = record.violations.length;
    await openAndCloseAccountMenu(page);
    const overlayViolations = record.violations.slice(beforeOverlay);

    expect(record.violations.length).toBeGreaterThan(0);
    // Inline <style> elements only: no stylesheet file, style attribute or script is blocked.
    expect([...new Set(record.violations.map((violation) => violation.directive))]).toEqual(["style-src-elem"]);
    expect([...new Set(record.violations.map((violation) => violation.blockedURI))]).toEqual(["inline"]);
    // sonner 2 injects its stylesheet as a <style> element when the module
    // loads (every page): blocked once when appended empty, once with its CSS.
    expect(record.violations.some((violation) => violation.sample.startsWith("[data-sonner-toaster]"))).toBe(true);
    expect(
      record.violations.filter(
        (violation) => violation.sample !== "" && !violation.sample.startsWith("[data-sonner-toaster]"),
      ),
    ).toEqual([]);
    // The account popover (non-modal Radix popover) injects no <style> element.
    expect(overlayViolations).toEqual([]);
  } finally {
    await context.close();
  }
});
