import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_REVISION_REASON } from "../../src/lib/dev-seed/seed-coordination-dataset";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { findProject, readProject } from "./project-overview-fixture";

// TASK-089: UI-08 project Timeline tab with the seeded personas (seed v3,
// TASK-085). Read-only checks use the seeded coordination projects (Shared
// Packaging Redesign `v1` 20/30/50 at 50 % → `v2` at 40 %, Strategic Retail
// Partnership with `requiresOwnerApproval`, Design Support Retainer with an
// `Unknown` KPI actual); every write runs on a fresh project this suite
// creates through the API, so no other suite's seeded state moves. Dates are
// relative to today in WIB. `gate:project-timeline` gates the snapshots this
// suite writes to `design/compare/ui-gate/project-timeline`; with
// `PROJECT_TIMELINE_EVIDENCE_DIR` set the narrow and wide PNGs are written
// there too.

const GATE_GROUP = "project-timeline";
const EVIDENCE_DIR = process.env.PROJECT_TIMELINE_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };
const MIN_TOUCH_PX = 44;

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;
const STAFF_DESIGN = SEED_E2E_PERSONAS.staffDesign;
const REVISED_PROJECT = "Shared Packaging Redesign";
const LAUNCH_PROJECT = "Shared Brand Launch";
const STRATEGIC_PROJECT = "Strategic Retail Partnership";
const RETAINER_PROJECT = "Design Support Retainer";
const CYCLE_MESSAGE = "This link would create a dependency cycle.";
const TIMELINE_ROUTE_ID = "/app/projects/$projectId/timeline";
/** A reason long enough that the revision form's body overflows at 390 and 1366 px (replaced before saving). */
const LONG_REVISION_REASON = Array.from(
  { length: 12 },
  (_, index) => `Synthetic e2e note ${index + 1}: the retailer asked for one more sample check.`,
).join("\n");

interface ProjectRow {
  id: string;
  name: string;
  version: number;
}
interface MilestoneRow {
  id: string;
  name: string;
  version: number;
  status: string;
}
interface TaskRow {
  id: string;
  title: string;
  version: number;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

/** Today's WIB calendar date, computed independently of the app. */
function wibToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day) + days * 86_400_000).toISOString().slice(0, 10);
}

function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

async function withApi<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openPersonaApi(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

async function projectIdOf(persona: Persona, name: string): Promise<string> {
  return withApi(persona, async (api) => (await findProject(api, name)).id);
}

/** A fresh Delivery project owned by the Delivery Director (created by `owner`). */
async function createFixtureProject(
  label: string,
  options: { reportingMode?: "finite" | "retainer"; requiresOwnerApproval?: boolean } = {},
): Promise<ProjectRow> {
  const directorId = await withApi(DIRECTOR, userIdOf);
  return withApi(OWNER_PERSONA, async (owner) => {
    const teams = await owner.get("/api/v1/teams?limit=100");
    expect(teams.status(), "team list").toBe(200);
    const delivery = ((await teams.json()) as { items: { id: string; name: string }[] }).items.find(
      (team) => team.name === "Delivery",
    );
    expect(delivery, "the seeded Delivery team").toBeDefined();
    const response = await owner.post("/api/v1/projects", {
      headers: commandHeaders(),
      data: {
        name: `Timeline ${label} ${randomUUID().slice(0, 8)}`,
        brief: "Synthetic TASK-089 timeline fixture.",
        teamIds: [delivery!.id],
        ownerUserId: directorId,
        reportingMode: options.reportingMode ?? "finite",
        requiresOwnerApproval: options.requiresOwnerApproval ?? false,
      },
    });
    expect(response.status(), "project create").toBe(201);
    return ((await response.json()) as { project: ProjectRow }).project;
  });
}

async function createBaselineV1(
  api: APIRequestContext,
  projectId: string,
  milestones: { name: string; weight: number; inDays: number }[],
): Promise<void> {
  const project = await readProject(api, projectId);
  const today = wibToday();
  const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/baselines`, {
    headers: commandHeaders(),
    data: {
      expectedVersion: project.version,
      addMilestones: milestones.map((milestone) => ({
        name: milestone.name,
        weight: milestone.weight,
        targetDate: addDays(today, milestone.inDays),
      })),
    },
  });
  expect(response.status(), "baseline v1").toBe(201);
}

async function createTask(api: APIRequestContext, projectId: string, title: string): Promise<TaskRow> {
  const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks`, {
    headers: commandHeaders(),
    data: { title, description: "Synthetic TASK-089 timeline task." },
  });
  expect(response.status(), "task create").toBe(201);
  return ((await response.json()) as { task: TaskRow }).task;
}

