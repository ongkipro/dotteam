import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { ALL_MODULES, setModules, withModules } from "./helpers/modules";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { errorEnvelope } from "./messages-fixture";
import {
  addTeamMember,
  createProject,
  createTeam,
  DESKTOP,
  directoryRow,
  settle,
  shortId,
  signIn,
  TABS,
  WIDE,
  type Viewport,
} from "./member-admin-fixture";

// TASK-099 (`ui.project-tabs`, `ui.client-layout`, B04-L2-12): the leaders'
// sixth project tab `Client` and its layout. `owner` and a Director see the
// tab exactly when their own project detail says
// `allowedActions.clientJourney.view`; Staff never do, and a Staff direct
// URL under `/client` is the shell's neutral not-found. The layout's
// sub-navigation links Publication (`…/client`) and Sharing
// (`…/client/sharing`), both placeholders until TASK-103/TASK-104; `Client`
// stays the current tab on both and stays in the strip's view at 390 px.
// No `<header>` in content. The fixture team, members and project are
// created through the API by `owner` for this file only; nothing seeded is
// changed. TASK-202: the last item, More, a menu with Workflow, Requests and
// Documents of the modules that are on. `gate:client-layout` gates the snapshots in
// `design/compare/ui-gate/client-layout`; with `CLIENT_LAYOUT_EVIDENCE_DIR`
// set, each is also written as a PNG there.

const GATE_GROUP = "client-layout";
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const EVIDENCE_DIR = process.env.CLIENT_LAYOUT_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;
const BRAND = "rgb(79, 70, 229)";
const LEADER_TABS = ["Overview", "Tasks", "Updates", "Timeline", "Handovers", "Client"];
const STAFF_TABS = ["Overview", "Tasks", "Updates", "Timeline", "Handovers"];
const NOT_AVAILABLE = "This page is not available.";

interface ClientLayoutFixture {
  projectId: string;
  director: Persona;
  staff: Persona;
}

let fixture: ClientLayoutFixture;
let modulesBefore: ModuleRegistryId[];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  modulesBefore = await setModules(ALL_MODULES);
  const director = await createInvitedMember("director");
  const staff = await createInvitedMember("staff");
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    let team = await createTeam(owner, `Client Layout ${shortId()}`);
    const directorId = (await directoryRow(owner, director.email)).id;
    team = await addTeamMember(owner, team, directorId);
    team = await addTeamMember(owner, team, (await directoryRow(owner, staff.email)).id);
    const project = await createProject(owner, {
      name: `Client Layout Project ${shortId()}`,
      teamIds: [team.id],
      ownerUserId: directorId,
    });
    fixture = { projectId: project.id, director, staff };
  } finally {
    await owner.dispose();
  }
});

test.afterAll(async () => {
  await setModules(modulesBefore);
});

function projectPath(suffix = ""): string {
  return `/app/projects/${encodeURIComponent(fixture.projectId)}${suffix}`;
}

function projectTabs(page: Page): Locator {
  return page.getByRole("navigation", { name: "Project" }).locator("[data-slot=project-tabs]");
}

/** The trigger of the More menu, whatever name it shows. */
function moreTab(page: Page): Locator {
  return projectTabs(page).locator("button[data-project-tab=more]");
}

