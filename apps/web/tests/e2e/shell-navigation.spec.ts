import { rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { MODULE_REGISTRY_IDS, type ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SIDEBAR_EXPANDED_STORAGE_KEY } from "../../src/app/features/shell/sidebar-preference";
import { ALL_MODULES, setModules, withModules } from "./helpers/modules";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { capabilitiesAnswer, errorEnvelope, recordApi, shown } from "./messages-fixture";
import { findProject } from "./project-overview-fixture";

// TASK-038: the responsive three-tier `/app` shell and its navigation
// registry, as `owner` and as an invited Staff member. TASK-055: the Batch 02
// destinations (My Work, Inbox, Updates), the header title of a not-found,
// the neutral tooltip and the focus ring below the sticky header. TASK-077:
// the Batch 03 destinations (Calendar, Teams, Search in the sidebar and More,
// the header Search link), their placeholder routes behind the session
// boundary, the five project tabs (a scrolling strip at 390 px) and the
// capitalized `Owner` role. TASK-099: the leaders' sixth project tab, Client
// (B04-L2-12), with the strip's edge fade. TASK-114: Messages after Inbox in
// the sidebar and first in More, hidden while its flag loads and on error.
// TASK-120: the button of the command palette before the header Search link.
// TASK-202: the groups Operations and Resources follow `GET /modules`, and the
// gate of the module pages. `gate:shell` gates the snapshots this suite writes to
// `design/compare/ui-gate/shell`.

const SHELL_GATE_GROUP = "shell";
/** Module screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.SHELL_NAVIGATION_EVIDENCE_DIR;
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
/** Keyboard focus ring (docs/spec/03 "Focus"): a 2 px canvas offset, then 2 px brand (#4F46E5) to 4 px out. */
const FOCUS_RING = "rgb(255, 255, 255) 0px 0px 0px 2px, rgb(79, 70, 229) 0px 0px 0px 4px";
/** Pixels the focus ring adds outside the element's border box. */
const FOCUS_RING_EXTENT_PX = 4;
/** Keyboard focus ring inset into the element where its strip scrolls (mobile tab bar, project tabs < 768 px). */
const FOCUS_RING_INSET = "rgb(255, 255, 255) 0px 0px 0px 2px inset, rgb(79, 70, 229) 0px 0px 0px 4px inset";
const DAILY = ["Overview", "My Work", "Inbox", "Messages", "Projects", "Updates", "Calendar", "Teams"];
const LEADER_MODULES = ["Workflows", "Requests", "Clients", "Knowledge"];
const STAFF_MODULES = ["Workflows", "Requests", "Knowledge"];
const OWNER_SIDEBAR = [...DAILY, ...LEADER_MODULES, "Search", "Settings"];
const MEMBER_SIDEBAR = [...DAILY, ...STAFF_MODULES, "Search"];
const OWNER_MORE = ["Messages", "Updates", "Calendar", "Teams", ...LEADER_MODULES, "Search", "Settings"];
const MEMBER_MORE = ["Messages", "Updates", "Calendar", "Teams", ...STAFF_MODULES, "Search"];
const MODULES_API = "/api/v1/modules";
/** Every page of a module (TASK-202); `{projectId}` is a seeded project. */
const MODULE_PAGES: readonly { module: ModuleRegistryId; path: string; routeId: string; title: string }[] = [
  { module: "workflows", path: "/app/workflows", routeId: "/app/workflows/", title: "Workflows" },
  { module: "workflows", path: "/app/workflows/w-1", routeId: "/app/workflows/$workflowId", title: "Workflows" },
  { module: "workflows", path: "/app/workflows/runs/r-1", routeId: "/app/workflows/runs/$runId", title: "Workflows" },
  { module: "workflows", path: "/app/projects/{projectId}/workflow", routeId: "/app/projects/$projectId/workflow", title: "Projects" },
  { module: "requests", path: "/app/requests", routeId: "/app/requests", title: "Requests" },
  { module: "requests", path: "/app/projects/{projectId}/requests", routeId: "/app/projects/$projectId/requests", title: "Projects" },
  { module: "clients", path: "/app/clients", routeId: "/app/clients/", title: "Clients" },
  { module: "clients", path: "/app/clients/c-1", routeId: "/app/clients/$clientId", title: "Clients" },
  { module: "knowledge", path: "/app/knowledge", routeId: "/app/knowledge/", title: "Knowledge" },
  { module: "knowledge", path: "/app/knowledge/d-1", routeId: "/app/knowledge/$documentId", title: "Knowledge" },
];
const MODULE_LABELS: Readonly<Record<ModuleRegistryId, string>> = {
  workflows: "Workflows",
  requests: "Requests",
  clients: "Clients",
  knowledge: "Knowledge",
};
/** The project tabs `owner` sees: a leader also gets Client (TASK-099, B04-L2-12). */
const PROJECT_TABS = ["Overview", "Tasks", "Updates", "Timeline", "Handovers", "Client"];
type ScreenReady = (main: Locator) => Promise<void>;
/**
 * Batch 03 routes (TASK-077) and the header title each shows. A route whose screen
 * landed (TASK-088–090) carries its `ready` check; the others still show the placeholder.
 */
const BATCH_03_PLACEHOLDERS: readonly {
  path: string;
  routeId: string;
  /** Header title; `null` above a neutral not-found, which drops it (TASK-088). */
  title: string | null;
  nav: string;
  ready?: ScreenReady;
}[] = [
  {
    path: "/app/calendar",
    routeId: "/app/calendar",
    title: "Calendar",
    nav: "Calendar",
    ready: (main) => expect(main).toHaveAttribute("data-calendar-state", /^(ready|empty)$/),
  },
  {
    path: "/app/teams",
    routeId: "/app/teams/",
    title: "Teams",
    nav: "Teams",
    ready: (main) => expect(main).toHaveAttribute("data-teams-state", /^(ready|empty)$/),
  },
  {
    path: "/app/teams/synthetic-team-1",
    routeId: "/app/teams/$teamId",
    title: null,
    nav: "Teams",
    ready: (main) => expect(main).toHaveAttribute("data-team-workspace-state", "not-found"),
  },
  {
    path: "/app/search",
    routeId: "/app/search",
    title: "Search",
    nav: "Search",
    ready: (main) => expect(main).toHaveAttribute("data-search-state", "initial"),
  },
];
/** Batch 03 project tabs whose screen landed, with their ready check (TASK-089/090). */
const PROJECT_TAB_SCREENS: Partial<Record<"timeline" | "handovers", ScreenReady>> = {
  timeline: (main) => expect(main).toHaveAttribute("data-timeline-state", /^(empty|ready)$/),
  handovers: (main) => expect(main).toHaveAttribute("data-handovers-state", /^(empty|ready)$/),
};

/** The header title of a Batch 03 page; none above a not-found. */
async function expectBatch03Title(page: Page, title: string | null, label?: string): Promise<void> {
  if (title === null) await expect(shellTitle(page), label).toHaveCount(0);
  else await expect(shellTitle(page), label).toHaveText(title);
}

/** A Batch 03 route shows its screen's ready state, or the placeholder until its screen lands. */
async function expectBatch03Route(main: Locator, ready: ScreenReady | undefined, label?: string): Promise<void> {
  if (ready) await ready(main);
  else await expect(main, label).toHaveText("Not available yet");
}
/** Neutral tooltip: text color (#172033) surface, never the brand (`primary`) token. */
const TOOLTIP_BACKGROUND = "rgb(23, 32, 51)";
const BRAND = "rgb(79, 70, 229)";
/** Seeded project (TASK-041) whose Tasks tab the gate snapshots. */
const SEEDED_PROJECT_NAME = "Shared Delivery Platform";

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

let modulesBefore: ModuleRegistryId[];

test.afterAll(async () => {
  await setModules(modulesBefore);
});

test.beforeAll(async () => {
  modulesBefore = await setModules(ALL_MODULES);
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
 * DEC-018: no search field and no notifications in the shell; the command
 * palette (TASK-120) is behind one button named "Shortcuts". Search is a page since Batch 03 (B03-L2-14): the header and the
 * sidebar may only link to `/app/search`. Scoped to the shell chrome (header,
 * sidebar, tab bar): page content such as a directory filter or a project
 * named "Search Index Rebuild" is not a module.
 */
async function expectNoDisabledModules(page: Page): Promise<void> {
  const chrome = page.locator('header, [data-slot="sidebar-container"], [data-slot="mobile-tab-bar"]');
  expect(await chrome.count()).toBeGreaterThanOrEqual(2);
  await expect(chrome.getByRole("search")).toHaveCount(0);
  await expect(chrome.getByRole("combobox")).toHaveCount(0);
  await expect(chrome.getByRole("textbox")).toHaveCount(0);
  await expect(chrome.getByRole("searchbox")).toHaveCount(0);
  await expect(chrome.getByRole("button", { name: /search|notification|command/i })).toHaveCount(0);
  await expect(chrome.getByRole("link", { name: /notification|command/i })).toHaveCount(0);
  await expect(chrome.getByRole("button", { name: "Shortcuts", exact: true })).toHaveCount(1);
  for (const link of await chrome.getByRole("link", { name: /search/i }).all()) {
    await expect(link).toHaveAccessibleName("Search");
    await expect(link).toHaveAttribute("href", "/app/search");
  }
  // The header link and the mobile More entry: never a Search tab in the five mobile tabs.
  await expect(page.locator("[data-slot=mobile-tab-bar]").getByRole("link", { name: /search/i })).toHaveCount(0);
}

function headerSearchLink(page: Page): Locator {
  return page.getByRole("banner").getByRole("link", { name: "Search" });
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
  await expect(links).toHaveText(OWNER_SIDEBAR);
  for (const [name, href] of [
    ["My Work", "/app/work"],
    ["Inbox", "/app/inbox"],
    ["Messages", "/app/messages"],
    ["Updates", "/app/updates"],
    ["Calendar", "/app/calendar"],
    ["Teams", "/app/teams"],
    ["Search", "/app/search"],
  ] as const) {
    await expect(primaryNav(page).getByRole("link", { name, exact: true }), name).toHaveAttribute("href", href);
  }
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

  // Each Batch 02 destination is current on its own page and names the header.
  for (const [name, path, title] of [
    ["My Work", "/app/work", "My Work"],
    ["Inbox", "/app/inbox", "Inbox"],
    ["Updates", "/app/updates", "Updates"],
  ] as const) {
    await page.goto(path);
    if (path === "/app/updates") {
      await expect(page.locator(`main[data-route-id='${path}']`), path).toHaveAttribute("data-rollup-state", /^(empty|ready)$/);
    } else if (path === "/app/work") {
      await expect(page.locator(`main[data-route-id='${path}']`), path).toHaveAttribute(
        "data-my-work-state",
        /^(ready|nothing-assigned)$/,
      );
    } else {
      await expect(page.locator(`main[data-route-id='${path}']`), path).toBeVisible();
    }
    await expect(primaryNav(page).getByRole("link", { name, exact: true }), path).toHaveAttribute("aria-current", "page");
    await expect(primaryNav(page).locator("[aria-current]"), path).toHaveCount(1);
    await expect(shellTitle(page), path).toHaveText(title);
  }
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
  // Messages joins once the server says that rooms are on (TASK-114).
  await expect(primaryNav(page).getByRole("link", { name: "Messages" })).toBeVisible();
  // So do the modules (TASK-202).
  await expect(primaryNav(page).getByRole("link", { name: "Knowledge" })).toBeVisible();
  const navLinks = OWNER_SIDEBAR.map((name) => primaryNav(page).getByRole("link", { name, exact: true }));
  const order = [
    skipLink,
    ...navLinks,
    accountMenuTrigger(page),
    page.getByRole("button", { name: "Collapse sidebar" }),
    page.getByRole("button", { name: "Shortcuts", exact: true }),
    headerSearchLink(page),
  ];
  for (const target of order) {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
    if (navLinks.includes(target)) {
      // 2 px brand focus ring behind a 2 px offset on a keyboard-focused nav item.
      expect(await target.evaluate((element) => getComputedStyle(element).boxShadow)).toContain(FOCUS_RING);
    }
  }

  // The account menu opens from the keyboard, closes on Escape and returns focus.
  await accountMenuTrigger(page).focus();
  await page.keyboard.press("Enter");
  const accountDialog = page.getByRole("dialog", { name: "Account" });
  await expect(accountDialog).toBeVisible();
  await expect(accountDialog).toContainText(OWNER_PERSONA.email);
  // The role reads `Owner`, capitalized like the other roles (TASK-077).
  await expect(accountDialog).toContainText("Role: Owner");
  await expect(accountMenuTrigger(page)).toContainText("Owner");
  await expect(accountDialog.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(accountDialog).toHaveCount(0);
  await expect(accountMenuTrigger(page)).toBeFocused();

  // Enter on a nav item navigates and moves the current marker.
  const projects = primaryNav(page).getByRole("link", { name: "Projects" });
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
  // A neutral tooltip: dark text-color surface with white text, never the brand.
  const tooltip = page.locator("[data-slot=tooltip-content]");
  await expect(tooltip).toHaveCSS("background-color", TOOLTIP_BACKGROUND);
  await expect(tooltip).toHaveCSS("color", "rgb(255, 255, 255)");
  expect(await tooltip.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(BRAND);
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
  await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR);
  await expect(primaryNav(page).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");

  // A keyboard user gets the label as a tooltip too.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(primaryNav(page).getByRole("link", { name: "Overview" })).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText("Overview");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tooltip")).toHaveText("My Work");
  await expect(page.locator("[data-slot=tooltip-content]")).toHaveCSS("background-color", TOOLTIP_BACKGROUND);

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
  await expect(page.locator("main")).toHaveAttribute("data-my-work-state", /^(ready|nothing-assigned)$/);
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
  const moreDestinations = page.getByRole("navigation", { name: "More destinations" });
  await expect(moreDestinations.getByRole("link")).toHaveText(OWNER_MORE);
  for (const [name, href] of [
    ["Calendar", "/app/calendar"],
    ["Teams", "/app/teams"],
    ["Search", "/app/search"],
  ] as const) {
    await expect(moreDestinations.getByRole("link", { name }), name).toHaveAttribute("href", href);
  }
  for (const link of await moreDestinations.getByRole("link").all()) {
    expect((await link.boundingBox())!.height, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  await expect(page.getByRole("main")).toContainText("Role: Owner");
  await expect(moreDestinations.getByRole("link", { name: "Updates" })).toHaveAttribute("href", "/app/updates");
  const moreSettings = moreDestinations.getByRole("link", { name: "Settings" });
  await expect(moreSettings).toHaveAttribute("href", "/app/settings/members");
  const signOut = page.getByRole("main").getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  expect((await signOut.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expect(page.locator("main")).toHaveCount(1);
  await snapshotShell(page, testInfo, "more-owner", [TABS]);

  await moreDestinations.getByRole("link", { name: "Updates" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/updates`);
  await expect(page.locator("main[data-route-id='/app/updates']")).toHaveAttribute("data-rollup-state", /^(empty|ready)$/);
  await expect(tabBar.getByRole("link")).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
  await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
  await expect(shellTitle(page)).toHaveText("Updates");

  // Calendar, Teams and Search keep More current; the header names them.
  for (const placeholder of BATCH_03_PLACEHOLDERS) {
    await page.goto("/app/more");
    if (placeholder.path === "/app/teams/synthetic-team-1") continue;
    await moreDestinations.getByRole("link", { name: placeholder.nav }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${placeholder.path}`);
    await expectBatch03Route(page.locator(`main[data-route-id='${placeholder.routeId}']`), placeholder.ready);
    await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
    await expect(tabBar.locator("[aria-current]")).toHaveCount(1);
    await expectBatch03Title(page, placeholder.title);
  }

  await page.goto("/app/more");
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
  await expect(primaryNav(page).getByRole("link")).toHaveText(MEMBER_SIDEBAR);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByText(`Signed in as ${staff.name}`)).toBeVisible();
  await snapshotShell(page, testInfo, "work-staff", GATE_VIEWPORTS);

  await page.setViewportSize(RAIL);
  await expectSidebarWidth(page, SIDEBAR_COLLAPSED_PX);
  await expect(primaryNav(page).getByRole("link")).toHaveText(MEMBER_SIDEBAR);

  await page.setViewportSize(TABS);
  await page.goto("/app/more");
  await expect(page.getByRole("navigation", { name: "More destinations" }).getByRole("link")).toHaveText(MEMBER_MORE);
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

test("Messages stays hidden while its flag loads, when the read fails and when rooms are off (TASK-114)", async ({ page }) => {
  let answer: (route: Route) => Promise<void> = (route) => route.abort("failed");
  let asked = 0;
  await page.route("**/api/v1/conversations/capabilities", (route) => {
    asked += 1;
    return answer(route);
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  answer = async (route) => {
    await released;
    await route.continue();
  };
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  const links = primaryNav(page).getByRole("link");
  const without = OWNER_SIDEBAR.filter((label) => label !== "Messages");
  await expect.poll(() => asked).toBe(1);
  await expect(links).toHaveText(without);
  release();
  await expect(links).toHaveText(OWNER_SIDEBAR);

  // The first read and its three retries fail; the entry stays away after the last one too.
  answer = (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  let failures = 0;
  const lastFailure = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/v1/conversations/capabilities" && response.status() === 503 && ++failures === 4,
    { timeout: 20_000 },
  );
  await page.reload();
  await shown(page, lastFailure);
  expect(asked).toBe(5);
  await expect(links).toHaveText(without);

  answer = (route) =>
    route.fulfill({ json: { ok: true, rooms: false, dms: false, saves: false, taskLinking: false, messageSearch: false } });
  await page.setViewportSize(TABS);
  const off = capabilitiesAnswer(page);
  await page.goto("/app/more");
  expect(await (await shown(page, off)).json()).toMatchObject({ rooms: false });
  await expect(page.getByRole("navigation", { name: "More destinations" }).getByRole("link")).toHaveText(
    OWNER_MORE.filter((label) => label !== "Messages"),
  );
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
  await expect(page.locator("main[data-route-id='/app/inbox'] [data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", /^(ready|empty)$/);
  await expectShellLandmarks(page);
  expect(errors).toEqual([]);
});

test("a Director's refused Settings page and a hidden project show no section title above the not-found", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await openAs(page, director, "/app/settings/members", DESKTOP);

  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText("This page is not available.");
  await expect(shellTitle(page)).toHaveCount(0);
  await expect(page.getByRole("banner")).not.toContainText("Settings");
  await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR);
  await expect(primaryNav(page).getByRole("link", { name: "Settings" })).toHaveAttribute(
    "href",
    "/app/settings/integrations",
  );

  await page.goto("/app/settings/teams");
  await expect(notFound).toBeVisible();
  await expect(shellTitle(page)).toHaveCount(0);

  // The title comes back with the next rendered page.
  await primaryNav(page).getByRole("link", { name: "Updates" }).click();
  await expect(page.locator("main[data-route-id='/app/updates']")).toBeVisible();
  await expect(shellTitle(page)).toHaveText("Updates");

  // An unknown project id under the Projects section: no "Projects" title either.
  await page.goto("/app/projects/synthetic-project-1/tasks");
  await expect(page.locator("main[data-project-state=not-found]")).toBeVisible();
  await expect(shellTitle(page)).toHaveCount(0);
  await page.setViewportSize(TABS);
  await expect(shellTitle(page)).toHaveCount(0);
  await expect(page.getByRole("banner")).not.toContainText("Projects");
  expect(errors).toEqual([]);
});

test("after Tab, the focused control and its 2 px offset ring sit below the sticky 64 px header", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  const owner = await openPersonaApi(OWNER_PERSONA);
  const projectId = await findProject(owner, SEEDED_PROJECT_NAME)
    .then((project) => project.id)
    .finally(() => owner.dispose());

  // The page is made taller than the viewport and scrolled so the Overview
  // tab sits where the header hides it: wholly under the header (top 16 px),
  // or just below it with its ring's top edge under it (top 66 px). Then Tab
  // moves focus into it from the control before.
  const placements = [
    { name: "under the header", tabTop: 16 },
    { name: "ring edge under the header", tabTop: HEADER_PX + 2 },
  ] as const;
  for (const viewport of [DESKTOP, TABS]) {
    for (const placement of placements) {
      const label = `${viewport.width} px, ${placement.name}`;
      await page.setViewportSize(viewport);
      await page.goto(`/app/projects/${encodeURIComponent(projectId)}`);
      await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
      await page.locator("main").evaluate((element) => {
        (element as HTMLElement).style.minHeight = "3000px";
      });
      const projectNav = page.getByRole("navigation", { name: "Project" });
      const overviewTab = projectNav.getByRole("link", { name: "Overview" });
      await projectNav.getByRole("link", { name: "Projects" }).focus();
      const tabDocumentTop = await overviewTab.evaluate(
        (element) => element.getBoundingClientRect().top + window.scrollY,
      );
      await page.evaluate((top) => window.scrollTo(0, top), tabDocumentTop - placement.tabTop);
      expect((await overviewTab.boundingBox())!.y, label).toBe(placement.tabTop);

      await page.keyboard.press("Tab");
      await expect(overviewTab, label).toBeFocused();
      const focus = await overviewTab.evaluate((element) => {
        const box = element.getBoundingClientRect();
        // What sits on the ring's top edge: the tab, not the header.
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top - 3);
        return {
          top: box.top,
          boxShadow: getComputedStyle(element).boxShadow,
          focusVisible: element.matches(":focus-visible"),
          headerOverRing: hit !== null && hit.closest("header") !== null,
        };
      });
      expect(focus.focusVisible, label).toBe(true);
      // Below 768 px the tab strip scrolls, so the ring is drawn inside the tab (TASK-077).
      expect(focus.boxShadow, label).toContain(viewport === TABS ? FOCUS_RING_INSET : FOCUS_RING);
      expect(focus.top - FOCUS_RING_EXTENT_PX, `${label}: ring top`).toBeGreaterThanOrEqual(HEADER_PX);
      expect(focus.headerOverRing, `${label}: header over the ring`).toBe(false);
    }
  }
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe(`${HEADER_PX}px`);
  expect(errors).toEqual([]);
});

test("UI gate: /app/updates and a project tab at 390, 1366 and 1536 px", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  const projectId = await findProject(owner, SEEDED_PROJECT_NAME)
    .then((project) => project.id)
    .finally(() => owner.dispose());

  await openAs(page, OWNER_PERSONA, "/app/updates", DESKTOP);
  await expect(page.locator("main[data-route-id='/app/updates']")).toHaveAttribute("data-rollup-state", /^(empty|ready)$/);
  await expectShellLandmarks(page);
  await expectNoDisabledModules(page);
  await snapshotShell(page, testInfo, "updates-owner", GATE_VIEWPORTS);

  await page.setViewportSize(DESKTOP);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}/tasks`);
  await expect(
    page.locator("main[data-route-id='/app/projects/$projectId/tasks'] [data-tasks-content]"),
  ).toHaveAttribute("data-tasks-state", /^(ready|empty)$/);
  const projectTabs = page.getByRole("navigation", { name: "Project" }).locator("[data-slot=project-tabs]");
  await expect(projectTabs.getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("main")).toHaveCount(1);
  await snapshotShell(page, testInfo, "project-tasks-tab-owner", GATE_VIEWPORTS);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${viewport.width}`).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("Batch 03 placeholder routes sit behind the session boundary; Calendar, Teams and Search are current on their pages; the header links to Search", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.setViewportSize(DESKTOP);
  for (const path of [
    ...BATCH_03_PLACEHOLDERS.map((placeholder) => placeholder.path),
    "/app/projects/synthetic-project-1/timeline",
    "/app/projects/synthetic-project-1/handovers",
  ]) {
    await page.goto(path);
    await page.waitForURL((url) => url.pathname === "/sign-in");
    expect(new URL(page.url()).searchParams.get("next"), path).toBe(path);
  }

  const staff = await createInvitedMember("staff");
  await openAs(page, staff, "/app/work", DESKTOP);
  await expect(primaryNav(page).getByRole("link")).toHaveText(MEMBER_SIDEBAR);
  for (const placeholder of BATCH_03_PLACEHOLDERS) {
    await page.goto(placeholder.path);
    const main = page.locator(`main[data-route-id='${placeholder.routeId}']`);
    await expectBatch03Route(main, placeholder.ready, placeholder.path);
    await expect(page.locator("main"), placeholder.path).toHaveCount(1);
    await expect(main.locator("header"), placeholder.path).toHaveCount(0);
    await expectBatch03Title(page, placeholder.title, placeholder.path);
    await expect(primaryNav(page).getByRole("link", { name: placeholder.nav, exact: true }), placeholder.path).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(primaryNav(page).locator("[aria-current]"), placeholder.path).toHaveCount(1);
    await expectNoDisabledModules(page);
  }

  // The header link: a 36 px target from 768 px, current on the Search page only.
  await page.goto("/app/work");
  const search = headerSearchLink(page);
  await expect(search).toHaveAttribute("href", "/app/search");
  await expect(search).not.toHaveAttribute("aria-current", "page");
  expect((await search.boundingBox())!.height).toBe(36);
  await search.click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/search`);
  await expect(search).toHaveAttribute("aria-current", "page");
  await expect(primaryNav(page).getByRole("link", { name: "Search", exact: true })).toHaveAttribute("aria-current", "page");
  await snapshotShell(page, testInfo, "search-staff", GATE_VIEWPORTS);

  // 390 px: still five tabs; the header link is a 44 px target beside the title.
  await page.setViewportSize(TABS);
  await expect(primaryNav(page).getByRole("link")).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
  await expect(search).toBeVisible();
  const box = (await search.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect(box.x + box.width).toBeLessThanOrEqual(TABS.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  expect(errors).toEqual([]);
});

test("six project tabs: Timeline and Handovers mount, the 390 px strip scrolls inside itself with 44 px tabs and an edge fade, a refetch 404 hides them", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  const projectId = await findProject(owner, SEEDED_PROJECT_NAME)
    .then((project) => project.id)
    .finally(() => owner.dispose());
  const projectPath = `/app/projects/${encodeURIComponent(projectId)}`;
  const projectTabs = page.getByRole("navigation", { name: "Project" }).locator("[data-slot=project-tabs]");
  const tabLinks = projectTabs.getByRole("link");

  await openAs(page, OWNER_PERSONA, projectPath, DESKTOP);
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
  await expect(tabLinks).toHaveText(PROJECT_TABS);
  for (const [index, suffix] of ["", "/tasks", "/updates", "/timeline", "/handovers", "/client"].entries()) {
    await expect(tabLinks.nth(index)).toHaveAttribute("href", `${projectPath}${suffix}`);
  }
  await expect(tabLinks.locator("svg")).toHaveCount(0);
  for (const [name, suffix] of [
    ["Timeline", "timeline"],
    ["Handovers", "handovers"],
  ] as const) {
    await projectTabs.getByRole("link", { name }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${projectPath}/${suffix}`);
    const main = page.locator(`main[data-route-id='/app/projects/$projectId/${suffix}']`);
    await expectBatch03Route(main, PROJECT_TAB_SCREENS[suffix]);
    await expect(projectTabs.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await expect(projectTabs.locator("[aria-current]")).toHaveCount(1);
    await expect(primaryNav(page).getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
    await expect(shellTitle(page)).toHaveText("Projects");
    // 2 px indigo underline on the current tab only.
    const underline = await projectTabs.getByRole("link", { name }).evaluate((element) => {
      const after = getComputedStyle(element, "::after");
      return { color: after.backgroundColor, height: after.height, opacity: after.opacity };
    });
    expect(underline).toEqual({ color: BRAND, height: "2px", opacity: "1" });
  }
  // One row at 1366 px: every tab on the same line, nothing scrolls.
  const strip = await projectTabs.evaluate((element) => ({
    overflow: element.scrollWidth - element.clientWidth,
    tops: [...element.querySelectorAll("a")].map((link) => link.getBoundingClientRect().top),
  }));
  expect(strip.overflow).toBe(0);
  expect(new Set(strip.tops).size).toBe(1);
  await snapshotShell(page, testInfo, "project-handovers-tab-owner", GATE_VIEWPORTS);

  // 390 px: the strip scrolls sideways on its own, the page does not; each
  // tab is a 44 px target; the current tab is scrolled into view, and the
  // strip fades on each side that hides more tabs.
  await page.setViewportSize(TABS);
  await page.goto(`${projectPath}/handovers`);
  await expect(projectTabs.getByRole("link", { name: "Handovers" })).toHaveAttribute("aria-current", "page");
  const narrow = await projectTabs.evaluate((element) => {
    const stripBox = element.getBoundingClientRect();
    const current = element.querySelector("[aria-current=page]")!.getBoundingClientRect();
    return {
      scrollable: element.scrollWidth > element.clientWidth,
      overflowX: getComputedStyle(element).overflowX,
      // Within a pixel: `scrollLeft` is whole, tab edges are not.
      currentInView: current.left >= stripBox.left - 1 && current.right <= stripBox.right + 1,
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      edgeFade: element.getAttribute("data-edge-fade"),
      mask: getComputedStyle(element).maskImage,
    };
  });
  // Handovers is not the last tab any more: Client still hides past the end.
  expect(narrow).toMatchObject({ scrollable: true, overflowX: "auto", currentInView: true, pageOverflow: 0, edgeFade: "both" });
  expect(narrow.mask).toContain("linear-gradient");
  for (const link of await tabLinks.all()) {
    const box = (await link.boundingBox())!;
    expect(box.height, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    expect(box.width, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  // Keyboard focus scrolls a hidden tab into the strip's view.
  await projectTabs.getByRole("link", { name: "Overview" }).focus();
  expect(
    await projectTabs.evaluate((element) => {
      const stripBox = element.getBoundingClientRect();
      const first = element.querySelector("a")!.getBoundingClientRect();
      return first.left >= stripBox.left - 1;
    }),
  ).toBe(true);

  // The project becomes hidden: a background refetch answering 404 over the
  // cached data replaces the tab page and every tab with the neutral not-found.
  await page.setViewportSize(DESKTOP);
  await page.goto(`${projectPath}/timeline`);
  await expect(tabLinks).toHaveText(PROJECT_TABS);
  const detailPath = `/api/v1/projects/${projectId}`;
  const toHidden = (url: URL) => url.pathname === detailPath;
  const answerHidden = (route: Route) =>
    route.continue({ url: new URL("/api/v1/projects/synthetic-hidden-project", route.request().url()).href });
  await page.route(toHidden, answerHidden);
  const hidden: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.endsWith("/synthetic-hidden-project")) hidden.push(response.status());
  });
  await expect
    .poll(
      async () => {
        if (hidden.length === 0) {
          await page.evaluate(() => {
            window.dispatchEvent(new Event("visibilitychange"));
            document.dispatchEvent(new Event("visibilitychange"));
          });
        }
        return hidden.length;
      },
      { intervals: [100, 250, 500], timeout: 10_000 },
    )
    .toBeGreaterThan(0);
  expect(hidden[0]).toBe(404);
  const notFound = page.locator("main[data-project-state=not-found]");
  await expect(notFound).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Project" })).toHaveCount(0);
  await expect(projectTabs).toHaveCount(0);
  await expect(shellTitle(page)).toHaveCount(0);
  expect(await page.locator("#app-content").evaluate((element) => element.outerHTML)).not.toContain(projectId);
  await page.unroute(toHidden, answerHidden);
  expect(errors).toEqual([]);
});

async function seededProjectId(): Promise<string> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    return (await findProject(owner, SEEDED_PROJECT_NAME)).id;
  } finally {
    await owner.dispose();
  }
}

function modulesAnswer(page: Page): Promise<unknown> {
  return shown(page, page.waitForResponse((response) => new URL(response.url()).pathname === MODULES_API));
}

const groupLabels = (page: Page) => primaryNav(page).locator("[data-slot=sidebar-group-label]");
const separators = (page: Page) => primaryNav(page).locator("[data-slot=sidebar-separator]");
const pendingNav = (page: Page) => page.locator("[data-slot=shell-nav-pending]");
const modulePage = (page: Page, state: "loading" | "failed" | "no-access") => page.locator(`main[data-module-state=${state}]`);

/** Gate snapshot, and on request an evidence PNG, at all four widths. */
async function snapshotModules(page: Page, name: string, viewports: readonly Viewport[] = [TABS, RAIL, DESKTOP, WIDE]): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} ${viewport.width}`).toBe(0);
    await saveUiGateSnapshot(page, SHELL_GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: false });
    }
  }
}

test("owner, Director and Staff see exactly their entries, in labelled groups, at all four widths (TASK-202)", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  for (const [persona, sidebar, more, operations] of [
    [OWNER_PERSONA, OWNER_SIDEBAR, OWNER_MORE, ["Workflows", "Requests", "Clients"]],
    [SEED_E2E_PERSONAS.directorDelivery, OWNER_SIDEBAR, OWNER_MORE, ["Workflows", "Requests", "Clients"]],
    [await createInvitedMember("staff"), MEMBER_SIDEBAR, MEMBER_MORE, ["Workflows", "Requests"]],
  ] as const) {
    await openAs(page, persona, "/app/workflows", WIDE);
    const nav = primaryNav(page);
    for (const viewport of [WIDE, DESKTOP, RAIL]) {
      await page.setViewportSize(viewport);
      const label = `${persona.role} ${viewport.width}`;
      await expect(nav.getByRole("link"), label).toHaveText([...sidebar]);
      // The groups keep their names on the rail, where the label is not shown.
      await expect(nav.getByRole("list", { name: "Operations" }).getByRole("link"), label).toHaveText([...operations]);
      await expect(nav.getByRole("list", { name: "Resources" }).getByRole("link"), label).toHaveText(["Knowledge"]);
      await expect(nav.getByRole("link", { name: "Workflows" }), label).toHaveAttribute("aria-current", "page");
      const rail = viewport === RAIL;
      await expectSidebarWidth(page, rail ? SIDEBAR_COLLAPSED_PX : SIDEBAR_EXPANDED_PX);
      await expect(groupLabels(page), label).toHaveText(["Operations", "Resources"]);
      for (const text of await groupLabels(page).all()) {
        if (rail) await expect(text, label).toBeHidden();
        else {
          await expect(text, label).toBeVisible();
          await expect(text, label).toHaveCSS("font-size", "12px");
        }
      }
      // The wide sidebar needs a line only before Search, which has no label of its own.
      const lines = separators(page).filter({ visible: true });
      await expect(lines, label).toHaveCount(rail ? 3 : 1);
      const lastLine = (await lines.last().boundingBox())!.y;
      expect(lastLine, label).toBeGreaterThan((await nav.getByRole("link", { name: "Knowledge" }).boundingBox())!.y);
      expect(lastLine, label).toBeLessThan((await nav.getByRole("link", { name: "Search" }).boundingBox())!.y);
      // Every entry fits without scrolling at the gate sizes.
      const hidden = await page.locator("[data-slot=sidebar-content]").evaluate((element) => element.scrollHeight - element.clientHeight);
      expect(hidden, label).toBe(0);
    }
    for (const name of [...operations, "Knowledge"]) {
      await nav.getByRole("link", { name }).hover();
      await expect(page.getByRole("tooltip")).toHaveText(name);
    }

    await page.setViewportSize(TABS);
    await page.goto("/app/more");
    await expect(nav.getByRole("link")).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
    const destinations = page.getByRole("navigation", { name: "More destinations" });
    await expect(destinations.getByRole("link"), persona.role).toHaveText([...more]);
    await expect(destinations.getByRole("heading", { level: 2 })).toHaveText(["Operations", "Resources"]);
    await expect(destinations.getByRole("list", { name: "Operations" }).getByRole("link")).toHaveText([...operations]);
    for (const link of await destinations.getByRole("link").all()) {
      expect((await link.boundingBox())!.height, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    }
    await snapshotModules(page, `modules-more-${persona.role}`, [TABS]);
    await page.setViewportSize(TABS);
    await destinations.getByRole("link", { name: "Knowledge" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/knowledge`);
    await expect(nav.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
    await expect(shellTitle(page)).toHaveText("Knowledge");
    if (persona !== SEED_E2E_PERSONAS.directorDelivery) await snapshotModules(page, `modules-knowledge-${persona.role}`);
  }
  expect(errors).toEqual([]);
});

