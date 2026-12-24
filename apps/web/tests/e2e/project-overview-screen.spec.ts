import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { SEED_LONG_PROJECT_NAME } from "../../src/lib/dev-seed/seed-dataset";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  userIdOf,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  changeLifecycle,
  createFixtureProject,
  createNeedsOwnerFixture,
  findProject,
  overrideHealth,
  changeTeams,
  reassignProjectOwner,
  suspendMember,
  teamIdsByName,
  type FixtureProject,
} from "./project-overview-fixture";

// TASK-046: UI-03 Project Overview (Batch 01 slice) with the seeded personas
// (TASK-041) and a needs-owner fixture of its own; TASK-055: the overview as
// the index tab of the project layout (Overview, Tasks, Updates) and its
// refetch-404. `gate:project-overview` gates the snapshots this suite writes
// to `design/compare/ui-gate/project-overview`.

const GATE_GROUP = "project-overview";
/** With `PROJECT_OVERVIEW_EVIDENCE_DIR` set (e.g. `docs/evidence/task-092`), TASK-092 states also write narrow and wide PNGs there. */
const EVIDENCE_DIR = process.env.PROJECT_OVERVIEW_EVIDENCE_DIR;
const TABS = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const MIN_TOUCH_PX = 44;
const TEXT_COLOR = "rgb(23, 32, 51)";
const TEXT_SECONDARY_COLOR = "rgb(71, 85, 105)";
const BRAND_COLOR = "rgb(79, 70, 229)";

const SEEDED = {
  twoTeam: "Shared Delivery Platform",
  ownerApproval: "Core Platform Rewrite",
  retainer: "Monthly Content Retainer",
  emptyBrief: "Untitled Discovery Sprint",
  longName: SEED_LONG_PROJECT_NAME,
  needsOwner: "Warehouse Safety Review",
} as const;

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

const projectIds = new Map<keyof typeof SEEDED, string>();

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    for (const [key, name] of Object.entries(SEEDED) as [keyof typeof SEEDED, string][]) {
      projectIds.set(key, (await findProject(owner, name)).id);
    }
  } finally {
    await owner.dispose();
  }
});

function seededId(key: keyof typeof SEEDED): string {
  const id = projectIds.get(key);
  if (!id) throw new Error(`seeded project ${key} was not found`);
  return id;
}

function overviewMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId']");
}

function property(page: Page, name: string): Locator {
  return overviewMain(page).locator(`[data-property="${name}"] dd`);
}

/** The project layout's navigation: the way back to Projects and the Overview, Tasks and Updates tabs. */
function projectNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Project" });
}

function shellTitle(page: Page): Locator {
  return page.getByRole("banner").locator("[data-slot=shell-title]");
}

function notice(page: Page): Locator {
  return overviewMain(page).locator("[data-slot=needs-owner-notice]");
}

function assignDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "Assign accountable owner" });
}

async function signedInPage(browser: Browser, persona: Persona): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await useSyntheticClientIp(context);
  await signInPersona(context, persona);
  return { context, page: await context.newPage() };
}

async function openOverview(page: Page, projectId: string, viewport: Viewport, state = "ready"): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(`/app/projects/${encodeURIComponent(projectId)}`);
  await expect(overviewMain(page)).toHaveAttribute("data-project-state", state);
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    // The loading skeleton pulses forever; only finite animations can settle.
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/**
 * Saves `<name>-<width>.html` gate snapshots and screenshots of the current
 * page at each viewport; `evidence` states also write their narrow and wide
 * PNGs to `PROJECT_OVERVIEW_EVIDENCE_DIR` when it is set.
 */
async function snapshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  viewports: readonly Viewport[],
  evidence = false,
): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
    if (evidence && EVIDENCE_DIR && viewport.width !== DESKTOP.width) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-overview-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
}

/** No sideways page scroll and one `<main>`. */
async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
}

interface DetailView {
  version: number;
  lifecycle: string;
  reportingMode: string;
  health: { label: string | null; computed: { label: string; reason: string } | null; override: unknown };
  progress: { reportingMode: string; progress?: { kind: string; reason?: string } };
  nextMilestone: { name: string; targetDate: string } | null;
  allowedActions: { lifecycle: string[]; editTeams: boolean; overrideHealth: boolean };
}

/** The project detail as `persona` reads it now (the screen must agree with it). */
async function detailAs(persona: Persona, projectId: string): Promise<DetailView> {
  const api = await openPersonaApi(persona);
  try {
    const response = await api.get(`/api/v1/projects/${encodeURIComponent(projectId)}`);
    expect(response.status(), "project detail").toBe(200);
    return ((await response.json()) as { project: DetailView }).project;
  } finally {
    await api.dispose();
  }
}

function healthBlock(page: Page): Locator {
  return overviewMain(page).locator("[data-property=health] [data-slot=project-health]");
}

/**
 * The live health block shows the API's computed health and reason (no
 * override here), and an `Unknown` finite progress has its reason and no
 * bar, meter or percentage.
 */
async function expectHealthAndUnknownProgress(page: Page, detail: DetailView, progressReason: string): Promise<void> {
  expect(detail.health.override).toBeNull();
  await expect(healthBlock(page).locator("span").first()).toHaveText(detail.health.computed!.label);
  await expect(healthBlock(page).locator("[data-slot=health-reason]")).toHaveText(detail.health.computed!.reason);
  await expect(overviewMain(page).locator("[data-slot=health-computed-at]")).toHaveText(
    /^Computed [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/,
  );
  const progress = overviewMain(page).locator("[data-property=progress] [data-slot=project-progress]");
  await expect(progress.locator("[data-slot=progress-value]")).toHaveText("Unknown");
  await expect(progress.locator("[data-slot=progress-unknown-reason]")).toHaveText(progressReason);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.getByRole("meter")).toHaveCount(0);
  expect(await overviewMain(page).innerText()).not.toMatch(/\d\s?%/);
}

/** Names of the buttons in `<main>`, in order. */
async function mainButtons(page: Page): Promise<string[]> {
  return (await overviewMain(page).getByRole("button").allInnerTexts()).map((text) => text.trim());
}