/** The strip at 390 px: how far the current tab is in view, its edge fade, and the page's own sideways scroll. */
async function stripState(page: Page) {
  return projectTabs(page).evaluate((element) => {
    const strip = element.getBoundingClientRect();
    const current = element.querySelector("[aria-current=page]")?.getBoundingClientRect();
    return {
      currentInView: current !== undefined && current.left >= strip.left - 1 && current.right <= strip.right + 1,
      edgeFade: element.getAttribute("data-edge-fade"),
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

function clientNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Client" });
}

function shellTitle(page: Page): Locator {
  return page.getByRole("banner").locator("[data-slot=shell-title]");
}

/** The reader's own `allowedActions.clientJourney.view` on the fixture project. */
async function clientJourneyView(persona: Persona): Promise<boolean> {
  const api: APIRequestContext = await openPersonaApi(persona);
  try {
    const response = await api.get(`/api/v1/projects/${encodeURIComponent(fixture.projectId)}`);
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { project: { allowedActions: { clientJourney: { view: boolean } } } };
    return body.project.allowedActions.clientJourney.view;
  } finally {
    await api.dispose();
  }
}

async function openAs(page: Page, persona: Persona, appPath: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** Gate snapshot and optional evidence PNG of the settled page at each gate width. */
async function snapshot(page: Page, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await mkdir(EVIDENCE_DIR, { recursive: true });
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `client-layout-${name}-${viewport.width}.png`), {
        fullPage: true,
      });
    }
  }
}

/** Zero `<header>` in content: the only one on the page is the shell's 64 px app header. */
async function expectNoContentHeader(page: Page): Promise<void> {
  await expect(page.locator("header")).toHaveCount(1);
  await expect(page.locator("main header, nav[aria-label=Project] header, nav[aria-label=Client] header")).toHaveCount(0);
}

/** Every tab on one line, none clipped, nothing scrolling (768 px and up). */
async function expectTabsOnOneRow(page: Page, label: string): Promise<void> {
  const strip = await projectTabs(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const links = [...element.querySelectorAll("a")].map((link) => link.getBoundingClientRect());
    return {
      overflow: element.scrollWidth - element.clientWidth,
      tops: new Set(links.map((link) => link.top)).size,
      clipped: links.filter((link) => link.left < box.left - 1 || link.right > box.right + 1).length,
    };
  });
  expect(strip, label).toEqual({ overflow: 0, tops: 1, clipped: 0 });
}