test("the rail scrolls on a low screen, so its last destination stays in reach", async ({ page }) => {
  await openAs(page, OWNER_PERSONA, "/app/work", { width: 1000, height: 480 });
  await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR);
  await primaryNav(page).getByRole("link", { name: "Overview" }).hover();
  await page.mouse.wheel(0, 2000);
  await expect(primaryNav(page).getByRole("link", { name: "Settings" })).toBeInViewport({ ratio: 1 });
});

test("a module that is off has no entry, its pages are the neutral not-found and nothing asks for its records", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await seededProjectId();
  const calls = recordApi(page);
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  for (const off of MODULE_REGISTRY_IDS) {
    await withModules(ALL_MODULES.filter((id) => id !== off), async () => {
      for (const target of MODULE_PAGES) {
        await page.goto(target.path.replace("{projectId}", projectId));
        if (target.module === off) {
          await expect(page.locator("main[data-shell-state=not-found]"), target.path).toHaveText("This page is not available.");
          await expect(shellTitle(page), target.path).toHaveCount(0);
        } else {
          await expect(page.locator(`main[data-route-id='${target.routeId}']`), target.path).toHaveText("Not available yet");
          await expect(shellTitle(page), target.path).toHaveText(target.title);
        }
        await expect(page.locator("main"), target.path).toHaveCount(1);
      }
      await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR.filter((label) => label !== MODULE_LABELS[off]));
      // Resources holds Knowledge alone, so it goes with it.
      await expect(groupLabels(page)).toHaveText(off === "knowledge" ? ["Operations"] : ["Operations", "Resources"]);
    });
  }

  await withModules([], async () => {
    const plain = [...DAILY, "Search", "Settings"];
    await page.goto("/app/work");
    await modulesSettled(page);
    await expect(primaryNav(page).getByRole("link")).toHaveText(plain);
    for (const viewport of [RAIL, DESKTOP]) {
      await page.setViewportSize(viewport);
      await expectSidebarWidth(page, viewport === RAIL ? SIDEBAR_COLLAPSED_PX : SIDEBAR_EXPANDED_PX);
      await expect(groupLabels(page), `${viewport.width}`).toHaveCount(0);
      await expect(separators(page), `${viewport.width}`).toHaveCount(0);
      await snapshotModules(page, "modules-all-off-owner", [viewport]);
    }
    await page.setViewportSize(TABS);
    await page.goto("/app/more");
    await modulesSettled(page);
    const destinations = page.getByRole("navigation", { name: "More destinations" });
    await expect(destinations.getByRole("link")).toHaveText(["Messages", "Updates", "Calendar", "Teams", "Search", "Settings"]);
    await expect(destinations.getByRole("heading")).toHaveCount(0);
    await expect(destinations.getByRole("list")).toHaveCount(2);
  });
  expect(calls.filter((call) => MODULE_RECORDS.test(call))).toEqual([]);
  expect(errors).toEqual([]);
});