test("owner: header values are separate labels, live health and Unknown progress (finite), brief, details, leader actions from allowedActions", async ({
  browser,
}, testInfo) => {
  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  await openOverview(page, seededId("twoTeam"), DESKTOP);

  const main = overviewMain(page);
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(SEEDED.twoTeam);
  await expect(property(page, "lifecycle")).toHaveText("Draft");
  await expect(property(page, "owner")).toHaveText(SEED_E2E_PERSONAS.directorDelivery.name);
  await expect(property(page, "teams")).toHaveText("Delivery, Engineering");
  await expect(main.locator("[data-property=teams] dt")).toHaveText("Teams");
  await expect(property(page, "reporting-mode")).toHaveText("Finite");
  await expect(property(page, "start-date")).toHaveText("Jan 11, 2027");
  await expect(property(page, "target-date")).toHaveText("Apr 30, 2027");
  await expect(main.locator("[data-slot=owner-approval-label]")).toHaveCount(0);
  const detail = await detailAs(OWNER_PERSONA, seededId("twoTeam"));
  await expectHealthAndUnknownProgress(page, detail, "No baseline yet.");
  await expect(main.locator("[data-property=next-milestone]")).toContainText("None");
  await expect(main.getByRole("region", { name: "Brief" })).toContainText(
    `Synthetic brief for ${SEEDED.twoTeam}.`,
  );
  await expect(property(page, "update-cadence")).toHaveText("Every 7 days");
  await expect(property(page, "created")).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/);
  await expect(property(page, "updated")).toHaveText(/ WIB$/);
  // Not one combined badge: each value sits in its own labelled cell.
  await expect(main.locator("dl [data-property]")).toHaveCount(9);
  // No needs-owner notice; the leader actions are exactly what the server allows (TASK-092).
  await expect(notice(page)).toHaveCount(0);
  expect(detail.allowedActions.lifecycle).toEqual(["start", "cancel"]);
  expect(await mainButtons(page)).toEqual(["Start", "Cancel project", "Manage teams", "Override health"]);
  await expect(main.getByRole("group", { name: "Project actions" })).toBeVisible();
  await expect(main.getByRole("link")).toHaveCount(0);
  // A leader also gets the Client tab (TASK-099, B04-L2-12: `allowedActions.clientJourney.view`).
  await expect(projectNav(page).getByRole("link")).toHaveText([
    "Projects",
    "Overview",
    "Tasks",
    "Updates",
    "Timeline",
    "Handovers",
    "Client",
  ]);
  await expect(projectNav(page).getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/app/projects");
  await expect(projectNav(page).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await expect(shellTitle(page)).toHaveText("Projects");
  await expectPageFits(page);
  await snapshot(page, testInfo, "finite-owner", GATE_VIEWPORTS);

  // 390 px: header and details stack into one column, the back link is a 44 px target.
  await page.setViewportSize(TABS);
  const columns = await main
    .locator("dl [data-property]")
    .evaluateAll((cells) => new Set(cells.map((cell) => Math.round(cell.getBoundingClientRect().left))).size);
  expect(columns).toBe(1);
  for (const link of await projectNav(page).getByRole("link").all()) {
    const box = (await link.boundingBox())!;
    expect(box.height, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    expect(box.width, await link.innerText()).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  await expectPageFits(page);

  // The "Requires owner approval" label is its own label, apart from lifecycle.
  await openOverview(page, seededId("ownerApproval"), DESKTOP);
  await expect(main.locator("[data-slot=owner-approval-label]")).toHaveText("Requires owner approval");
  await expect(property(page, "lifecycle")).toHaveText("Draft");
  await expect(property(page, "teams")).toHaveText("Engineering");
  await expect(main.locator("[data-property=teams] dt")).toHaveText("Team");
  await expect(property(page, "start-date")).toHaveText("Not set");
  await expect(property(page, "target-date")).toHaveText("Sep 30, 2027");
  expect(await mainButtons(page)).toEqual(["Start", "Cancel project", "Manage teams", "Override health"]);
  await snapshot(page, testInfo, "owner-approval-owner", [TABS, DESKTOP]);
  expect(errors).toEqual([]);
  await context.close();
});

test("Delivery Staff member: retainer KPIs without a percentage, no leader control, empty brief state, a 120-character name wraps at 390 px", async ({
  browser,
}, testInfo) => {
  const { context, page } = await signedInPage(browser, SEED_E2E_PERSONAS.staffDelivery);
  const errors = collectUnexpectedPageErrors(page);

  await openOverview(page, seededId("retainer"), DESKTOP);
  await expect(property(page, "reporting-mode")).toHaveText("Retainer");
  const retainer = overviewMain(page).locator("[data-property=progress] [data-slot=project-progress]");
  await expect(retainer).toHaveAttribute("data-reporting-mode", "retainer");
  await expect(retainer).toContainText("Period KPIs");
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect(await overviewMain(page).innerText()).not.toMatch(/\d\s?%/);
  await expect(overviewMain(page).locator("[data-property=next-milestone]")).toContainText(
    "A retainer reports period KPIs instead of milestones.",
  );
  // Staff: no leader control at all (allowedActions are empty for Staff).
  await expect(overviewMain(page).getByRole("button")).toHaveCount(0);
  await expect(overviewMain(page).getByRole("group", { name: "Project actions" })).toHaveCount(0);
  await snapshot(page, testInfo, "retainer-staff", [TABS, DESKTOP]);

  await openOverview(page, seededId("emptyBrief"), DESKTOP);
  const brief = overviewMain(page).getByRole("region", { name: "Brief" });
  await expect(brief.locator("[data-slot=data-state]")).toHaveAttribute("data-status", "empty");
  await expect(brief).toHaveText("BriefNo brief yetNo brief has been written for this project.");
  await expect(overviewMain(page).getByRole("button")).toHaveCount(0);
  await snapshot(page, testInfo, "empty-brief-staff", [TABS, WIDE]);

  await openOverview(page, seededId("longName"), TABS);
  const title = overviewMain(page).getByRole("heading", { level: 1 });
  await expect(title).toHaveText(SEED_LONG_PROJECT_NAME);
  const lines = await title.evaluate((element) => {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().height / parseFloat(style.lineHeight);
  });
  expect(lines).toBeGreaterThanOrEqual(3);
  const titleBox = (await title.boundingBox())!;
  expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(TABS.width - 16);
  await expectPageFits(page);
  await snapshot(page, testInfo, "long-name-staff", [TABS]);
  expect(errors).toEqual([]);
  await context.close();
});

test("an unrelated member and an unknown id get the same neutral not-found state, without the id or the name", async ({
  browser,
}, testInfo) => {
  const { context, page } = await signedInPage(browser, SEED_E2E_PERSONAS.staffOps);
  const errors = collectUnexpectedPageErrors(page);
  const hiddenId = seededId("twoTeam");

  const detail = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/projects/${hiddenId}`);
  await openOverview(page, hiddenId, DESKTOP, "not-found");
  expect((await detail).status()).toBe(404);
  const main = overviewMain(page);
  await expect(main).toHaveText("ProjectsProjectThis project is not available.It may not exist, or you may not have access to it.");
  const html = await main.evaluate((element) => element.outerHTML);
  expect(html).not.toContain(hiddenId);
  expect(html).not.toContain(SEEDED.twoTeam);
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Project");
  await expect(main.getByRole("link", { name: "Projects" })).toHaveAttribute("href", "/app/projects");
  await expect(main.getByRole("button")).toHaveCount(0);
  // No tabs and no section title above a project the member cannot see (TASK-055).
  await expect(projectNav(page)).toHaveCount(0);
  await expect(shellTitle(page)).toHaveCount(0);
  await expectPageFits(page);
  await snapshot(page, testInfo, "not-found-staff", GATE_VIEWPORTS);

  // Every tab path of the hidden project gets the same not-found, without tabs.
  for (const tab of ["tasks", "updates"]) {
    await page.goto(`/app/projects/${encodeURIComponent(hiddenId)}/${tab}`);
    await expect(main, tab).toHaveAttribute("data-project-state", "not-found");
    await expect(projectNav(page), tab).toHaveCount(0);
    await expect(shellTitle(page), tab).toHaveCount(0);
    expect(await main.evaluate((element) => element.outerHTML), tab).not.toContain(hiddenId);
  }

  await openOverview(page, "synthetic-project-1", DESKTOP, "not-found");
  await expect(main).toHaveText("ProjectsProjectThis project is not available.It may not exist, or you may not have access to it.");
  expect(await main.evaluate((element) => element.outerHTML)).not.toContain("synthetic-project-1");
  expect(errors).toEqual([]);
  await context.close();
});

test("loading shows a value-free skeleton; a failed load shows an error with a retry that recovers", async ({
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  const projectId = seededId("twoTeam");
  const detailPath = `/api/v1/projects/${projectId}`;

  await page.setViewportSize(DESKTOP);
  const held = await holdNextRequest(page, detailPath);
  await page.goto(`/app/projects/${projectId}`);
  await held.arrived;
  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-project-state", "loading");
  await expect(main.getByRole("status")).toHaveText("Loading project…");
  await expect(main).not.toContainText(SEEDED.twoTeam);
  await expect(main).not.toContainText("Unknown");
  // A still skeleton: no endless pulse without a pause control (WCAG 2.2.2).
  expect(await main.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  await snapshot(page, testInfo, "loading-owner", [TABS, DESKTOP]);
  await held.release();
  await expect(main).toHaveAttribute("data-project-state", "ready");

  // Every attempt fails (the client retries a 5xx three times, then shows the error).
  const failingDetail = (url: URL) => url.pathname === detailPath;
  await page.route(failingDetail, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto(`/app/projects/${projectId}`);
  await expect(main).toHaveAttribute("data-project-state", "error", { timeout: 30_000 });
  const alert = main.getByRole("alert");
  await expect(alert).toContainText("This project could not be loaded.");
  await expect(main).not.toContainText(SEEDED.twoTeam);
  // Retry is a 44 x 44 px touch target at 390 px and the 36 px contract button
  // on desktop (polled: the button transitions its size across the breakpoint).
  const retryBox = async () => (await alert.getByRole("button", { name: "Retry" }).boundingBox())!;
  await page.setViewportSize(TABS);
  await expect.poll(async () => (await retryBox()).height).toBe(MIN_TOUCH_PX);
  expect((await retryBox()).width).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await page.setViewportSize(DESKTOP);
  await expect.poll(async () => (await retryBox()).height).toBe(36);
  await snapshot(page, testInfo, "error-owner", [TABS, DESKTOP]);
  await page.unroute(failingDetail);
  await page.setViewportSize(DESKTOP);
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(main).toHaveAttribute("data-project-state", "ready");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(SEEDED.twoTeam);
  expect(errors).toEqual([]);
  await context.close();
});

test("project tabs: text tabs with an indigo underline, aria-current, browser Back between tabs, every deep link kept", async ({
  browser,
}, testInfo) => {
  const { context, page } = await signedInPage(browser, SEED_E2E_PERSONAS.staffDelivery);
  const errors = collectUnexpectedPageErrors(page);
  const projectId = seededId("retainer");
  const overviewPath = `/app/projects/${encodeURIComponent(projectId)}`;
  await openOverview(page, projectId, DESKTOP);

  const tabs = projectNav(page).locator("[data-slot=project-tabs]").getByRole("link");
  // Five text tabs since Batch 03 (TASK-077, B03-L2-14); Staff never get the
  // leaders' sixth tab, Client (TASK-099, B04-L2-12).
  await expect(tabs).toHaveText(["Overview", "Tasks", "Updates", "Timeline", "Handovers"]);
  await expect(tabs.nth(0)).toHaveAttribute("href", overviewPath);
  await expect(tabs.nth(1)).toHaveAttribute("href", `${overviewPath}/tasks`);
  await expect(tabs.nth(2)).toHaveAttribute("href", `${overviewPath}/updates`);
  await expect(tabs.nth(3)).toHaveAttribute("href", `${overviewPath}/timeline`);
  await expect(tabs.nth(4)).toHaveAttribute("href", `${overviewPath}/handovers`);
  await expect(projectNav(page).locator("[aria-current]")).toHaveCount(1);
  // Text tabs: no icon, no pill fill; the current one has a 2 px indigo underline.
  await expect(tabs.locator("svg")).toHaveCount(0);
  const tabStyle = (index: number) =>
    tabs.nth(index).evaluate((element) => {
      const underline = getComputedStyle(element, "::after");
      return {
        background: getComputedStyle(element).backgroundColor,
        color: getComputedStyle(element).color,
        underlineColor: underline.backgroundColor,
        underlineHeight: underline.height,
        underlineOpacity: underline.opacity,
      };
    });
  expect(await tabStyle(0)).toEqual({
    background: "rgba(0, 0, 0, 0)",
    color: TEXT_COLOR,
    underlineColor: BRAND_COLOR,
    underlineHeight: "2px",
    underlineOpacity: "1",
  });
  expect(await tabStyle(1)).toMatchObject({
    background: "rgba(0, 0, 0, 0)",
    color: TEXT_SECONDARY_COLOR,
    underlineOpacity: "0",
  });

  // Tasks: the project tasks screen (TASK-072); Updates: the UI-04 screen (TASK-069).
  await tabs.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`${overviewPath}/tasks$`));
  const tasksMain = page.locator("main[data-route-id='/app/projects/$projectId/tasks']");
  await expect(tasksMain.locator("[data-tasks-content]")).toHaveAttribute("data-tasks-state", /^(ready|empty)$/);
  await expect(tabs.nth(1)).toHaveAttribute("aria-current", "page");
  await expect(projectNav(page).locator("[aria-current]")).toHaveCount(1);
  await expect(shellTitle(page)).toHaveText("Projects");
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Projects" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await snapshot(page, testInfo, "tasks-tab-staff", [TABS, DESKTOP]);

  await page.setViewportSize(DESKTOP);
  await tabs.nth(2).click();
  await expect(page).toHaveURL(new RegExp(`${overviewPath}/updates$`));
  await expect(page.locator("main[data-route-id='/app/projects/$projectId/updates']")).toHaveAttribute("data-updates-state", /^(empty|ready)$/);
  await expect(tabs.nth(2)).toHaveAttribute("aria-current", "page");

  // Browser Back walks the tab history: Updates → Tasks → Overview.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${overviewPath}/tasks$`));
  await expect(tabs.nth(1)).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${overviewPath}$`));
  await expect(overviewMain(page)).toHaveAttribute("data-project-state", "ready");
  await expect(tabs.nth(0)).toHaveAttribute("aria-current", "page");

  // Keyboard: the tabs are links in reading order after the way back.
  await projectNav(page).getByRole("link", { name: "Projects" }).focus();
  await page.keyboard.press("Tab");
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(tabs.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${overviewPath}/tasks$`));

  // Deep links: each tab URL (and the overview with a trailing slash) loads directly.
  for (const [path, current] of [
    [`${overviewPath}/updates`, 2],
    [`${overviewPath}/tasks`, 1],
    [`${overviewPath}/`, 0],
  ] as const) {
    await page.goto(path);
    await expect(tabs.nth(current), path).toHaveAttribute("aria-current", "page");
    await expect(projectNav(page).locator("[aria-current]"), path).toHaveCount(1);
  }
  await expect(overviewMain(page)).toHaveAttribute("data-project-state", "ready");
  await expectPageFits(page);
  expect(errors).toEqual([]);
  await context.close();
});

