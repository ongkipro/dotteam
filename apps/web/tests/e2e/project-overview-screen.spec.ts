import { rm } from "node:fs/promises";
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
import { SEED_LONG_PROJECT_NAME } from "../../src/lib/dev-seed/seed-dataset";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  createNeedsOwnerFixture,
  findProject,
  reassignProjectOwner,
  suspendMember,
} from "./project-overview-fixture";

// TASK-046: UI-03 Project Overview (Batch 01 slice) with the seeded personas
// (TASK-041) and a needs-owner fixture of its own; TASK-055: the overview as
// the index tab of the project layout (Overview, Tasks, Updates) and its
// refetch-404. `gate:project-overview` gates the snapshots this suite writes
// to `design/compare/ui-gate/project-overview`.

const GATE_GROUP = "project-overview";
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

/** Saves `<name>-<width>.html` gate snapshots and screenshots of the current page at each viewport. */
async function snapshot(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[]): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
  }
}

/** No sideways page scroll and one `<main>`. */
async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
}

/** Health and progress are `Unknown` with one basis line, never a percentage, bar or color. */
async function expectUnknownHealthAndProgress(page: Page, basis: string): Promise<void> {
  for (const name of ["health", "progress"]) {
    const value = property(page, name);
    await expect(value).toHaveText(`Unknown${basis}`);
    expect(await value.evaluate((element) => getComputedStyle(element).color)).toBe(TEXT_COLOR);
    expect(await value.locator("span").evaluate((element) => getComputedStyle(element).color)).toBe(
      TEXT_SECONDARY_COLOR,
    );
  }
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.getByRole("meter")).toHaveCount(0);
  expect(await overviewMain(page).innerText()).not.toMatch(/\d\s?%/);
}

test("owner: header values are separate labels, health and progress Unknown (finite), brief, details, no action", async ({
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
  await expectUnknownHealthAndProgress(page, "No verified milestones yet");
  await expect(main.getByRole("region", { name: "Brief" })).toContainText(
    `Synthetic brief for ${SEEDED.twoTeam}.`,
  );
  await expect(property(page, "update-cadence")).toHaveText("Every 7 days");
  await expect(property(page, "created")).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/);
  await expect(property(page, "updated")).toHaveText(/ WIB$/);
  // Not one combined badge: each value sits in its own labelled cell.
  await expect(main.locator("dl [data-property]")).toHaveCount(11);
  // No needs-owner notice, no edit or lifecycle action: the only controls are
  // the way back and the project tabs, above the overview.
  await expect(notice(page)).toHaveCount(0);
  await expect(main.getByRole("button")).toHaveCount(0);
  await expect(main.getByRole("link")).toHaveCount(0);
  await expect(projectNav(page).getByRole("link")).toHaveText(["Projects", "Overview", "Tasks", "Updates", "Timeline", "Handovers"]);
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
  await expect(main.getByRole("button")).toHaveCount(0);
  await snapshot(page, testInfo, "owner-approval-owner", [TABS, DESKTOP]);
  expect(errors).toEqual([]);
  await context.close();
});

test("Delivery Staff member: retainer Unknown basis, empty brief state, a 120-character name wraps at 390 px", async ({
  browser,
}, testInfo) => {
  const { context, page } = await signedInPage(browser, SEED_E2E_PERSONAS.staffDelivery);
  const errors = collectUnexpectedPageErrors(page);

  await openOverview(page, seededId("retainer"), DESKTOP);
  await expect(property(page, "reporting-mode")).toHaveText("Retainer");
  await expectUnknownHealthAndProgress(page, "No period KPIs recorded yet");
  await expect(overviewMain(page)).not.toContainText("milestones");
  await expect(overviewMain(page).getByRole("button")).toHaveCount(0);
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
  // Five text tabs since Batch 03 (TASK-077, B03-L2-14).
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
  const box = (await dialog.boundingBox())!;
  expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, TABS.width, TABS.height]);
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
  await expect(overviewMain(director.page).getByRole("button")).toHaveCount(0);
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
    await expect(overviewMain(page).getByRole("button")).toHaveCount(0);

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