async function listMilestones(api: APIRequestContext, projectId: string): Promise<MilestoneRow[]> {
  const response = await api.get(`/api/v1/projects/${encodeURIComponent(projectId)}/milestones`);
  expect(response.status(), "milestone list").toBe(200);
  return ((await response.json()) as { milestones: MilestoneRow[] }).milestones;
}

async function listDependencies(api: APIRequestContext, projectId: string): Promise<{ id: string }[]> {
  const response = await api.get(`/api/v1/projects/${encodeURIComponent(projectId)}/dependencies?limit=100`);
  expect(response.status(), "dependency list").toBe(200);
  return ((await response.json()) as { items: { id: string }[] }).items;
}

function timelineMain(page: Page): Locator {
  return page.locator(`main[data-route-id='${TIMELINE_ROUTE_ID}']`);
}

function timelinePath(projectId: string): string {
  return `/app/projects/${encodeURIComponent(projectId)}/timeline`;
}

async function openAs(page: Page, persona: Persona, pathname: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(pathname);
}

async function expectPageFits(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px; narrow and wide PNGs only with `PROJECT_TIMELINE_EVIDENCE_DIR`. */
async function snapshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    await expectPageFits(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && viewport !== DESKTOP) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-timeline-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

/**
 * Period KPIs (REPAIR-B03-VISUAL): below 768 px a stacked list whose every
 * text stays inside the progress block, unclipped; from 768 px the table.
 * The inactive variant is hidden, so only one is in the accessibility tree.
 */
async function expectPeriodKpisFit(page: Page, progress: Locator, unknownKpi: string): Promise<void> {
  const block = progress.locator("[data-slot=project-progress]");
  await page.setViewportSize(MOBILE);
  await settle(page);
  const list = block.getByRole("list", { name: "Period KPIs" });
  await expect(list).toBeVisible();
  await expect(block.getByRole("table", { name: "Period KPIs" })).toHaveCount(0);
  const item = list.locator("li", { hasText: unknownKpi });
  await expect(item.locator("[data-actual]")).toHaveAttribute("data-actual", "unknown");
  await expect(item.locator("[data-actual]")).toHaveText("Unknown");
  const overflowing = await block.evaluate((node) => {
    const right = node.getBoundingClientRect().right + 0.5;
    return [...node.querySelectorAll("[data-slot=period-kpi-list] li > span, [data-slot=period-kpi-list] dt, [data-slot=period-kpi-list] dd")]
      .filter((element) => element.getBoundingClientRect().right > right || element.scrollWidth > element.clientWidth)
      .map((element) => element.textContent);
  });
  expect(overflowing, "390 px: no KPI text outside the progress block or clipped").toEqual([]);
  await page.setViewportSize(DESKTOP);
  await settle(page);
  await expect(block.getByRole("table", { name: "Period KPIs" })).toBeVisible();
  await expect(block.getByRole("list", { name: "Period KPIs" })).toHaveCount(0);
}

/**
 * A baseline form keeps `Cancel`, the submit, the progress preview and every
 * `pinned` error inside the dialog box and the viewport at 390 and 1366 px,
 * scrolled to the top;
 * with `bodyScrolls` its long milestone editor scrolls inside the bounded body
 * (REPAIR-B03-TIMELINE-DIALOG).
 */
async function expectBaselineFooterPinned(
  page: Page,
  dialog: Locator,
  submit: string,
  { pinned = [], bodyScrolls }: { pinned?: readonly Locator[]; bodyScrolls: boolean },
): Promise<void> {
  for (const viewport of [MOBILE, DESKTOP]) {
    await page.setViewportSize(viewport);
    await settle(page);
    // Measure the form's first view (as the gate snapshot shows it): every scroller at the top.
    await dialog.evaluate((node) => {
      for (const element of [node, ...node.querySelectorAll("*")]) element.scrollTop = 0;
    });
    if (bodyScrolls) {
      const body = dialog.locator("[data-slot=timeline-dialog-body]");
      await expect.soft(body, `${viewport.width}: the form has a bounded body`).toHaveCount(1, { timeout: 1_000 });
      if ((await body.count()) === 1) {
        const scroll = await body.evaluate((node) => ({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }));
        expect.soft(scroll.scrollHeight, `${viewport.width}: the milestone editor scrolls in its body`).toBeGreaterThan(scroll.clientHeight);
      }
    }
    const dialogBox = (await dialog.boundingBox())!;
    const elements: [string, Locator][] = [
      ["Cancel", dialog.getByRole("button", { name: "Cancel" })],
      [submit, dialog.getByRole("button", { name: submit })],
      ["progress preview", dialog.locator("[data-slot=baseline-preview]")],
      ...pinned.map((error, index): [string, Locator] => [`error ${index + 1}`, error]),
    ];
    for (const [name, element] of elements) {
      await expect(element).toBeVisible();
      const box = (await element.boundingBox())!;
      expect.soft(box.y, `${viewport.width}: ${name} top inside the dialog`).toBeGreaterThanOrEqual(dialogBox.y);
      expect
        .soft(box.y + box.height, `${viewport.width}: ${name} bottom inside the dialog`)
        .toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 0.5);
      expect.soft(box.y + box.height, `${viewport.width}: ${name} bottom inside the viewport`).toBeLessThanOrEqual(viewport.height + 0.5);
    }
  }
  await page.setViewportSize(DESKTOP);
}