test("a background refetch answering 404 over the cached project shows the neutral not-found without tabs, title or id", async ({
  browser,
}) => {
  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  const projectId = seededId("twoTeam");
  const detailPath = `/api/v1/projects/${projectId}`;
  await openOverview(page, projectId, DESKTOP);
  await expect(overviewMain(page).getByRole("heading", { level: 1 })).toHaveText(SEEDED.twoTeam);
  await projectNav(page).getByRole("link", { name: "Tasks" }).click();
  await expect(page.locator("main[data-route-id='/app/projects/$projectId/tasks']")).toBeVisible();
  await projectNav(page).getByRole("link", { name: "Overview" }).click();
  await expect(overviewMain(page)).toHaveAttribute("data-project-state", "ready");

  // The project becomes hidden: from now on its detail answers the neutral 404.
  await page.route(
    (url) => url.pathname === detailPath,
    (route) => route.continue({ url: new URL("/api/v1/projects/synthetic-hidden-project", route.request().url()).href }),
  );
  const hidden: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.endsWith("/synthetic-hidden-project")) hidden.push(response.status());
  });
  // Returning to the tab refetches the stale project in the background, over
  // the cached data. A focus refetch joins a fetch already in flight (the
  // Overview remount refetch, sent before the route above), so the event is
  // repeated until a refetch goes through the route.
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

  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-project-state", "not-found");
  await expect(main).toHaveText("ProjectsProjectThis project is not available.It may not exist, or you may not have access to it.");
  const html = await page.locator("#app-content").evaluate((element) => element.outerHTML);
  expect(html).not.toContain(projectId);
  expect(html).not.toContain(SEEDED.twoTeam);
  await expect(projectNav(page)).toHaveCount(0);
  await expect(shellTitle(page)).toHaveCount(0);
  await expect(page.locator("main")).toHaveCount(1);
  expect(errors).toEqual([]);
  await context.close();
});

