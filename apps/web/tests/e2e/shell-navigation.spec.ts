import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SIDEBAR_EXPANDED_STORAGE_KEY } from "../../src/app/features/shell/sidebar-preference";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-038: the responsive three-tier `/app` shell and its navigation
// registry, as `owner` and as an invited Staff member. `gate:shell` gates the
// snapshots this suite writes to `design/compare/ui-gate/shell`.

const SHELL_GATE_GROUP = "shell";
const TABS = { width: 390, height: 844 } as const;
const RAIL = { width: 768, height: 1024 } as const;
const RAIL_WIDEST = { width: 1023, height: 768 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;

const ME_PATH = "/api/v1/me";
const SIDEBAR_EXPANDED_PX = 256;
const SIDEBAR_COLLAPSED_PX = 48;
const HEADER_PX = 64;
const MIN_TOUCH_PX = 44;
/** Computed `ring-2` in the brand color (#4F46E5). */
const FOCUS_RING = "rgb(79, 70, 229) 0px 0px 0px 2px";

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, SHELL_GATE_GROUP), { recursive: true, force: true });
});

async function openAs(page: Page, persona: Persona, appPath: string, viewport: Viewport): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

function sidebarContainer(page: Page): Locator {
  return page.locator("[data-slot=sidebar-container]");
}

function primaryNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Primary" });
}

function shellTitle(page: Page): Locator {
  return page.getByRole("banner").locator("[data-slot=shell-title]");
}

function accountMenuTrigger(page: Page): Locator {
  return page.getByRole("button", { name: /^Account menu/ });
}

async function widthOf(locator: Locator): Promise<number> {
  return (await locator.boundingBox())?.width ?? 0;
}

async function expectSidebarWidth(page: Page, width: number): Promise<void> {
  await expect.poll(() => widthOf(sidebarContainer(page))).toBe(width);
}

/** One `<main>`, one header (64 px), one visible primary navigation. */
async function expectShellLandmarks(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.getByRole("banner")).toHaveCount(1);
  expect((await page.getByRole("banner").boundingBox())?.height).toBe(HEADER_PX);
  await expect(primaryNav(page)).toHaveCount(1);
  await expect(primaryNav(page)).toBeVisible();
}

/**
 * DEC-018: no search, notifications or command palette anywhere in the shell.
 * Scoped to the shell chrome (header, sidebar, tab bar): page content such as a
 * directory filter or a project named "Search Index Rebuild" is not a module.
 */
async function expectNoDisabledModules(page: Page): Promise<void> {
  const chrome = page.locator('header, [data-slot="sidebar-container"], [data-slot="mobile-tab-bar"]');
  expect(await chrome.count()).toBeGreaterThanOrEqual(2);
  await expect(chrome.getByRole("search")).toHaveCount(0);
  await expect(chrome.getByRole("combobox")).toHaveCount(0);
  await expect(chrome.getByRole("textbox")).toHaveCount(0);
  await expect(chrome.getByRole("button", { name: /search|notification|command/i })).toHaveCount(0);
  await expect(chrome.getByRole("link", { name: /search|notification|command/i })).toHaveCount(0);
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  // Two moves: Radix closes a tooltip on the first pointer move outside its grace area.
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Saves `<name>-<width>.html` gate snapshots and screenshots of the current page at each viewport. */
async function snapshotShell(
  page: Page,
  testInfo: TestInfo,
  name: string,
  viewports: readonly Viewport[],
): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, SHELL_GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
  }
}