/** Map stages and list rows show the same milestones in the same order. */
async function expectMapMatchesList(main: Locator): Promise<string[]> {
  const mapIds = await main.locator("[data-stage-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-stage-id")));
  const listIds = await main
    .locator("[data-milestone-item]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-milestone-item")));
  expect(mapIds.length).toBeGreaterThan(0);
  expect(mapIds).toEqual(listIds);
  const mapStatuses = await main.locator("[data-stage-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-status")));
  const listStatuses = await main
    .locator("[data-milestone-item] [data-slot=milestone-row]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-status")));
  expect(mapStatuses).toEqual(listStatuses);
  return mapIds as string[];
}

/** No write control for a read-only member. */
async function expectReadOnly(main: Locator): Promise<void> {
  for (const name of [/^Verify/, /^Edit tasks/, /^Revise baseline$/, /^Create baseline/, /^Add dependency$/, /^Remove/, /^Add KPI$/, /^Edit /]) {
    await expect(main.getByRole("button", { name })).toHaveCount(0);
  }
}

function progressValue(main: Locator): Locator {
  return main.locator("[data-timeline-section=progress] [data-slot=progress-value]");
}

test("seeded v2 (40%) keeps v1 readable at 50%; Staff reads a synchronized map and list without write controls", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await projectIdOf(STAFF, REVISED_PROJECT);
  await openAs(page, STAFF, timelinePath(projectId));
  const main = timelineMain(page);
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Timeline");
  await expect(main.locator("[data-slot=timeline-project-name]")).toHaveText(REVISED_PROJECT);
  // The Timeline tab is the current tab of the project layout.
  await expect(page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Timeline" })).toHaveAttribute(
    "data-status",
    "active",
  );

  // Progress: v2 at 40 % with a bar; the reading order of the page.
  await expect(progressValue(main)).toHaveText("40%");
  await expect(main.locator("[data-timeline-section=progress] [data-slot=baseline-version]")).toHaveText("Baseline v2");
  await expect(main.getByRole("progressbar", { name: "Weighted milestone progress" })).toHaveAttribute("aria-valuenow", "40");
  expect(
    await main.locator("[data-timeline-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-timeline-section"))),
  ).toEqual(["progress", "stage-map", "milestones", "baselines", "dependencies"]);

  // Baseline history: v2 (current, with the seeded reason) above v1 (initial, still 50 % at its own weights).
  const versions = main.locator("[data-baseline-version]");
  await expect(versions).toHaveCount(2);
  const v2 = main.locator("[data-baseline-version='2']");
  const v1 = main.locator("[data-baseline-version='1']");
  await expect(versions.first()).toHaveAttribute("data-baseline-version", "2");
  await expect(v2).toHaveAttribute("data-baseline-current", "true");
  await expect(v2.locator("[data-slot=baseline-reason]")).toHaveText(`Reason: ${SEED_REVISION_REASON}`);
  await expect(v2.locator("[data-slot=baseline-progress]")).toHaveText("40% at this version's weights");
  await expect(v1.locator("[data-slot=baseline-reason]")).toHaveText("Initial baseline.");
  await expect(v1.locator("[data-slot=baseline-progress]")).toHaveText("50% at this version's weights");
  await v1.getByText("3 milestones in v1").click();
  const v1Weights = await v1
    .locator("[data-baseline-milestone] td:nth-child(2)")
    .evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim()));
  expect(v1Weights).toEqual(["20", "30", "50"]);

  // Map and list agree (same ids, order and statuses) and share one selection.
  const ids = await expectMapMatchesList(main);
  expect(ids).toHaveLength(4);
  const mapStage = (id: string) => main.locator(`[data-stage-id="${id}"] button`);
  const listItem = (id: string) => main.locator(`[data-milestone-item="${id}"]`);
  await mapStage(ids[1]!).click();
  await expect(mapStage(ids[1]!)).toHaveAttribute("aria-pressed", "true");
  await expect(listItem(ids[1]!)).toHaveAttribute("data-selected", "true");
  await expect(main.locator("[data-milestone-item][data-selected=true]")).toHaveCount(1);
  await expect(listItem(ids[1]!).locator("[data-slot=milestone-detail]")).toBeVisible();
  await listItem(ids[3]!).getByRole("button", { name: /^Details/ }).click();
  await expect(mapStage(ids[3]!)).toHaveAttribute("aria-pressed", "true");
  await expect(mapStage(ids[1]!)).toHaveAttribute("aria-pressed", "false");
  await expect(main.locator("[data-stage-id] button[aria-pressed=true]")).toHaveCount(1);

  // Desktop: horizontal bars clamped inside their tracks.
  for (const id of ids) {
    const track = (await main.locator(`[data-stage-id="${id}"] [data-slot=stage-track]`).boundingBox())!;
    const bar = (await main.locator(`[data-stage-id="${id}"] [data-slot=stage-bar]`).boundingBox())!;
    expect(track.width).toBeGreaterThan(100);
    expect(bar.x).toBeGreaterThanOrEqual(track.x - 0.5);
    expect(bar.x + bar.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
  }

  await expectReadOnly(main);
  await snapshot(page, testInfo, "revised-staff");

  // 390 px: a vertical stage list (no bar tracks), 44 px stage targets, no page overflow.
  await page.setViewportSize(MOBILE);
  await settle(page);
  await expect(main.locator("[data-slot=stage-track]").first()).toBeHidden();
  const stageBoxes = await Promise.all(ids.map(async (id) => (await mapStage(id).boundingBox())!));
  for (let index = 1; index < stageBoxes.length; index += 1) {
    expect(stageBoxes[index]!.y).toBeGreaterThan(stageBoxes[index - 1]!.y);
  }
  expect(stageBoxes[0]!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expectPageFits(page);
  expect(errors).toEqual([]);
});