/** Any request for records of a module. */
const MODULE_RECORDS = /\/(clients|client-record|documents|workflows|workflow-runs|requests|scope-changes)(\/|$)/;

/** The page knows which modules are on: no place is held any more. */
async function modulesSettled(page: Page): Promise<void> {
  await expect(primaryNav(page)).toBeVisible();
  await expect(pendingNav(page)).toHaveCount(0);
}

test("Staff read that they have no access to clients, and the neutral not-found once Clients is off", async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectUnexpectedPageErrors(page);
  const staff = await createInvitedMember("staff");
  const calls = recordApi(page);
  await openAs(page, staff, "/app/work", DESKTOP);
  for (const path of ["/app/clients/c-1", "/app/clients"]) {
    await page.goto(path);
    await expect(modulePage(page, "no-access"), path).toContainText("You do not have access to clients.");
    await expect(page.locator("main"), path).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 }), path).toHaveText("Clients");
  }
  await snapshotModules(page, "modules-clients-staff");
  await withModules(ALL_MODULES.filter((id) => id !== "clients"), async () => {
    for (const path of ["/app/clients/c-1", "/app/clients"]) {
      await page.goto(path);
      await expect(page.locator("main"), path).toHaveAttribute("data-shell-state", "not-found");
      await expect(page.locator("main"), path).toHaveText("This page is not available.");
    }
  });

  // Before the modules are known the role decides nothing: first the skeleton, then the error.
  let answer = () => {};
  let answered = Promise.resolve();
  await page.route(`**${MODULES_API}`, async (route) => {
    await answered;
    await route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  });
  for (const path of ["/app/clients/c-1", "/app/clients"]) {
    answered = new Promise<void>((resolve) => (answer = resolve));
    await page.goto(path);
    await expect(modulePage(page, "loading"), path).toContainText("Loading Clients…");
    await expect(page.locator("main"), path).toHaveCount(1);
    answer();
    await expect(modulePage(page, "failed"), path).toContainText("Clients could not be loaded.", { timeout: 20_000 });
    await expect(modulePage(page, "failed").getByRole("button", { name: "Retry" }), path).toBeEnabled();
    await expect(page.locator("main"), path).toHaveCount(1);
  }
  expect(calls.filter((call) => MODULE_RECORDS.test(call))).toEqual([]);
  expect(errors).toEqual([]);
});