test("owner sidebar at 1366 px: registry items, Settings current on /app/settings/*, no disabled module", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/settings/teams", DESKTOP);

  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  await expectShellLandmarks(page);
  await expectNoDisabledModules(page);
  const links = primaryNav(page).getByRole("link");
  await expect(links).toHaveText(["Overview", "Projects", "Settings"]);
  const settings = primaryNav(page).getByRole("link", { name: "Settings" });
  await expect(settings).toHaveAttribute("href", "/app/settings/members");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await expect(primaryNav(page).locator("[aria-current]")).toHaveCount(1);
  await expect(shellTitle(page)).toHaveText("Settings");
  const collapseBox = await page.getByRole("button", { name: "Collapse sidebar" }).boundingBox();
  expect([collapseBox?.width, collapseBox?.height]).toEqual([36, 36]);

  // White canvas, #F8FAFC sidebar, #E2E8F0 hairline; brand only on the current item.
  const colors = await page.evaluate(() => {
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    return {
      body: getComputedStyle(document.body).backgroundColor,
      sidebar: style("[data-slot=sidebar-inner]").backgroundColor,
      sidebarBorder: style("[data-slot=sidebar-container]").borderInlineEndColor,
      currentText: style("nav [aria-current=page]").color,
      currentBackground: style("nav [aria-current=page]").backgroundColor,
      otherText: style("nav a:not([aria-current])").color,
    };
  });
  expect(colors).toEqual({
    body: "rgb(255, 255, 255)",
    sidebar: "rgb(248, 250, 252)",
    sidebarBorder: "rgb(226, 232, 240)",
    currentText: "rgb(79, 70, 229)",
    currentBackground: "rgb(238, 242, 255)",
    otherText: "rgb(71, 85, 105)",
  });

  // Nav labels stay on one line.
  for (const link of await links.all()) {
    expect((await link.boundingBox())?.height, await link.innerText()).toBeLessThanOrEqual(36);
  }

  await page.goto("/app/settings/members");
  await expect(settings).toHaveAttribute("aria-current", "page");
  await page.goto("/app/projects/synthetic-project-1");
  await expect(primaryNav(page).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
  await expect(settings).not.toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
});

test("keyboard reaches skip link, every nav item, the account menu and the collapse control", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);

  const skipLink = page.getByRole("link", { name: "Skip to content" });
  await page.keyboard.press("Tab");
  await expect(skipLink).toBeFocused();
  expect(await widthOf(skipLink)).toBeGreaterThan(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("#app-content")).toBeFocused();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work`);

  await page.goto("/app/work");
  await expect(page.getByRole("banner")).toBeVisible();
  const navLinks = ["Overview", "Projects", "Settings"].map((name) =>
    primaryNav(page).getByRole("link", { name }),
  );
  const order = [
    skipLink,
    ...navLinks,
    accountMenuTrigger(page),
    page.getByRole("button", { name: "Collapse sidebar" }),
  ];
  for (const target of order) {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
    if (navLinks.includes(target)) {
      // 2 px brand focus ring on a keyboard-focused nav item.
      expect(await target.evaluate((element) => getComputedStyle(element).boxShadow)).toContain(FOCUS_RING);
    }
  }

  // The account menu opens from the keyboard, closes on Escape and returns focus.
  await accountMenuTrigger(page).focus();
  await page.keyboard.press("Enter");
  const accountDialog = page.getByRole("dialog", { name: "Account" });
  await expect(accountDialog).toBeVisible();
  await expect(accountDialog).toContainText(OWNER_PERSONA.email);
  await expect(accountDialog).toContainText("Role: owner");
  await expect(accountDialog.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(accountDialog).toHaveCount(0);
  await expect(accountMenuTrigger(page)).toBeFocused();

  // Enter on a nav item navigates and moves the current marker.
  const projects = navLinks[1]!;
  await projects.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/projects`);
  await expect(projects).toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
});

test("desktop collapse to 48 px persists across reloads in localStorage and turns labels into tooltips", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  await snapshotShell(page, testInfo, "work-owner-expanded", [DESKTOP, WIDE]);
  await page.setViewportSize(DESKTOP);

  const collapse = page.getByRole("button", { name: "Collapse sidebar" });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await collapse.click();
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  const expand = page.getByRole("button", { name: "Expand sidebar" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate((key) => localStorage.getItem(key), SIDEBAR_EXPANDED_STORAGE_KEY)).toBe("false");

  await page.reload();
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  const projects = primaryNav(page).getByRole("link", { name: "Projects" });
  await expect(projects).toBeVisible();
  await projects.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Projects");
  await expect(accountMenuTrigger(page)).toBeVisible();
  await snapshotShell(page, testInfo, "work-owner-collapsed", [DESKTOP, WIDE]);

  await page.setViewportSize(DESKTOP);
  await expand.click();
  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  expect(await page.evaluate((key) => localStorage.getItem(key), SIDEBAR_EXPANDED_STORAGE_KEY)).toBe("true");
  await page.reload();
  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  expect(errors).toEqual([]);
});