test("Staff sees seeded dependencies read-only; a hidden project inherits the project not-found", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const launchId = await projectIdOf(STAFF, LAUNCH_PROJECT);
  await openAs(page, STAFF, timelinePath(launchId));
  const main = timelineMain(page);
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  const dependencies = main.locator("[data-dependency-id]");
  await expect(dependencies).toHaveCount(2);
  await expect(dependencies.first()).toContainText("must finish before");
  await expectReadOnly(main);
  await expectMapMatchesList(main);

  // Staff Ops does not see the shared Delivery+Design project: the neutral not-found, no data.
  await page.context().clearCookies();
  await signInPersona(page.context(), STAFF_OPS);
  await page.goto(timelinePath(launchId));
  const notFound = page.locator("main[data-project-state=not-found]");
  await expect(notFound).toContainText("This project is not available.");
  await expect(page.locator(`main[data-route-id='${TIMELINE_ROUTE_ID}']`)).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toContain(LAUNCH_PROJECT);
  expect(errors).toEqual([]);
});

test("Director creates v1 20/30/50, verifies two (50%), is refused on an unfinished linked task, and revises to v2 (40%) with v1 readable", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await createFixtureProject("Plan");
  const task = await withApi(DIRECTOR, (api) => createTask(api, project.id, `Timeline print proof ${randomUUID().slice(0, 6)}`));
  const today = wibToday();
  await openAs(page, DIRECTOR, timelinePath(project.id));
  const main = timelineMain(page);

  // Empty: no baseline, progress Unknown, the leader's Create baseline v1.
  await expect(main).toHaveAttribute("data-timeline-state", "empty");
  await expect(progressValue(main)).toHaveText("Unknown");
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  await snapshot(page, testInfo, "empty-leader");

  await main.getByRole("button", { name: "Create baseline v1" }).click();
  const create = page.locator("[data-timeline-dialog=create-baseline]");
  await expect(create).toBeVisible();
  const rows = [
    { name: "Concept signed off", weight: "20", inDays: 7 },
    { name: "Artwork approved", weight: "30", inDays: 14 },
    { name: "Print run delivered", weight: "50", inDays: 28 },
  ];
  for (const [index, row] of rows.entries()) {
    if (index > 0) await create.getByRole("button", { name: "Add milestone" }).click();
    const group = create.getByRole("group", { name: `New milestone ${index + 1}` });
    await group.getByLabel("Name").fill(row.name);
    await group.getByLabel("Weight").fill(row.weight);
    await group.getByLabel("Target date").fill(addDays(today, row.inDays));
  }
  await expect(create.locator("[data-slot=baseline-preview]")).toContainText("0%");
  await expectBaselineFooterPinned(page, create, "Create baseline", { bodyScrolls: true });
  await snapshot(page, testInfo, "create-baseline-dialog");
  await create.getByRole("button", { name: "Create baseline" }).click();
  await expect(create).toHaveCount(0);
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  await expect(progressValue(main)).toHaveText("0%");
  await expect(main.locator("[data-timeline-section=progress] [data-slot=baseline-version]")).toHaveText("Baseline v1");

  const milestones = await withApi(DIRECTOR, (api) => listMilestones(api, project.id));
  const byName = new Map(milestones.map((milestone) => [milestone.name, milestone]));
  const item = (name: string) => main.locator(`[data-milestone-item="${byName.get(name)!.id}"]`);

  // Verify pass: no linked task holds the first two back; focus returns to the row.
  for (const name of ["Concept signed off", "Artwork approved"]) {
    await item(name).getByRole("button", { name: /^Verify/ }).click();
    const verify = page.locator("[data-timeline-dialog=verify-milestone]");
    await verify.getByRole("button", { name: "Verify milestone" }).click();
    await expect(verify).toHaveCount(0);
    await expect(item(name).locator("[data-slot=milestone-status]")).toHaveText("Verified");
    await expect(item(name).getByRole("button", { name: /^Verify/ })).toHaveCount(0);
  }
  await expect(main.locator("[data-slot=timeline-notice]")).toHaveText("Artwork approved verified.");
  await expect(progressValue(main)).toHaveText("50%");
  await expectMapMatchesList(main);
  await snapshot(page, testInfo, "verified-50");

  // Task-link editor: link the open task to the last milestone as required.
  await item("Print run delivered").getByRole("button", { name: /^Edit tasks/ }).click();
  const links = page.locator("[data-timeline-dialog=milestone-tasks]");
  await links.getByRole("checkbox", { name: new RegExp(task.title) }).click();
  await expect(links.getByRole("checkbox", { name: "Required for verification" })).toBeChecked();
  await snapshot(page, testInfo, "task-link-dialog");
  await links.getByRole("button", { name: "Save linked tasks" }).click();
  await expect(links).toHaveCount(0);
  await expect(item("Print run delivered").locator("[data-slot=milestone-tasks]")).toHaveText("0 of 1 required task done");

  // Verify refusal: 422 MILESTONE_TASKS_INCOMPLETE stays inline; the milestone stays active.
  await item("Print run delivered").getByRole("button", { name: /^Verify/ }).click();
  const refused = page.locator("[data-timeline-dialog=verify-milestone]");
  await expect(refused.locator("[data-slot=verify-unfinished]")).toContainText(task.title);
  await refused.getByRole("button", { name: "Verify milestone" }).click();
  const alert = refused.locator("[data-timeline-alert=MILESTONE_TASKS_INCOMPLETE]");
  await expect(alert).toContainText("Not verified: a linked required task is not done");
  await expect(refused).toBeVisible();
  await snapshot(page, testInfo, "verify-refused");
  await refused.getByRole("button", { name: "Cancel" }).click();
  await expect(refused).toHaveCount(0);
  await expect(item("Print run delivered").locator("[data-slot=milestone-status]")).toHaveText("Active");
  await expect(progressValue(main)).toHaveText("50%");

  // Revision v2: add a weight-25 milestone with a reason → 50 / 125 = 40 %.
  // The saved-links toast closes first, so it never covers the dialog capture.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 });
  await main.getByRole("button", { name: "Revise baseline" }).click();
  const revise = page.locator("[data-timeline-dialog=revise-baseline]");
  await expect(revise.getByRole("heading", { name: "Revise baseline: v2" })).toBeVisible();
  // Without a reason or a change the dialog refuses locally.
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expect(revise.getByText("A baseline revision requires a reason.")).toBeVisible();
  // The local refusal clears once the milestones change and returns on the next empty submit;
  // with a long reason filling the body it stays pinned beside the footer.
  const nothingChanged = revise.getByText("Add or exclude at least one milestone.");
  await expect(nothingChanged).toBeVisible();
  await revise.getByRole("button", { name: "Add milestone" }).click();
  await expect.soft(nothingChanged, "the refusal clears once a milestone is added").toHaveCount(0);
  await revise.getByRole("button", { name: "Remove new milestone 1" }).click();
  await revise.getByLabel("Reason for this revision").fill(LONG_REVISION_REASON);
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expectBaselineFooterPinned(page, revise, "Save revision", { pinned: [nothingChanged], bodyScrolls: true });
  await revise.getByRole("button", { name: "Add milestone" }).click();
  await expect.soft(nothingChanged, "the refusal clears once a milestone is added").toHaveCount(0);
  const added = revise.getByRole("group", { name: "New milestone 1" });
  // The footer is pinned, so a refused field below the fold takes focus and scrolls into view.
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expect(added.getByLabel("Name")).toBeFocused();
  await expect(added.getByLabel("Name")).toBeInViewport();
  await added.getByLabel("Name").fill("Retail sample check");
  await added.getByLabel("Weight").fill("25");
  await added.getByLabel("Target date").fill(addDays(today, 21));
  const reason = `Synthetic e2e: the retailer asked for a sample check ${randomUUID().slice(0, 6)}.`;
  await revise.getByLabel("Reason for this revision").fill(reason);
  await expect(revise.locator("[data-slot=baseline-preview]")).toContainText("40% (verified weight 50 of 125)");
  await expectBaselineFooterPinned(page, revise, "Save revision", { bodyScrolls: true });
  await snapshot(page, testInfo, "revise-dialog");
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expect(revise).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Revise baseline" })).toBeFocused();
  await expect(progressValue(main)).toHaveText("40%");
  await expect(main.locator("[data-timeline-section=progress] [data-slot=baseline-version]")).toHaveText("Baseline v2");
  await expect(main.locator("[data-baseline-version='2'] [data-slot=baseline-reason]")).toHaveText(`Reason: ${reason}`);
  await expect(main.locator("[data-baseline-version='1'] [data-slot=baseline-progress]")).toHaveText("50% at this version's weights");
  await expect(main.locator("[data-baseline-version='1'] [data-slot=baseline-reason]")).toHaveText("Initial baseline.");
  const ids = await expectMapMatchesList(main);
  expect(ids).toHaveLength(4);
  await snapshot(page, testInfo, "revised-40");
  expect(errors).toEqual([]);
});