test("while the modules load their places are held, so nothing moves when they arrive", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  let release = () => {};
  let released = Promise.resolve();
  const hold = () => (released = new Promise<void>((resolve) => (release = resolve)));
  await page.route(`**${MODULES_API}`, async (route) => {
    await released;
    await route.continue();
  });
  const topOf = async (link: Locator) => (await link.boundingBox())!.y;
  await openAs(page, OWNER_PERSONA, "/app/work", DESKTOP);
  for (const viewport of [DESKTOP, RAIL, TABS]) {
    await page.setViewportSize(viewport);
    hold();
    await page.goto(viewport === TABS ? "/app/more" : "/app/clients");
    const nav = viewport === TABS ? page.getByRole("navigation", { name: "More destinations" }) : primaryNav(page);
    // Messages has its own flag and takes its place first.
    await expect(nav.getByRole("link", { name: "Messages" })).toBeVisible();
    await expect(pendingNav(page)).toHaveCount(2);
    await expect(nav.getByRole("link", { name: /^(Workflows|Requests|Clients|Knowledge)$/ })).toHaveCount(0);
    const settings = nav.getByRole("link", { name: "Settings" });
    const before = await topOf(settings);
    if (viewport !== TABS) {
      await expect(modulePage(page, "loading")).toContainText("Loading Clients…");
      if (viewport === DESKTOP) {
        await snapshotModules(page, "modules-loading-owner");
        await page.setViewportSize(viewport);
      }
    }
    const answer = modulesAnswer(page);
    release();
    await answer;
    await expect(nav.getByRole("link", { name: "Knowledge" })).toBeVisible();
    await expect(pendingNav(page)).toHaveCount(0);
    expect(await topOf(settings), `${viewport.width}`).toBe(before);
    if (viewport !== TABS) await expect(page.locator("main[data-route-id='/app/clients/']")).toHaveText("Not available yet");
  }
  expect(errors).toEqual([]);
});