test("768–1023 px show a fixed 48 px icon rail with tooltip labels and no tabs", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/projects", RAIL);

  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  await expectShellLandmarks(page);
  await expectNoDisabledModules(page);
  await expect(page.locator("[data-slot=mobile-tab-bar]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /(Collapse|Expand) sidebar/ })).toHaveCount(0);
  await expect(primaryNav(page).getByRole("link")).toHaveText(["Overview", "Projects", "Settings"]);
  await expect(primaryNav(page).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");

  // A keyboard user gets the label as a tooltip too.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(primaryNav(page).getByRole("link", { name: "Overview" })).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText("Overview");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tooltip")).toHaveText("Projects");

  // The rail ignores the sidebar shortcut and leaves the desktop preference alone.
  await page.keyboard.press("Control+b");
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  expect(await page.evaluate((key) => localStorage.getItem(key), SIDEBAR_EXPANDED_STORAGE_KEY)).toBeNull();
  await snapshotShell(page, testInfo, "projects-owner-rail", [RAIL]);

  await page.setViewportSize(RAIL_WIDEST);
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  await page.setViewportSize(DESKTOP);
  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  expect(errors).toEqual([]);
});

test("the account menu opens from the collapsed 48 px sidebar and the 768 px rail, reaches Sign out and returns focus on Escape", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  const accountDialog = page.getByRole("dialog", { name: "Account" });
  const dialogSignOut = accountDialog.getByRole("button", { name: "Sign out" });

  // Collapsed desktop, pointer: the popover trigger is also the "Account" tooltip trigger.
  await accountMenuTrigger(page).hover();
  await expect(page.getByRole("tooltip")).toHaveText("Account");
  await accountMenuTrigger(page).click();
  await expect(accountDialog).toBeVisible();
  await expect(accountDialog).toContainText(OWNER_PERSONA.email);
  await expect(dialogSignOut).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(accountDialog).toHaveCount(0);
  await expect(accountMenuTrigger(page)).toBeFocused();

  // 768 px rail, keyboard.
  await page.setViewportSize(RAIL);
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  await accountMenuTrigger(page).focus();
  await page.keyboard.press("Enter");
  await expect(accountDialog).toBeVisible();
  await expect(dialogSignOut).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(accountDialog).toHaveCount(0);
  await expect(accountMenuTrigger(page)).toBeFocused();

  // Sign out works from the rail.
  await page.keyboard.press("Enter");
  await expect(dialogSignOut).toBeFocused();
  const signedOut = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-out");
  await page.keyboard.press("Enter");
  expect((await signedOut).status()).toBe(200);
  await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
  expect((await page.context().request.get(ME_PATH)).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("390 px: five labelled 44 px bottom tabs above the safe area; More holds Settings and Sign out for owner", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/work", TABS);

  await expect(sidebarContainer(page)).toHaveCount(0);
  await expectShellLandmarks(page);
  await expectNoDisabledModules(page);
  await expect(page.locator("main")).toHaveText("Not available yet");
  const tabBar = primaryNav(page);
  const tabs = tabBar.getByRole("link");
  await expect(tabs).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
  await expect(tabBar.getByRole("link", { name: "Work" })).toHaveAttribute("aria-current", "page");
  await expect(tabBar.locator("[aria-current]")).toHaveCount(1);
  for (const tab of await tabs.all()) {
    const box = (await tab.boundingBox())!;
    expect(box.width, await tab.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    expect(box.height, await tab.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    // One line per label.
    expect(await tab.locator("span").evaluate((label) => label.getClientRects().length)).toBe(1);
  }
  const bar = await tabBar.evaluate((element) => ({
    paddingBottom: (element as HTMLElement).style.paddingBottom,
    bottom: element.getBoundingClientRect().bottom,
    contentPadding: parseFloat(getComputedStyle(document.getElementById("app-content")!).paddingBottom),
    barHeight: element.getBoundingClientRect().height,
  }));
  expect(bar.paddingBottom).toBe("env(safe-area-inset-bottom)");
  expect(bar.bottom).toBe(TABS.height);
  expect(bar.contentPadding).toBeGreaterThanOrEqual(bar.barHeight);
  await snapshotShell(page, testInfo, "work-owner", GATE_VIEWPORTS);

  await page.setViewportSize(TABS);
  await tabBar.getByRole("link", { name: "More" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/more`);
  await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
  const moreSettings = page.getByRole("navigation", { name: "More destinations" }).getByRole("link", { name: "Settings" });
  await expect(moreSettings).toHaveAttribute("href", "/app/settings/members");
  const signOut = page.getByRole("main").getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  expect((await signOut.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expect(page.locator("main")).toHaveCount(1);
  await snapshotShell(page, testInfo, "more-owner", [TABS]);

  await moreSettings.click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/settings/members`);
  await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");

  await page.goto("/app/more");
  const signedOut = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-out");
  await page.getByRole("main").getByRole("button", { name: "Sign out" }).click();
  expect((await signedOut).status()).toBe(200);
  await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
  expect((await page.context().request.get(ME_PATH)).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("an invited Staff member never sees Settings and signs out from the desktop account menu", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const staff = await createInvitedMember("staff");
  await openAs(page, staff, "/app/work", DESKTOP);

  await expectSidebarWidth(page, SIDEBAR_EXPANDED_PX);
  await expectShellLandmarks(page);
  await expect(primaryNav(page).getByRole("link")).toHaveText(["Overview", "Projects"]);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByText(`Signed in as ${staff.name}`)).toBeVisible();
  await snapshotShell(page, testInfo, "work-staff", GATE_VIEWPORTS);

  await page.setViewportSize(RAIL);
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  await expect(primaryNav(page).getByRole("link")).toHaveText(["Overview", "Projects"]);

  await page.setViewportSize(TABS);
  await page.goto("/app/more");
  await expect(page.getByRole("navigation", { name: "More destinations" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("Role: Staff");
  await expect(page.getByRole("main").getByRole("button", { name: "Sign out" })).toBeVisible();
  await snapshotShell(page, testInfo, "more-staff", [TABS]);

  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  await accountMenuTrigger(page).click();
  const accountDialog = page.getByRole("dialog", { name: "Account" });
  await expect(accountDialog).toContainText("Role: Staff");
  const signedOut = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/sign-out");
  await accountDialog.getByRole("button", { name: "Sign out" }).click();
  expect((await signedOut).status()).toBe(200);
  await page.waitForURL(`${E2E_ORIGIN}/sign-in`);
  expect((await page.context().request.get(ME_PATH)).status()).toBe(401);
  expect(errors).toEqual([]);
});

test("an unknown /app/* path shows a neutral not-found state inside the shell, behind the session boundary", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);

  await page.setViewportSize(DESKTOP);
  await page.goto("/app/no-such-page");
  await page.waitForURL((url) => url.pathname === "/sign-in");
  expect(new URL(page.url()).searchParams.get("next")).toBe("/app/no-such-page");

  await openAs(page, OWNER_PERSONA, "/app/no-such-page/deeper", DESKTOP);
  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText("This page is not available.");
  await expectShellLandmarks(page);
  await expect(primaryNav(page).locator("[aria-current]")).toHaveCount(0);
  await expect(shellTitle(page)).toHaveCount(0);
  await snapshotShell(page, testInfo, "not-found-owner", GATE_VIEWPORTS);

  await page.setViewportSize(TABS);
  await expect(notFound).toBeVisible();
  await expectShellLandmarks(page);
  await expect(primaryNav(page).locator("[aria-current]")).toHaveCount(0);

  await page.goto("/app/inbox");
  await expect(page.locator("main[data-route-id='/app/inbox']")).toHaveText("Not available yet");
  await expectShellLandmarks(page);
  expect(errors).toEqual([]);
});