test("requiresOwnerApproval: a Director sees the refusal reason and no Revise (API 403); the owner revises", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const strategicId = await projectIdOf(DIRECTOR, STRATEGIC_PROJECT);
  await openAs(page, DIRECTOR, timelinePath(strategicId));
  const main = timelineMain(page);
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  await expect(main.locator("[data-slot=requires-owner-approval]")).toHaveText("Revisions need owner approval.");
  await expect(main.locator("[data-slot=owner-approval-refusal]")).toHaveText(
    "Only the workspace owner can revise this baseline: this project requires owner approval for baseline revisions.",
  );
  await expect(main.getByRole("button", { name: "Revise baseline" })).toHaveCount(0);
  // The Director still verifies and links on this project (leader actions per milestone).
  await expect(main.getByRole("button", { name: /^Verify/ }).first()).toBeVisible();
  // The API refuses a Director's revision: 403, nothing written.
  const before = await withApi(DIRECTOR, async (api) => {
    const project = await readProject(api, strategicId);
    const response = await api.post(`/api/v1/projects/${encodeURIComponent(strategicId)}/baselines`, {
      headers: commandHeaders(),
      data: {
        expectedVersion: project.version,
        reason: "Synthetic e2e: a Director tries a strategic revision.",
        addMilestones: [{ name: "Not allowed", weight: 10, targetDate: addDays(wibToday(), 40) }],
      },
    });
    expect(response.status(), "Director revision on a requiresOwnerApproval project").toBe(403);
    return project.version;
  });
  expect((await withApi(DIRECTOR, (api) => readProject(api, strategicId))).version).toBe(before);
  await snapshot(page, testInfo, "owner-approval-refusal");

  // A fresh strategic project: the owner gets Revise and saves v2.
  const fresh = await createFixtureProject("Strategic", { requiresOwnerApproval: true });
  await withApi(DIRECTOR, (api) => createBaselineV1(api, fresh.id, [{ name: "Terms agreed", weight: 60, inDays: 20 }]));
  await page.context().clearCookies();
  await signInPersona(page.context(), OWNER_PERSONA);
  await page.goto(timelinePath(fresh.id));
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  await expect(main.locator("[data-slot=owner-approval-refusal]")).toHaveCount(0);
  await main.getByRole("button", { name: "Revise baseline" }).click();
  const revise = page.locator("[data-timeline-dialog=revise-baseline]");
  await revise.getByRole("button", { name: "Add milestone" }).click();
  const added = revise.getByRole("group", { name: "New milestone 1" });
  await added.getByLabel("Name").fill("Pilot store open");
  await added.getByLabel("Weight").fill("40");
  await added.getByLabel("Target date").fill(addDays(wibToday(), 60));
  await revise.getByLabel("Reason for this revision").fill("Synthetic e2e: the owner approves the pilot.");
  await revise.getByRole("button", { name: "Save revision" }).click();
  await expect(revise).toHaveCount(0);
  await expect(main.locator("[data-baseline-version]")).toHaveCount(2);
  await expect(main.locator("[data-timeline-section=progress] [data-slot=baseline-version]")).toHaveText("Baseline v2");
  expect(errors).toEqual([]);
});