test("a failed read of the modules leaves every older page working, and a module page offers Retry", async ({ page }) => {
  test.setTimeout(90_000);
  let failing = true;
  let held = Promise.resolve();
  let failures = 0;
  await page.route(`**${MODULES_API}`, async (route) => {
    await held;
    if (!failing) return route.continue();
    failures += 1;
    return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  });
  await openAs(page, OWNER_PERSONA, "/app/clients", DESKTOP);
  // Not before the last of the three retries.
  const failed = modulePage(page, "failed");
  await expect(failed).toContainText("Clients could not be loaded.", { timeout: 20_000 });
  expect(failures).toBe(4);
  await expect(page.locator("main[data-shell-state=not-found]")).toHaveCount(0);
  const plain = [...DAILY, "Search", "Settings"];
  await expect(primaryNav(page).getByRole("link")).toHaveText(plain);
  await expect(pendingNav(page)).toHaveCount(0);
  const retry = failed.getByRole("button", { name: "Retry" });
  for (const viewport of [WIDE, DESKTOP, RAIL, TABS]) {
    await page.setViewportSize(viewport);
    if (viewport !== TABS) {
      await expectSidebarWidth(page, viewport === RAIL ? SIDEBAR_COLLAPSED_PX : SIDEBAR_EXPANDED_PX);
      await expect(groupLabels(page), `${viewport.width}`).toHaveCount(0);
      await expect(separators(page), `${viewport.width}`).toHaveCount(0);
    }
    // At rest: the button says Retry, not Retrying….
    await expect(retry, `${viewport.width}`).toBeEnabled({ timeout: 20_000 });
    await snapshotModules(page, "modules-failed-owner", [viewport]);
  }

  // More draws no empty group either.
  await page.goto("/app/more");
  const destinations = page.getByRole("navigation", { name: "More destinations" });
  await expect(destinations).toBeVisible();
  await expect(pendingNav(page)).toHaveCount(0, { timeout: 20_000 });
  await expect(destinations.getByRole("heading")).toHaveCount(0);
  await expect(destinations.getByRole("link")).toHaveText(["Messages", "Updates", "Calendar", "Teams", "Search", "Settings"]);
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/clients");
  await expect(retry).toBeEnabled({ timeout: 20_000 });

  // Older pages work, and going there and back does not reset what is known.
  await primaryNav(page).getByRole("link", { name: "Projects" }).click();
  await expect(page.locator("main[data-route-id='/app/projects/'] [data-directory-state]")).toHaveAttribute("data-directory-state", "list");
  await expect(primaryNav(page).getByRole("link")).toHaveText(plain);
  await page.goBack();
  await expect(retry).toBeEnabled({ timeout: 20_000 });

  // A retry that fails too: the page stays, no place is held again, and focus is back on Retry.
  let release = () => {};
  held = new Promise<void>((resolve) => (release = resolve));
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(failed.getByRole("button", { name: "Retrying…" })).toBeDisabled();
  await expect(pendingNav(page)).toHaveCount(0);
  release();
  await expect(retry).toBeEnabled({ timeout: 20_000 });
  await expect(retry).toBeFocused();

  failing = false;
  await page.keyboard.press("Enter");
  await expect(page.locator("main[data-route-id='/app/clients/']")).toHaveText("Not available yet");
  await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR);
  await expect(page.locator("#app-content")).toBeFocused();

  // A later refresh that fails keeps the open page and the entries.
  failing = true;
  const later = failures;
  await page.clock.install();
  await page.clock.fastForward(120_000);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(async () => (await page.clock.fastForward(10_000), failures - later)).toBeGreaterThanOrEqual(4);
  await expect(page.locator("main[data-route-id='/app/clients/']")).toHaveText("Not available yet");
  await expect(primaryNav(page).getByRole("link")).toHaveText(OWNER_SIDEBAR);
});