/** Accessible name of an owner choice: the member's name, then role and shared teams. */
function choiceName(name: string, detail: string): RegExp {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escape(name)}\\s?${escape(detail)}$`);
}

interface CspViolation {
  directive: string;
  blockedURI: string;
  sample: string;
}

/** Collects `securitypolicyviolation` events of every page of `context`. */
async function recordCspViolations(context: BrowserContext): Promise<{ violations: CspViolation[]; console: string[] }> {
  const record = { violations: [] as CspViolation[], console: [] as string[] };
  await context.exposeBinding("__reportProjectOverviewCsp", (_source, violation: CspViolation) => {
    record.violations.push(violation);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __reportProjectOverviewCsp: (value: unknown) => void }).__reportProjectOverviewCsp({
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

test("seeded needs-owner project: Ops Staff sees the notice without an action; owner's Assign dialog is full screen below 768 px and adds no CSP violation", async ({
  browser,
}, testInfo) => {
  const projectId = seededId("needsOwner");
  const formerOwner = SEED_E2E_PERSONAS.directorOps.name;

  const staff = await signedInPage(browser, SEED_E2E_PERSONAS.staffOps);
  const staffErrors = collectUnexpectedPageErrors(staff.page);
  await openOverview(staff.page, projectId, DESKTOP);
  await expect(notice(staff.page)).toHaveText(
    `Needs an accountable owner${formerOwner} can no longer act as accountable owner. Only the workspace owner can assign a new accountable owner.`,
  );
  await expect(property(staff.page, "owner")).toHaveText(`${formerOwner}Needs a new owner`);
  await expect(overviewMain(staff.page).getByRole("button")).toHaveCount(0);
  await snapshot(staff.page, testInfo, "needs-owner-staff", GATE_VIEWPORTS);
  expect(staffErrors).toEqual([]);
  await staff.context.close();

  const context = await browser.newContext();
  const csp = await recordCspViolations(context);
  await useSyntheticClientIp(context);
  await signInPersona(context, OWNER_PERSONA);
  const page = await context.newPage();
  const errors = collectUnexpectedPageErrors(page);
  const documentResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/app/projects/${projectId}`,
  );
  await openOverview(page, projectId, TABS);
  expect((await documentResponse).headers()["content-security-policy"]).toContain("style-src");

  const assign = notice(page).getByRole("button", { name: "Assign owner" });
  await expect(notice(page)).toContainText("Assign an eligible leader to clear this notice.");
  await expect(assign).toHaveAttribute("aria-haspopup", "dialog");
  const assignBox = (await assign.boundingBox())!;
  expect(assignBox.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  // The notice sits under the name, so its action is above the 390 px fold and the tab bar.
  const tabBarTop = (await page.getByRole("navigation", { name: "Primary" }).boundingBox())!.y;
  expect(assignBox.y + assignBox.height).toBeLessThanOrEqual(tabBarTop);
  await assign.click();
  const dialog = assignDialog(page);
  await expect(dialog).toBeVisible();
  // The modal hides the page from assistive technology, so look the trigger up by markup.
  await expect(notice(page).locator("button[aria-haspopup=dialog]")).toHaveAttribute("aria-expanded", "true");
  const options = dialog.getByRole("radio");
  await expect(options.first()).toBeVisible();
  await expect(dialog.getByRole("radio", { name: new RegExp(`^${OWNER_PERSONA.name}`) })).toHaveCount(1);
  await expect(dialog.getByRole("radio", { name: new RegExp(formerOwner) })).toHaveCount(0);
  await expect(dialog.getByRole("group", { name: "New accountable owner" })).toBeVisible();

  // Full screen below 768 px.
  await expect
    .poll(async () => {
      const box = (await dialog.boundingBox())!;
      return [box.x, box.y, box.width, box.height];
    })
    .toEqual([0, 0, TABS.width, TABS.height]);
  for (const name of ["Cancel", "Assign owner"]) {
    expect((await dialog.getByRole("button", { name }).boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }

  // Submitting without a choice names the missing field inline.
  await dialog.getByRole("button", { name: "Assign owner" }).click();
  await expect(dialog.getByRole("group", { name: "New accountable owner" })).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("Choose a new accountable owner.");
  // Lets a style element the open overlay might inject report its violation.
  await page.waitForTimeout(500);
  await snapshot(page, testInfo, "assign-dialog-owner", GATE_VIEWPORTS);

  await page.setViewportSize(DESKTOP);
  const desktopBox = (await dialog.boundingBox())!;
  expect(desktopBox.width).toBe(512);
  expect(Math.abs(desktopBox.x + desktopBox.width / 2 - DESKTOP.width / 2)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(assign).toBeFocused();
  await expect(notice(page)).toBeVisible();

  expect(csp.violations).toEqual([]);
  expect(csp.console).toEqual([]);
  expect(errors).toEqual([]);
  await context.close();
});

test("the assignment toast survives the project refetch closing the dialog before the member directory refetch", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const fixture = await createNeedsOwnerFixture();
  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  await openOverview(page, fixture.assignProject.id, DESKTOP);
  await notice(page).getByRole("button", { name: "Assign owner" }).click();
  const dialog = assignDialog(page);
  const ctoChoice = dialog.getByRole("radio", { name: choiceName(fixture.cto.name, `CTO · ${fixture.teamName}`) });
  await ctoChoice.check();
  // The command's invalidation refetches the project and the member directory;
  // the directory refetch is held, so the project (with its new owner) lands
  // first and closes the dialog, unmounting the form while the command still
  // waits for its invalidations.
  const directory = await holdNextRequest(page, "/api/v1/members");
  const assigned = page.waitForResponse((response) => response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Assign owner" }).click();
  expect((await assigned).status()).toBe(200);
  await directory.arrived;
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "owner")).toHaveText(fixture.cto.name);
  await directory.release();
  await expect(page.locator("[data-sonner-toast]")).toContainText("Accountable owner assigned.");
  expect(errors).toEqual([]);
  await context.close();
});