test("dependencies: a Director adds a link, a cycle is refused inline (422), and removes the link", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await createFixtureProject("Dependencies");
  const suffix = randomUUID().slice(0, 6);
  const [first, second] = await withApi(DIRECTOR, async (api) => [
    await createTask(api, project.id, `Draft the dieline ${suffix}`),
    await createTask(api, project.id, `Print the dieline ${suffix}`),
  ]);
  await openAs(page, DIRECTOR, timelinePath(project.id));
  const main = timelineMain(page);
  await expect(main.locator("[data-timeline-section=dependencies]")).toContainText("No dependencies.");

  const add = async (waits: string, dependsOn: string) => {
    await main.getByRole("button", { name: "Add dependency" }).click();
    const dialog = page.locator("[data-timeline-dialog=add-dependency]");
    await dialog.getByRole("combobox", { name: "Task that waits" }).click();
    await page.getByRole("option", { name: waits }).click();
    await dialog.getByRole("combobox", { name: "Depends on (must finish first)" }).click();
    await page.getByRole("option", { name: dependsOn }).click();
    await dialog.getByRole("button", { name: "Add dependency" }).click();
    return dialog;
  };

  const added = await add(second!.title, first!.title);
  await expect(added).toHaveCount(0);
  const row = main.locator(`[data-dependency-id][data-predecessor="${first!.id}"][data-successor="${second!.id}"]`);
  await expect(row).toBeVisible();
  await expect(main.getByRole("button", { name: "Add dependency" })).toBeFocused();

  // The reverse link closes a cycle: 422 inline at the predecessor, nothing added.
  const cycle = await add(first!.title, second!.title);
  await expect(cycle.locator("[data-slot=field-error]")).toHaveText(CYCLE_MESSAGE);
  await expect(cycle).toBeVisible();
  await snapshot(page, testInfo, "dependency-cycle");
  // On a short viewport the pickers scroll in the body and the footer stays reachable.
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width, height: 360 });
  const body = cycle.locator("[data-slot=timeline-dialog-body]");
  await expect.poll(() => body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect(cycle.getByRole("button", { name: "Cancel" })).toBeInViewport();
  await expect(cycle.getByRole("button", { name: "Add dependency" })).toBeInViewport();
  await page.setViewportSize(viewport);
  await cycle.getByRole("button", { name: "Cancel" }).click();
  expect(await withApi(DIRECTOR, (api) => listDependencies(api, project.id))).toHaveLength(1);

  // Remove the link.
  await row.getByRole("button", { name: /^Remove/ }).click();
  const remove = page.locator("[data-timeline-dialog=remove-dependency]");
  await remove.getByRole("button", { name: "Remove dependency" }).click();
  await expect(remove).toHaveCount(0);
  await expect(main.locator("[data-dependency-id]")).toHaveCount(0);
  expect(await withApi(DIRECTOR, (api) => listDependencies(api, project.id))).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("verify after a concurrent change: 409 reloads in the dialog with a new Idempotency-Key, then verifies", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const project = await createFixtureProject("Conflict");
  const task = await withApi(DIRECTOR, async (api) => {
    await createBaselineV1(api, project.id, [{ name: "Proofs approved", weight: 100, inDays: 10 }]);
    return createTask(api, project.id, `Timeline proof ${randomUUID().slice(0, 6)}`);
  });
  const keys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/verify")) {
      keys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await openAs(page, DIRECTOR, timelinePath(project.id));
  const main = timelineMain(page);
  await main.getByRole("button", { name: /^Verify/ }).click();
  const dialog = page.locator("[data-timeline-dialog=verify-milestone]");
  await expect(dialog).toBeVisible();

  // Elsewhere, an optional task link moves the milestone's version.
  await withApi(DIRECTOR, async (api) => {
    const [milestone] = await listMilestones(api, project.id);
    const response = await api.put(
      `/api/v1/projects/${encodeURIComponent(project.id)}/milestones/${encodeURIComponent(milestone!.id)}/tasks`,
      { headers: commandHeaders(), data: { expectedVersion: milestone!.version, add: [{ taskId: task.id, required: false }] } },
    );
    expect(response.status(), "concurrent task link").toBe(200);
  });

  await dialog.getByRole("button", { name: "Verify milestone" }).click();
  await expect(dialog.locator("[data-timeline-alert=conflict]")).toContainText("the latest version was loaded");
  await dialog.getByRole("button", { name: "Verify milestone" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(progressValue(main)).toHaveText("100%");
  expect(keys).toHaveLength(2);
  expect(keys.every((key) => /^web-timeline-verify:[0-9a-f-]{36}$/.test(key))).toBe(true);
  expect(keys[0]).not.toBe(keys[1]);
  expect(errors).toEqual([]);
});

test("retainer: the seeded KPI reads Unknown with no % bar (Staff read-only); a leader adds and edits a KPI", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const retainerId = await projectIdOf(STAFF_DESIGN, RETAINER_PROJECT);
  await openAs(page, STAFF_DESIGN, timelinePath(retainerId));
  const main = timelineMain(page);
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  const progress = main.locator("[data-timeline-section=progress]");
  await expect(progress.locator("[data-slot=project-progress]")).toHaveAttribute("data-reporting-mode", "retainer");
  const unknownRow = progress.locator("tr", { hasText: "Median turnaround" });
  await expect(unknownRow.locator("[data-actual]")).toHaveAttribute("data-actual", "unknown");
  await expect(unknownRow.locator("[data-actual]")).toHaveText("Unknown");
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  expect(await progress.innerText()).not.toContain("%");
  await expect(main.locator("[data-timeline-section=stage-map]")).toHaveCount(0);
  await expect(main.locator("[data-timeline-section=baselines]")).toHaveCount(0);
  await expectReadOnly(main);
  await expectPeriodKpisFit(page, progress, "Median turnaround");
  await snapshot(page, testInfo, "retainer-unknown");

  // A fresh retainer: the Director adds a KPI with no actual (Unknown), then records the actual.
  const fresh = await createFixtureProject("Retainer", { reportingMode: "retainer" });
  await page.context().clearCookies();
  await signInPersona(page.context(), DIRECTOR);
  await page.goto(timelinePath(fresh.id));
  await expect(main).toHaveAttribute("data-timeline-state", "empty");
  await main.getByRole("button", { name: "Add KPI" }).click();
  const create = page.locator("[data-timeline-dialog=create-kpi]");
  const today = wibToday();
  await create.getByLabel("KPI name").fill("Articles published");
  await create.getByLabel("Period start").fill(addDays(today, -10));
  await create.getByLabel("Period end").fill(addDays(today, 20));
  await create.getByLabel("Target").fill("12");
  await create.getByLabel("Unit (optional)").fill("articles");
  await snapshot(page, testInfo, "kpi-dialog");
  // A refused field takes focus (the footer is pinned, the field may be below the fold).
  await create.getByLabel("KPI name").fill("");
  await create.getByRole("button", { name: "Add KPI" }).click();
  await expect(create.getByLabel("KPI name")).toBeFocused();
  await create.getByLabel("KPI name").fill("Articles published");
  await create.getByRole("button", { name: "Add KPI" }).click();
  await expect(create).toHaveCount(0);
  const row = main.locator("[data-timeline-section=progress] tr", { hasText: "Articles published" });
  await expect(row.locator("[data-actual]")).toHaveText("Unknown");
  await expect(main.getByRole("progressbar")).toHaveCount(0);

  await main.getByRole("button", { name: "Edit Articles published" }).click();
  const edit = page.locator("[data-timeline-dialog=edit-kpi]");
  await expect(edit.getByLabel("Actual (optional)")).toHaveValue("");
  await edit.getByLabel("Actual (optional)").fill("7");
  await edit.getByRole("button", { name: "Save KPI" }).click();
  await expect(edit).toHaveCount(0);
  await expect(row.locator("[data-actual]")).toHaveText("7 articles");
  await expect(row.locator("[data-actual]")).toHaveAttribute("data-actual", "known");
  expect(await main.locator("[data-timeline-section=progress]").innerText()).not.toContain("%");
  expect(errors).toEqual([]);
});

test("loading and error states: the plan read is held, then fails with a retry", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await projectIdOf(STAFF, REVISED_PROJECT);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/projects/*/milestones", async (route) => {
    await held;
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "TEMPORARILY_UNAVAILABLE", message: "Synthetic outage.", requestId: "e2e" }),
    });
  });
  await openAs(page, STAFF, timelinePath(projectId));
  const main = timelineMain(page);
  await expect(main).toHaveAttribute("data-timeline-state", "loading");
  await snapshot(page, testInfo, "loading");
  release();
  await expect(main).toHaveAttribute("data-timeline-state", "error", { timeout: 15_000 });
  await expect(main.getByRole("button", { name: "Retry" })).toBeVisible();
  await snapshot(page, testInfo, "error");
  await page.unroute("**/api/v1/projects/*/milestones");
  await main.getByRole("button", { name: "Retry" }).click();
  await expect(main).toHaveAttribute("data-timeline-state", "ready");
  expect(errors.filter((message) => !message.includes("503"))).toEqual([]);
});