for (const reader of ["owner", "director"] as const) {
  test(`${reader}: the Client tab follows clientJourney.view and opens Publication and Sharing under it`, async ({ page }) => {
    const errors = collectUnexpectedPageErrors(page);
    const persona = reader === "owner" ? OWNER_PERSONA : fixture.director;
    // The reader's own API answer decides the tab.
    expect(await clientJourneyView(persona)).toBe(true);
    await openAs(page, persona, projectPath());
    await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
    const tabs = projectTabs(page).getByRole("link");
    await expect(tabs).toHaveText(LEADER_TABS);
    const client = projectTabs(page).getByRole("link", { name: "Client" });
    await expect(client).toHaveAttribute("href", projectPath("/client"));
    await expect(client.locator("svg")).toHaveCount(0);
    for (const viewport of [DESKTOP, WIDE]) {
      await page.setViewportSize(viewport);
      await expectTabsOnOneRow(page, `${reader} ${viewport.width}`);
    }
    await page.setViewportSize(DESKTOP);

    await client.click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${projectPath("/client")}`);
    const publication = page.locator("main[data-route-id='/app/projects/$projectId/client/']");
    await expect(publication).toHaveAttribute("data-client-page", "publication");
    await expect(publication.getByRole("heading", { level: 1 })).toHaveText("Publication");
    await expect(client).toHaveAttribute("aria-current", "page");
    await expect(projectTabs(page).locator("[aria-current]")).toHaveCount(1);
    const underline = await client.evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
    expect(underline).toBe(BRAND);
    await expect(shellTitle(page)).toHaveText("Projects");
    // The sub-navigation: two route links, the current one marked.
    const sections = clientNav(page).getByRole("link");
    await expect(sections).toHaveText(["Publication", "Sharing"]);
    await expect(sections.nth(0)).toHaveAttribute("href", projectPath("/client"));
    await expect(sections.nth(1)).toHaveAttribute("href", projectPath("/client/sharing"));
    await expect(sections.nth(0)).toHaveAttribute("aria-current", "page");
    await expect(clientNav(page).locator("[aria-current]")).toHaveCount(1);
    await expect(page.locator("main")).toHaveCount(1);
    await expectNoContentHeader(page);
    if (reader === "owner") await snapshot(page, "publication-owner");

    // Keyboard: Client, More, then Publication and Sharing in reading order; Enter follows the link.
    await page.setViewportSize(DESKTOP);
    await client.focus();
    await page.keyboard.press("Tab");
    await expect(moreTab(page)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(sections.nth(0)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(sections.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${projectPath("/client/sharing")}`);
    const sharing = page.locator("main[data-route-id='/app/projects/$projectId/client/sharing']");
    await expect(sharing).toHaveAttribute("data-client-page", "sharing");
    await expect(sharing.getByRole("heading", { level: 1 })).toHaveText("Sharing");
    await expect(client).toHaveAttribute("aria-current", "page");
    await expect(sections.nth(1)).toHaveAttribute("aria-current", "page");
    await expect(clientNav(page).locator("[aria-current]")).toHaveCount(1);
    await expectNoContentHeader(page);
    if (reader === "director") await snapshot(page, "sharing-director");

    // Browser Back returns to Publication; another tab drops the sub-navigation.
    await page.setViewportSize(DESKTOP);
    await page.goBack();
    await expect(publication).toBeVisible();
    await expect(sections.nth(0)).toHaveAttribute("aria-current", "page");
    await projectTabs(page).getByRole("link", { name: "Handovers" }).click();
    await expect(page.locator("main[data-route-id='/app/projects/$projectId/handovers']")).toBeVisible();
    await expect(clientNav(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("390 px: on /client/sharing the Client tab is scrolled into the strip's view, every tab and section link a 44 px target", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, projectPath("/client/sharing"), TABS);
  await expect(page.locator("main[data-client-page=sharing]")).toBeVisible();
  const client = projectTabs(page).getByRole("link", { name: "Client" });
  await expect(client).toHaveAttribute("aria-current", "page");
  await expect(moreTab(page)).toBeVisible();
  const narrow = await projectTabs(page).evaluate((element) => {
    const strip = element.getBoundingClientRect();
    const current = element.querySelector("[aria-current=page]")!.getBoundingClientRect();
    return {
      scrollable: element.scrollWidth > element.clientWidth,
      // Within a pixel: `scrollLeft` is whole, tab edges are not.
      currentInView: current.left >= strip.left - 1 && current.right <= strip.right + 1,
      // More follows the current tab, so the strip hides tabs on both sides.
      edgeFade: element.getAttribute("data-edge-fade"),
      pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(narrow).toEqual({ scrollable: true, currentInView: true, edgeFade: "both", pageOverflow: 0 });
  for (const link of [...(await projectTabs(page).getByRole("link").all()), ...(await clientNav(page).getByRole("link").all())]) {
    const box = (await link.boundingBox())!;
    expect(box.height, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    expect(box.width, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  // A tab never wraps inside itself.
  for (const link of await projectTabs(page).getByRole("link").all()) {
    await expect(link).toHaveCSS("white-space", "nowrap");
  }
  expect(errors).toEqual([]);
});

test("narrowing the window to 390 px scrolls the current Client tab back into the strip's view", async ({ page }) => {
  await openAs(page, OWNER_PERSONA, projectPath("/client"), DESKTOP);
  await expect(page.locator("main[data-client-page=publication]")).toBeVisible();
  const strip = projectTabs(page);
  await expect(moreTab(page)).toBeVisible();
  await expect(strip.getByRole("link", { name: "Client" })).toHaveAttribute("aria-current", "page");
  await expect(strip).toHaveAttribute("data-edge-fade", "none");
  await page.setViewportSize(TABS);
  // More still hides past the end.
  await expect(strip).toHaveAttribute("data-edge-fade", "both");
  const currentInView = await strip.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const current = element.querySelector("[aria-current=page]")!.getBoundingClientRect();
    return current.left >= box.left - 1 && current.right <= box.right + 1;
  });
  expect(currentInView).toBe(true);
});

test("Staff: no Client tab, and a direct /client or /client/sharing URL is the neutral not-found", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  expect(await clientJourneyView(fixture.staff)).toBe(false);
  await openAs(page, fixture.staff, projectPath());
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
  await expect(projectTabs(page).getByRole("link")).toHaveText(STAFF_TABS);
  await expect(projectTabs(page).getByRole("link", { name: "Client" })).toHaveCount(0);

  for (const suffix of ["/client", "/client/sharing"]) {
    const clientRequests: string[] = [];
    const onRequest = (request: { url: () => string }) => {
      if (new URL(request.url()).pathname.includes("/client")) clientRequests.push(request.url());
    };
    page.on("request", onRequest);
    await page.goto(projectPath(suffix));
    const main = page.locator("main");
    await expect(main).toHaveCount(1);
    await expect(main).toHaveAttribute("data-shell-state", "not-found");
    await expect(main).toHaveText(NOT_AVAILABLE);
    await expect(clientNav(page)).toHaveCount(0);
    await expect(projectTabs(page).getByRole("link")).toHaveText(STAFF_TABS);
    await expect(projectTabs(page).locator("[aria-current]")).toHaveCount(0);
    // Like an unknown page: no section title in the header.
    await expect(shellTitle(page)).toHaveCount(0);
    await expectNoContentHeader(page);
    // The Client page never mounts, so it asks the API for nothing.
    expect(clientRequests.filter((url) => new URL(url).pathname.startsWith("/api/")), suffix).toEqual([]);
    page.off("request", onRequest);
  }
  await snapshot(page, "not-found-staff");
  expect(errors).toEqual([]);
});

test("More opens Workflow, Requests and Documents by keyboard, returns focus and shows the open page's name", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, projectPath());
  const more = moreTab(page);
  await expect(more).toHaveText("More");
  await expect(more).not.toHaveAttribute("aria-current");
  expect(await more.evaluate((element) => element.closest("li")!.nextElementSibling)).toBeNull();
  const items = page.getByRole("menu").getByRole("menuitem");

  await more.focus();
  await page.keyboard.press("Enter");
  await expect(items).toHaveText(["Workflow", "Requests", "Documents"]);
  await expect(items.nth(0)).toHaveAttribute("href", projectPath("/workflow"));
  await expect(items.nth(1)).toHaveAttribute("href", projectPath("/requests"));
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(items).toHaveCount(0);
  await expect(more).toBeFocused();

  // Requests, then Workflow: the trigger takes the page's name and is the one current tab.
  for (const [steps, name, suffix] of [
    [1, "Requests", "requests"],
    [0, "Workflow", "workflow"],
  ] as const) {
    await page.keyboard.press("Enter");
    await expect(items.nth(0)).toBeFocused();
    for (let step = 0; step < steps; step += 1) await page.keyboard.press("ArrowDown");
    await expect(items.nth(steps)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${E2E_ORIGIN}${projectPath(`/${suffix}`)}`);
    await expect(page.locator(`main[data-route-id='/app/projects/$projectId/${suffix}']`)).toHaveText("Not available yet");
    await expect(more).toHaveText(name);
    await expect(more).toHaveAttribute("aria-current", "page");
    await expect(projectTabs(page).locator("[aria-current]")).toHaveCount(1);
    expect(
      await more.evaluate((element) => {
        const after = getComputedStyle(element, "::after");
        return { color: after.backgroundColor, opacity: after.opacity };
      }),
    ).toEqual({ color: BRAND, opacity: "1" });
    await expect(more).toBeFocused();
  }
  await snapshot(page, "more-workflow-owner");

  // 390 px: the trigger is a 44 px target in view; so is each item, and opening the menu moves no strip.
  // More comes last here, after Start discussion took its place, and still ends up in view.
  await page.setViewportSize(TABS);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/modules", async (route) => {
    await released;
    await route.continue();
  });
  await page.reload();
  await expect(projectTabs(page).getByRole("button", { name: "Start discussion" })).toBeVisible();
  await expect(page.locator("main[data-module-state=loading]")).toContainText("Loading Workflows…");
  await expect(more).toHaveCount(0);
  release();
  await expect(more).toHaveText("Workflow");
  expect(await stripState(page)).toEqual({ currentInView: true, edgeFade: "start", pageOverflow: 0 });
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  // By selector: an open menu hides the rest of the page from the roles.
  const strip = page.locator("[data-slot=project-tabs]");
  const scrolled = await strip.evaluate((element) => element.scrollLeft);
  await more.click();
  // The open page keeps its mark while another item has the focus highlight.
  await expect(items.nth(0)).toHaveAttribute("aria-current", "page");
  await expect(items.nth(0).locator("svg")).toBeVisible();
  await expect(items.nth(0)).toHaveCSS("font-weight", "500");
  await expect(page.getByRole("menu").locator("[aria-current]")).toHaveCount(1);
  await expect(page.getByRole("menu").locator("svg")).toHaveCount(1);
  for (const item of await items.all()) expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  expect(await strip.evaluate((element) => element.scrollLeft)).toBe(scrolled);
  await saveUiGateSnapshot(page, GATE_GROUP, "more-menu-owner");
  if (EVIDENCE_DIR) {
    await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, "client-layout-more-menu-owner-390.png"), { fullPage: false });
  }
  await page.keyboard.press("Escape");

  // Documents leaves the project for Knowledge with this project chosen.
  await page.setViewportSize(DESKTOP);
  await more.click();
  await items.filter({ hasText: "Documents" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/knowledge?scopeType=project&projectId=${encodeURIComponent(fixture.projectId)}`);
  await expect(page.locator("main[data-route-id='/app/knowledge/']")).toHaveText("Not available yet");
  expect(errors).toEqual([]);
});

test("More holds only the modules that are on and is not drawn without any", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const items = page.getByRole("menu").getByRole("menuitem");
  await signIn(page.context(), fixture.staff);
  for (const [enabled, names] of [
    [["requests", "clients"], ["Requests"]],
    [["knowledge", "workflows"], ["Workflow", "Documents"]],
  ] as const) {
    await withModules(enabled, async () => {
      await page.goto(projectPath());
      await moreTab(page).click();
      await expect(items).toHaveText([...names]);
      await page.keyboard.press("Escape");
    });
  }

  // Clients has no item of its own, so it alone draws no menu either.
  for (const enabled of [["clients"], []] as const) {
    await withModules(enabled, async () => {
      const answer = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/modules");
      await page.goto(projectPath("/workflow"));
      expect(await (await answer).json()).toEqual({ ok: true, enabled });
      await expect(page.locator("main")).toHaveAttribute("data-shell-state", "not-found");
      await expect(projectTabs(page).getByRole("link")).toHaveText(STAFF_TABS);
      await expect(moreTab(page)).toHaveCount(0);
      await expect(projectTabs(page).locator("li")).toHaveCount(STAFF_TABS.length);
    });
  }
  expect(errors).toEqual([]);
});

test("a failed read of the modules leaves the project without More, and its Workflow page offers Retry", async ({ page }) => {
  test.setTimeout(60_000);
  const errors = collectUnexpectedPageErrors(page);
  await page.route("**/api/v1/modules", (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await openAs(page, OWNER_PERSONA, projectPath("/workflow"));
  const failed = page.locator("main[data-module-state=failed]");
  await expect(failed).toContainText("Workflows could not be loaded.", { timeout: 20_000 });
  await expect(failed).toHaveAttribute("data-route-id", "/app/projects/$projectId/workflow");
  await expect(failed.getByRole("button", { name: "Retry" })).toBeEnabled();
  await expect(page.locator("main")).toHaveCount(1);
  await expect(projectTabs(page).getByRole("link")).toHaveText(LEADER_TABS);
  await expect(moreTab(page)).toHaveCount(0);

  await projectTabs(page).getByRole("link", { name: "Overview" }).click();
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
  await expect(moreTab(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