test("fixture: a Director sees the notice without Assign; the owner's assignment survives a 422, clears the notice, and a 409 offers a reload", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await createNeedsOwnerFixture();
  const formerOwner = fixture.formerOwner.name;

  // A Director in a participating team: notice, no Assign action.
  const director = await signedInPage(browser, fixture.director);
  const directorErrors = collectUnexpectedPageErrors(director.page);
  await openOverview(director.page, fixture.assignProject.id, DESKTOP);
  await expect(notice(director.page)).toContainText(`${formerOwner} can no longer act as accountable owner.`);
  await expect(notice(director.page)).toContainText("Only the workspace owner can assign a new accountable owner.");
  await expect(director.page.getByRole("button", { name: "Assign owner" })).toHaveCount(0);
  // A Director in a participating team is a leader: lifecycle, teams and override, never Assign owner.
  expect(await mainButtons(director.page)).toEqual(["Start", "Cancel project", "Manage teams", "Override health"]);
  await snapshot(director.page, testInfo, "needs-owner-director", [DESKTOP]);
  expect(directorErrors).toEqual([]);
  await director.context.close();

  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  const idempotencyKeys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname.endsWith("/owner")) {
      idempotencyKeys.push(request.headers()["idempotency-key"] ?? "");
    }
  });

  await openOverview(page, fixture.assignProject.id, DESKTOP);
  await notice(page).getByRole("button", { name: "Assign owner" }).click();
  const dialog = assignDialog(page);
  const options = dialog.getByRole("radio");
  await expect(options).toHaveCount(3);
  await expect(dialog.getByRole("radio", { name: choiceName(OWNER_PERSONA.name, "owner") })).toHaveCount(1);
  const directorChoice = dialog.getByRole("radio", {
    name: choiceName(fixture.director.name, `Director · ${fixture.teamName}`),
  });
  const ctoChoice = dialog.getByRole("radio", { name: choiceName(fixture.cto.name, `CTO · ${fixture.teamName}`) });
  await expect(directorChoice).toHaveCount(1);
  await expect(ctoChoice).toHaveCount(1);
  await expect(dialog.getByRole("radio", { name: new RegExp(formerOwner) })).toHaveCount(0);

  // The chosen Director is suspended before the submit: 422 inline, choice list refreshed.
  await directorChoice.check();
  const ownerApi = await openPersonaApi(OWNER_PERSONA);
  try {
    await suspendMember(ownerApi, fixture.director);
    const refused = page.waitForResponse((response) => response.request().method() === "PUT");
    await dialog.getByRole("button", { name: "Assign owner" }).click();
    expect((await refused).status()).toBe(422);
    const group = dialog.getByRole("group", { name: "New accountable owner" });
    await expect(group).toHaveAttribute("aria-invalid", "true");
    // The TASK-050 rule explains the refusal in its own words, under the choices.
    await expect(group).toContainText("The accountable owner must be an active member.");
    await expect(directorChoice).toHaveCount(0);
    await expect(options).toHaveCount(2);
    await expect(notice(page)).toBeVisible();
    await snapshot(page, testInfo, "assign-error-owner", [TABS, DESKTOP]);

    // Retry in the same dialog with the CTO: same idempotency key, notice cleared.
    await page.setViewportSize(DESKTOP);
    await ctoChoice.check();
    await expect(group).not.toHaveAttribute("aria-invalid", "true");
    const assigned = page.waitForResponse((response) => response.request().method() === "PUT");
    await dialog.getByRole("button", { name: "Assign owner" }).click();
    expect((await assigned).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(property(page, "owner")).toHaveText(fixture.cto.name);
    await expect(property(page, "owner")).toBeFocused();
    await expect(page.locator("[data-sonner-toast]")).toContainText("Accountable owner assigned.");
    expect(idempotencyKeys).toHaveLength(2);
    expect(new Set(idempotencyKeys).size).toBe(1);
    await page.reload();
    await expect(overviewMain(page)).toHaveAttribute("data-project-state", "ready");
    await expect(property(page, "owner")).toHaveText(fixture.cto.name);
    await expect(notice(page)).toHaveCount(0);
    await expect(overviewMain(page).getByRole("button", { name: "Assign owner" })).toHaveCount(0);

    // A second project is reassigned behind the open dialog: 409 inline, Reload shows the new owner.
    await openOverview(page, fixture.conflictProject.id, DESKTOP);
    await notice(page).getByRole("button", { name: "Assign owner" }).click();
    await ctoChoice.check();
    await reassignProjectOwner(ownerApi, fixture.conflictProject.id, fixture.workspaceOwnerId);
    const conflicted = page.waitForResponse((response) => response.request().method() === "PUT");
    await dialog.getByRole("button", { name: "Assign owner" }).click();
    expect((await conflicted).status()).toBe(409);
    const conflict = dialog.getByRole("alert");
    await expect(conflict).toContainText("This project changed after you opened this dialog.");
    await expect(dialog.getByRole("button", { name: "Assign owner" })).toBeDisabled();
    await snapshot(page, testInfo, "assign-conflict-owner", [DESKTOP]);
    await page.setViewportSize(DESKTOP);
    await conflict.getByRole("button", { name: "Reload project" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(property(page, "owner")).toHaveText(OWNER_PERSONA.name);
    await expect(property(page, "owner")).toBeFocused();
  } finally {
    await ownerApi.dispose();
  }
  expect(errors).toEqual([]);
  await context.close();
});

// ---------------------------------------------------------------------------
// TASK-092: live health with the leader 7-day override, progress, lifecycle
// and participating-teams dialogs. Every write runs on a project this suite
// creates through the owner's API (test data isolation); seeded projects are
// only read and compared with the reader's own API answer.

const CTO_DESIGN = SEED_E2E_PERSONAS.ctoDesign;
const STAFF_DESIGN = SEED_E2E_PERSONAS.staffDesign;
const DIRECTOR_DELIVERY = SEED_E2E_PERSONAS.directorDelivery;
const STAFF_DELIVERY = SEED_E2E_PERSONAS.staffDelivery;
const CTO_ENGINEERING = SEED_E2E_PERSONAS.ctoEngineering;
const OVERRIDE_REASON = "Synthetic TASK-092: the vendor confirmed the late delivery date.";

/** `YYYY-MM-DD` in Asia/Jakarta, `offsetDays` from now. */
function wibDate(offsetDays = 0): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

/** The `formatCalendarDate` text of a `YYYY-MM-DD` day, computed independently of the app. */
function calendarDateText(date: string): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

const userIds = new Map<string, string>();

async function userIdFor(persona: Persona): Promise<string> {
  const known = userIds.get(persona.email);
  if (known) return known;
  const api = await openPersonaApi(persona);
  try {
    const id = await userIdOf(api);
    userIds.set(persona.email, id);
    return id;
  } finally {
    await api.dispose();
  }
}

/** A fresh project in seeded teams, owned by a seeded leader, optionally started. */
async function newProject(input: {
  label: string;
  teams: string[];
  owner: Persona;
  brief?: string;
  reportingMode?: "finite" | "retainer";
  start?: boolean;
}): Promise<FixtureProject> {
  const ownerUserId = await userIdFor(input.owner);
  const api = await openPersonaApi(OWNER_PERSONA);
  try {
    const teamIds = await teamIdsByName(api);
    const project = await createFixtureProject(api, {
      name: `${input.label} ${randomUUID().slice(0, 8)}`,
      teamIds: input.teams.map((name) => teamIds.get(name)!),
      ownerUserId,
      brief: input.brief,
      reportingMode: input.reportingMode,
    });
    if (input.start) expect(await changeLifecycle(api, project.id, { action: "start" }), "start").toBe(200);
    return project;
  } finally {
    await api.dispose();
  }
}

function dialogNamed(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name });
}

/** Synthetic non-participating teams the teams-dialog test appends to the owner's team list (never saved). */
const EXTRA_TEAM_COUNT = 14;

/** Appends `EXTRA_TEAM_COUNT` synthetic teams to the last page of `GET /api/v1/teams`, so the dialog always holds a long list. */
async function appendSyntheticTeams(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/teams",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const body = (await response.json()) as { items: Record<string, unknown>[]; nextCursor: string | null };
      if (body.nextCursor === null) {
        for (let index = 1; index <= EXTRA_TEAM_COUNT; index += 1) {
          const number = String(index).padStart(2, "0");
          body.items.push({ id: `synthetic-scroll-team-${number}`, name: `Scroll Fixture ${number}`, memberCount: 0, isMember: false, version: 1 });
        }
      }
      await route.fulfill({ response, json: body });
    },
  );
}

/**
 * The teams dialog scrolls its long team list inside a bounded body, while
 * `Cancel`, `Save teams` and any field error stay inside the dialog and the
 * viewport (REPAIR-B03-VISUAL).
 */
async function expectTeamsFooterPinned(page: Page, dialog: Locator, viewports: readonly Viewport[]): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    const body = dialog.locator("[data-slot=project-teams-body]");
    const scroll = await body.evaluate((node) => ({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }));
    expect(scroll.scrollHeight, `${viewport.width}: the team list scrolls in its body`).toBeGreaterThan(scroll.clientHeight);
    const dialogBox = (await dialog.boundingBox())!;
    const pinned = [dialog.getByRole("button", { name: "Cancel" }), dialog.getByRole("button", { name: "Save teams" })];
    const fieldError = dialog.locator("[data-slot=field-error]");
    if ((await fieldError.count()) > 0) pinned.push(fieldError);
    for (const element of pinned) {
      const box = (await element.boundingBox())!;
      expect(box.y, `${viewport.width}: top inside the dialog`).toBeGreaterThanOrEqual(dialogBox.y);
      expect(box.y + box.height, `${viewport.width}: bottom inside the dialog`).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 0.5);
      expect(box.y + box.height, `${viewport.width}: bottom inside the viewport`).toBeLessThanOrEqual(viewport.height + 0.5);
    }
  }
}

/** Records the Idempotency-Key of every request to a path ending in `suffix`. */
function recordKeys(page: Page, method: string, suffix: string): string[] {
  const keys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === method && new URL(request.url()).pathname.endsWith(suffix)) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  return keys;
}

const LIFECYCLE_LABELS: Readonly<Record<string, string>> = {
  start: "Start",
  pause: "Put on hold",
  resume: "Resume",
  complete: "Complete",
  cancel: "Cancel project",
};

/** The buttons UI-03 must render for a leader: lifecycle actions, Manage teams and Override health, as the API allows. */
function leaderButtons(detail: DetailView): string[] {
  return [
    ...detail.allowedActions.lifecycle.map((action) => LIFECYCLE_LABELS[action]!),
    ...(detail.allowedActions.editTeams ? ["Manage teams"] : []),
    ...(detail.allowedActions.overrideHealth ? ["Override health"] : []),
  ];
}

test("seeded override and retainer KPIs: Staff read the base health beside the attribution and the period KPIs with Unknown actuals, without a bar or percentage", async ({
  browser,
}, testInfo) => {
  const owner = await openPersonaApi(OWNER_PERSONA);
  const overrideId = (await findProject(owner, "Design Token Migration")).id;
  const retainerId = (await findProject(owner, "Design Support Retainer")).id;
  await owner.dispose();
  const { context, page } = await signedInPage(browser, STAFF_DESIGN);
  const errors = collectUnexpectedPageErrors(page);

  await openOverview(page, overrideId, DESKTOP);
  const api = await openPersonaApi(STAFF_DESIGN);
  const health = (await (await api.get(`/api/v1/projects/${overrideId}/health`)).json()) as {
    health: {
      computed: { label: string; reason: string };
      override: { reason: string; actorRole: string; health: string } | null;
    };
    allowedActions: { override: boolean };
  };
  expect(health.health.override).not.toBeNull();
  expect(health.allowedActions.override).toBe(false);
  const badge = healthBlock(page);
  await expect(badge).toHaveAttribute("data-override", "");
  await expect(badge.locator("[data-slot=health-override]")).toHaveText(
    `Manual override by ${health.health.override!.actorRole === "cto" ? "CTO" : health.health.override!.actorRole} (computed: ${health.health.computed.label})`,
  );
  await expect(badge.locator("[data-slot=health-override-reason]")).toHaveText(`Override reason: ${health.health.override!.reason}`);
  await expect(badge.locator("[data-slot=health-reason]")).toHaveText(`Computed reason: ${health.health.computed.reason}`);
  await expect(badge.locator("[data-slot=health-override-expiry]")).toHaveText(/^Override expires [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/);
  // Staff: no Override health and no leader action.
  await expect(overviewMain(page).getByRole("button")).toHaveCount(0);
  await expectPageFits(page);
  await snapshot(page, testInfo, "override-seeded-staff", GATE_VIEWPORTS, true);

  await openOverview(page, retainerId, DESKTOP);
  const plan = (await (await api.get(`/api/v1/projects/${retainerId}/milestones`)).json()) as {
    progress: { reportingMode: string; periodKpis: { id: string; actual: number | "Unknown" }[] };
  };
  await api.dispose();
  expect(plan.progress.reportingMode).toBe("retainer");
  const kpis = overviewMain(page).getByRole("table", { name: "Period KPIs" });
  await expect(kpis.locator("tbody tr")).toHaveCount(plan.progress.periodKpis.length);
  expect(plan.progress.periodKpis.length).toBeGreaterThan(0);
  const unknownActuals = plan.progress.periodKpis.filter((kpi) => kpi.actual === "Unknown").length;
  await expect(kpis.locator("[data-actual=unknown]")).toHaveCount(unknownActuals);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expect(await overviewMain(page).innerText()).not.toMatch(/\d\s?%/);
  await expectPageFits(page);
  await snapshot(page, testInfo, "retainer-kpis-staff", GATE_VIEWPORTS, true);
  expect(errors).toEqual([]);
  await context.close();
});

test("leader 7-day health override on a project of its own: mandatory reason, base health kept beside the attribution, one key per dialog, 409 reload; Staff see no control and get 403", async ({
  browser,
}, testInfo) => {
  test.setTimeout(150_000);
  const project = await newProject({ label: "Override Fixture", teams: ["Design"], owner: CTO_DESIGN, start: true });
  const overridePath = `/api/v1/projects/${project.id}/health/override`;
  const cto = await signedInPage(browser, CTO_DESIGN);
  const errors = collectUnexpectedPageErrors(cto.page);
  const keys = recordKeys(cto.page, "POST", "/health/override");
  await openOverview(cto.page, project.id, DESKTOP);
  const before = await detailAs(CTO_DESIGN, project.id);
  expect(await mainButtons(cto.page)).toEqual(leaderButtons(before));
  await expect(healthBlock(cto.page).locator("[data-slot=health-override]")).toHaveCount(0);

  const trigger = overviewMain(cto.page).getByRole("button", { name: "Override health" });
  await trigger.click();
  const dialog = dialogNamed(cto.page, "Override health");
  await expect(dialog.locator("[data-slot=override-computed]")).toContainText(before.health.computed!.label);
  await expect(dialog.locator("[data-slot=override-computed]")).toContainText(before.health.computed!.reason);
  // Health and reason are mandatory: inline errors, nothing sent.
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await expect(dialog.getByRole("group", { name: "Show health as" })).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("Enter a reason.");
  expect(keys).toEqual([]);
  await dialog.getByRole("radio", { name: "Off track" }).check();
  await snapshot(cto.page, testInfo, "override-dialog-cto", GATE_VIEWPORTS, true);
  // 390 px: the dialog fills the viewport.
  await cto.page.setViewportSize(TABS);
  // Polled: right after the resize the box can still read sub-pixel values.
  await expect.poll(async () => Object.values((await dialog.boundingBox())!)).toEqual([0, 0, TABS.width, TABS.height]);
  await cto.page.setViewportSize(DESKTOP);
  await dialog.getByLabel("Reason").fill(OVERRIDE_REASON);

  // A failed attempt keeps the dialog and its key; the retry succeeds with the same key.
  await cto.page.route(
    (url) => url.pathname === overridePath,
    (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "TEMPORARILY_UNAVAILABLE", message: "Unavailable.", requestId: "synthetic-092" }),
      }),
    { times: 1 },
  );
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The change was not saved.");
  await expect(dialog.getByLabel("Reason")).toHaveValue(OVERRIDE_REASON);
  const saved = cto.page.waitForResponse((response) => new URL(response.url()).pathname === overridePath && response.status() === 201);
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await saved;
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);

  const after = await detailAs(CTO_DESIGN, project.id);
  const badge = healthBlock(cto.page);
  await expect(badge).toHaveAttribute("data-health", "off_track");
  await expect(badge.locator("span").first()).toHaveText("Off track");
  await expect(badge.locator("[data-slot=health-override]")).toHaveText(
    `Manual override by CTO (computed: ${after.health.computed!.label})`,
  );
  await expect(badge.locator("[data-slot=health-override-reason]")).toHaveText(`Override reason: ${OVERRIDE_REASON}`);
  await expect(badge.locator("[data-slot=health-reason]")).toHaveText(`Computed reason: ${after.health.computed!.reason}`);
  await expect(badge.locator("[data-slot=health-override-expiry]")).toContainText("Override expires");
  await snapshot(cto.page, testInfo, "override-active-cto", GATE_VIEWPORTS, true);

  // Staff in the same team: the same attribution and base health, no control; the API refuses them.
  const staff = await signedInPage(browser, STAFF_DESIGN);
  await openOverview(staff.page, project.id, DESKTOP);
  await expect(healthBlock(staff.page).locator("[data-slot=health-override]")).toHaveText(
    `Manual override by CTO (computed: ${after.health.computed!.label})`,
  );
  await expect(overviewMain(staff.page).getByRole("button")).toHaveCount(0);
  const staffApi = await openPersonaApi(STAFF_DESIGN);
  expect(await overrideHealth(staffApi, project.id, "on_track", "Synthetic Staff attempt.")).toBe(403);
  await staffApi.dispose();
  await staff.context.close();

  // 409: the project changes behind an open dialog; the dialog reloads and a new session saves.
  await cto.page.setViewportSize(DESKTOP);
  await trigger.click();
  await dialog.getByRole("radio", { name: "At risk" }).check();
  await dialog.getByLabel("Reason").fill(`${OVERRIDE_REASON} Second look.`);
  const ownerApi = await openPersonaApi(OWNER_PERSONA);
  expect(await overrideHealth(ownerApi, project.id, "on_track", "Synthetic owner override behind the dialog.")).toBe(201);
  await ownerApi.dispose();
  const conflicted = cto.page.waitForResponse((response) => new URL(response.url()).pathname === overridePath);
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  expect((await conflicted).status()).toBe(409);
  await expect(dialog.locator("[data-overview-alert=conflict]")).toContainText("the latest version was loaded");
  await expect(dialog.locator("[data-slot=override-computed]")).toContainText("Replaces the active override (On track)");
  const resaved = cto.page.waitForResponse((response) => new URL(response.url()).pathname === overridePath);
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  expect((await resaved).status()).toBe(201);
  await expect(dialog).toHaveCount(0);
  await expect(badge).toHaveAttribute("data-health", "at_risk");
  expect(keys).toHaveLength(4);
  expect(keys[3]).not.toBe(keys[2]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(errors).toEqual([]);
  await cto.context.close();
});

test("leader lifecycle dialogs on projects of its own: Start (brief gate), On hold with a reason and a WIB review date, Resume, Complete gates, Cancel; Staff see none", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const finite = await newProject({ label: "Lifecycle Fixture", teams: ["Delivery"], owner: DIRECTOR_DELIVERY });
  const noBrief = await newProject({ label: "Lifecycle No Brief", teams: ["Delivery"], owner: DIRECTOR_DELIVERY, brief: "" });
  const retainer = await newProject({
    label: "Lifecycle Retainer",
    teams: ["Delivery"],
    owner: DIRECTOR_DELIVERY,
    reportingMode: "retainer",
    start: true,
  });
  const { context, page } = await signedInPage(browser, DIRECTOR_DELIVERY);
  const errors = collectUnexpectedPageErrors(page);
  const keys = recordKeys(page, "POST", "/lifecycle");
  const main = overviewMain(page);
  const action = (label: string) => main.getByRole("group", { name: "Project actions" }).getByRole("button", { name: label, exact: true });

  // Start is refused without a brief: inline 422, the dialog stays, Escape returns focus to Start.
  await openOverview(page, noBrief.id, DESKTOP);
  await action("Start").click();
  let dialog = dialogNamed(page, "Start project");
  await dialog.getByRole("button", { name: "Start project" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Write a brief for the project before starting it.");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(action("Start")).toBeFocused();

  // Start a draft.
  await openOverview(page, finite.id, DESKTOP);
  expect(await mainButtons(page)).toEqual(leaderButtons(await detailAs(DIRECTOR_DELIVERY, finite.id)));
  await action("Start").click();
  dialog = dialogNamed(page, "Start project");
  await snapshot(page, testInfo, "lifecycle-start-dialog-director", [TABS, WIDE], true);
  await page.setViewportSize(DESKTOP);
  await dialog.getByRole("button", { name: "Start project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "lifecycle")).toHaveText("Active");
  await expect(property(page, "lifecycle")).toBeFocused();
  await expect(page.locator("[data-sonner-toast]")).toContainText("Project started.");
  const active = await detailAs(DIRECTOR_DELIVERY, finite.id);
  expect(active.lifecycle).toBe("active");
  expect(await mainButtons(page)).toEqual(leaderButtons(active));

  // Staff of the team see the same project without any leader control.
  const staff = await signedInPage(browser, STAFF_DELIVERY);
  await openOverview(staff.page, finite.id, DESKTOP);
  await expect(property(staff.page, "lifecycle")).toHaveText("Active");
  await expect(overviewMain(staff.page).getByRole("button")).toHaveCount(0);
  await expect(overviewMain(staff.page).getByRole("group", { name: "Project actions" })).toHaveCount(0);
  await staff.context.close();

  // On hold: a reason and a review date that is not in the past (WIB) are required.
  await action("Put on hold").click();
  dialog = dialogNamed(page, "Put project on hold");
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(dialog.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel("Review date (WIB)")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByLabel("Review date (WIB)").fill(wibDate(-1));
  await dialog.getByLabel("Reason").fill("Synthetic TASK-092: waiting for the client workshop.");
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(dialog).toContainText("Choose today or a later date (WIB).");
  await snapshot(page, testInfo, "lifecycle-on-hold-dialog-director", GATE_VIEWPORTS, true);
  await page.setViewportSize(DESKTOP);
  const reviewDate = wibDate(7);
  await dialog.getByLabel("Review date (WIB)").fill(reviewDate);
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "lifecycle")).toHaveText(`On holdReview ${calendarDateText(reviewDate)}`);
  expect(await mainButtons(page)).toEqual(leaderButtons(await detailAs(DIRECTOR_DELIVERY, finite.id)));

  // Resume, then Complete is refused: the finite project has no verified baseline.
  await action("Resume").click();
  await dialogNamed(page, "Resume project").getByRole("button", { name: "Resume project" }).click();
  await expect(property(page, "lifecycle")).toHaveText("Active");
  await action("Complete").click();
  dialog = dialogNamed(page, "Complete project");
  await dialog.getByRole("button", { name: "Complete project" }).click();
  await expect(dialog.locator("[data-overview-alert=DELIVERABLES_NOT_VERIFIED]")).toContainText(
    "every milestone of the current baseline must be verified first",
  );
  await snapshot(page, testInfo, "lifecycle-complete-refused-director", [TABS, WIDE], true);
  await page.setViewportSize(DESKTOP);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  // Cancel needs a reason; a canceled project has no live health and no action.
  await action("Cancel project").click();
  dialog = dialogNamed(page, "Cancel project");
  await dialog.getByRole("button", { name: "Cancel project" }).click();
  await expect(dialog).toContainText("Enter a reason.");
  await dialog.getByLabel("Reason").fill("Synthetic TASK-092: the client withdrew the brief.");
  await dialog.getByRole("button", { name: "Cancel project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "lifecycle")).toHaveText("Canceled");
  await expect(main.getByRole("button")).toHaveCount(0);
  await expect(healthBlock(page).locator("span").first()).toHaveText("No live health");
  await snapshot(page, testInfo, "lifecycle-canceled-director", [TABS, WIDE], true);

  // A retainer completes only with a reason and an explicit acceptance of its deliverables.
  await page.setViewportSize(DESKTOP);
  await openOverview(page, retainer.id, DESKTOP);
  await action("Complete").click();
  dialog = dialogNamed(page, "Complete project");
  await dialog.getByLabel("Reason").fill("Synthetic TASK-092: the retainer period ended.");
  await dialog.getByRole("button", { name: "Complete project" }).click();
  await expect(dialog).toContainText("Confirm that the deliverables are accepted.");
  await dialog.getByLabel("The retainer deliverables are accepted").check();
  await dialog.getByRole("button", { name: "Complete project" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "lifecycle")).toHaveText("Completed");
  await expect(main.getByRole("button")).toHaveCount(0);
  // Every opened dialog sent with its own key (the failed Start, then one per later dialog).
  expect(new Set(keys).size).toBe(keys.length);
  expect(errors).toEqual([]);
  await context.close();
});

test("participating teams: the owner shares with a second team and gets an inline 422 that would strand the owner; a Director toggles only own teams and a self-unshare hides the project", async ({
  browser,
}, testInfo) => {
  test.setTimeout(150_000);
  const shared = await newProject({ label: "Teams Fixture", teams: ["Delivery"], owner: DIRECTOR_DELIVERY });
  const unshare = await newProject({ label: "Teams Unshare", teams: ["Delivery", "Engineering"], owner: CTO_ENGINEERING });
  const ownerApi = await openPersonaApi(OWNER_PERSONA);
  const teamIds = await teamIdsByName(ownerApi);
  await ownerApi.dispose();
  const choice = (dialog: Locator, team: string) => dialog.locator(`[data-team-choice="${teamIds.get(team)}"] input`);

  const { context, page } = await signedInPage(browser, OWNER_PERSONA);
  const errors = collectUnexpectedPageErrors(page);
  const keys = recordKeys(page, "PUT", "/teams");
  await appendSyntheticTeams(page);
  await openOverview(page, shared.id, DESKTOP);
  const manage = overviewMain(page).getByRole("button", { name: "Manage teams" });
  await manage.click();
  let dialog = dialogNamed(page, "Participating teams");
  // The owner may toggle every team.
  for (const team of ["Delivery", "Design", "Engineering", "Ops"]) {
    await expect(choice(dialog, team), team).toBeEnabled();
  }
  await expect(choice(dialog, "Delivery")).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Save teams" })).toBeDisabled();
  await choice(dialog, "Design").check();
  await expectTeamsFooterPinned(page, dialog, [TABS, DESKTOP]);
  await snapshot(page, testInfo, "teams-dialog-owner", GATE_VIEWPORTS, true);
  await page.setViewportSize(DESKTOP);
  await dialog.getByRole("button", { name: "Save teams" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(property(page, "teams")).toHaveText("Delivery, Design");
  await expect(manage).toBeFocused();
  // The saved toast closes before the next state is captured, so it never covers the pinned footer.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });

  // Removing the owner's only team is refused inline (the Director owner is in Delivery only).
  await manage.click();
  dialog = dialogNamed(page, "Participating teams");
  await choice(dialog, "Delivery").uncheck();
  const refused = page.waitForResponse((response) => response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Save teams" }).click();
  expect((await refused).status()).toBe(422);
  const group = dialog.getByRole("group", { name: "Teams" });
  await expect(group).toHaveAttribute("aria-invalid", "true");
  const strandedError = dialog.locator("[data-slot=field-error]");
  await expect(strandedError).toHaveText("The accountable owner must stay in at least one participating team.");
  await expect(group).toHaveAttribute("aria-describedby", (await strandedError.getAttribute("id"))!);
  await expectTeamsFooterPinned(page, dialog, [TABS, DESKTOP]);
  await snapshot(page, testInfo, "teams-owner-stranded-owner", [TABS, WIDE], true);
  await page.setViewportSize(DESKTOP);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(property(page, "teams")).toHaveText("Delivery, Design");
  // One key per opened dialog.
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);

  // 409: another leader changes the teams behind the open dialog. The reload shows the reloaded teams
  // (Engineering added, the pending Ops pick dropped), so a re-submit cannot overwrite the change unseen.
  await manage.click();
  dialog = dialogNamed(page, "Participating teams");
  await choice(dialog, "Ops").check();
  const behindApi = await openPersonaApi(OWNER_PERSONA);
  expect(
    await changeTeams(behindApi, shared.id, ["Delivery", "Design", "Engineering"].map((name) => teamIds.get(name)!)),
  ).toBe(200);
  await behindApi.dispose();
  const conflicted = page.waitForResponse((response) => response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Save teams" }).click();
  expect((await conflicted).status()).toBe(409);
  await expect(dialog.locator("[data-overview-alert=conflict]")).toContainText("the latest version was loaded");
  await expect(choice(dialog, "Engineering")).toBeChecked();
  await expect(choice(dialog, "Ops")).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: "Save teams" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(property(page, "teams")).toHaveText("Delivery, Design, Engineering");
  expect(keys).toHaveLength(3);
  expect(errors).toEqual([]);
  await context.close();

  // A Director toggles only own teams: Design stays checked and locked.
  const director = await signedInPage(browser, DIRECTOR_DELIVERY);
  const directorErrors = collectUnexpectedPageErrors(director.page);
  await openOverview(director.page, shared.id, DESKTOP);
  await overviewMain(director.page).getByRole("button", { name: "Manage teams" }).click();
  dialog = dialogNamed(director.page, "Participating teams");
  await expect(choice(dialog, "Delivery")).toBeEnabled();
  await expect(choice(dialog, "Design")).toBeDisabled();
  await expect(choice(dialog, "Design")).toBeChecked();
  await expect(dialog.locator(`[data-team-choice="${teamIds.get("Design")}"]`)).toContainText("Not your team");
  // Engineering joined behind the owner's dialog above: shown checked and locked; Ops (not theirs, not participating) is absent.
  await expect(choice(dialog, "Engineering")).toBeDisabled();
  await expect(choice(dialog, "Engineering")).toBeChecked();
  await expect(choice(dialog, "Ops")).toHaveCount(0);
  await snapshot(director.page, testInfo, "teams-dialog-director", [TABS, WIDE], true);
  await director.page.setViewportSize(DESKTOP);
  await director.page.keyboard.press("Escape");

  // Self-unshare (B03-L2-02a): removing their last team hides the project; the screen says so and leaves.
  await openOverview(director.page, unshare.id, DESKTOP);
  await overviewMain(director.page).getByRole("button", { name: "Manage teams" }).click();
  dialog = dialogNamed(director.page, "Participating teams");
  await expect(choice(dialog, "Engineering")).toBeDisabled();
  await choice(dialog, "Delivery").uncheck();
  await expect(dialog.locator("[data-slot=teams-lose-access]")).toContainText("would be hidden from you");
  const unshared = director.page.waitForResponse((response) => response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Save teams" }).click();
  expect((await unshared).status()).toBe(200);
  await director.page.waitForURL((url) => url.pathname === "/app/projects");
  await expect(director.page.locator("[data-sonner-toast]")).toContainText("it is hidden from you");
  const directorApi = await openPersonaApi(DIRECTOR_DELIVERY);
  expect((await directorApi.get(`/api/v1/projects/${unshare.id}`)).status()).toBe(404);
  await directorApi.dispose();
  expect(directorErrors).toEqual([]);
  await director.context.close();
});
