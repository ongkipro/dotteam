import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
  type Request,
  type Route,
  type TestInfo,
} from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_LONG_PROJECT_NAME } from "../../src/lib/dev-seed/seed-dataset";
import { apiPath, createSharingFixture, createSharingProject, projectVersion, send } from "./client-sharing-fixture";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { SEED_E2E_PERSONAS, SEED_PROJECT_NAMES, seedProjectNamesVisibleTo } from "./helpers/seed-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-044: UI-02 Project Directory (`/app/projects`) with the seeded owner,
// Director and Staff personas: search, URL filters across refresh and Back,
// the peek and its focus return, "New project" (field errors, 400/403/409/422,
// one Idempotency-Key per open form, success), role differences and the
// loading, empty, error and denied states; archived projects behind `Include
// archived` (TASK-104). `gate:project-directory-ui` gates the snapshots this
// suite writes to `design/compare/ui-gate/project-directory-ui`.

const GATE_GROUP = "project-directory-ui";
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

const PROJECTS_PATH = "/api/v1/projects";
const PAGE_SIZE = 25;
/** TASK-092: Health and Next milestone join the row; the Updated instant moved to the peek (Lane 2). */
const COLUMNS = ["Name", "Lifecycle", "Health", "Owner", "Teams", "Next milestone", "Target date"];
const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;
const STAFF_DELIVERY = SEED_E2E_PERSONAS.staffDelivery;
/** `formatWibInstant` output, e.g. `Jan 11, 2027, 09:30 WIB` (`src/app/lib/format.ts`). */
const WIB_INSTANT_TEXT = /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/;

/**
 * With `PROJECT_DIRECTORY_EVIDENCE_DIR` set (e.g. `docs/evidence/task-092`), the TASK-092 states also
 * write narrow and wide PNGs there; an ordinary run writes none.
 */
const EVIDENCE_DIR = process.env.PROJECT_DIRECTORY_EVIDENCE_DIR;
const EVIDENCE_STATES: ReadonlySet<string> = new Set(["list-owner", "peek-owner", "health-filter", "health-filter-sheet"]);
/** TASK-104 evidence directory: only its `archived-*` states are written there. */
const ARCHIVED_EVIDENCE_DIR = process.env.CLIENT_SHARING_EVIDENCE_DIR;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  if (ARCHIVED_EVIDENCE_DIR) await mkdir(ARCHIVED_EVIDENCE_DIR, { recursive: true });
});

async function openAs(page: Page, persona: Persona, appPath: string, viewport: Viewport): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(appPath);
  await expect(page.locator("main[data-route-id='/app/projects/']")).toBeVisible();
}

function listState(page: Page): Locator {
  return page.locator("section[data-directory-state]");
}

function tableNames(page: Page): Locator {
  return page.locator("[data-slot=data-table] tbody [data-peek-trigger]");
}

function cardNames(page: Page): Locator {
  return page.getByRole("list", { name: "Projects" }).locator("[data-peek-trigger] > span:first-child");
}

function searchBox(page: Page): Locator {
  return page.getByRole("searchbox", { name: "Search projects by name" });
}

function chip(page: Page, field: string): Locator {
  return page.locator(`[data-filter-chip="${field}"]`);
}

function newProjectButton(page: Page): Locator {
  return page.getByRole("button", { name: "New project" });
}

function createDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "New project" });
}

async function expectListed(page: Page, names: readonly string[]): Promise<void> {
  await expect(listState(page)).toHaveAttribute("data-directory-state", "list");
  await expect(tableNames(page)).toHaveCount(names.length);
  expect((await tableNames(page).allInnerTexts()).toSorted()).toEqual([...names].toSorted());
}

async function chooseFilter(page: Page, field: string, option: string): Promise<void> {
  await chip(page, field).click();
  await page.getByRole("menuitemradio", { name: option, exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

function searchOf(page: Page): URLSearchParams {
  return new URL(page.url()).searchParams;
}

/** No sideways page scroll. */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/**
 * No table cell overflows its box and no element inside a cell crosses its
 * edges (TASK-092: Health and Next milestone must not crowd the row).
 * Elements of 1 px or less (screen-reader text) are skipped.
 */
async function expectRowCellsFit(page: Page, context: string): Promise<void> {
  const problems = await page.locator("[data-slot=data-table] tbody").evaluate((tbody) => {
    const found: string[] = [];
    for (const cell of tbody.querySelectorAll("td")) {
      const box = cell.getBoundingClientRect();
      if (cell.scrollWidth > cell.clientWidth) found.push(`overflow: ${cell.textContent ?? ""}`);
      for (const element of cell.querySelectorAll("*")) {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1) continue;
        if (rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.top < box.top - 0.5 || rect.bottom > box.bottom + 0.5) {
          found.push(`outside its cell: ${element.textContent ?? ""}`);
        }
      }
    }
    return found;
  });
  expect(problems, context).toEqual([]);
}

interface DirectoryApiRow {
  id: string;
  name: string;
  health: { basis: string; effective: string | null; computed: { label: string } | null; override: { health: string } | null };
  nextMilestone: { name: string; targetDate: string } | null;
}

/** Every row of `GET /api/v1/projects?<query>` for the reader, following `nextCursor`. */
async function listAllRows(api: APIRequestContext, query: string): Promise<DirectoryApiRow[]> {
  const rows: DirectoryApiRow[] = [];
  let cursor: string | null = null;
  do {
    const url: string = `${PROJECTS_PATH}?${query ? `${query}&` : ""}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await api.get(url);
    expect(response.status(), url).toBe(200);
    const body = (await response.json()) as { items: DirectoryApiRow[]; nextCursor: string | null };
    rows.push(...body.items);
    cursor = body.nextCursor;
  } while (cursor !== null);
  return rows;
}

/** The kit badge's `data-health` for an API health view (`closed` when completed or canceled). */
function shownHealthState(health: DirectoryApiRow["health"]): string {
  return health.basis === "closed" || health.effective === null || health.computed === null ? "closed" : health.effective;
}

/** Each rendered row's health and next milestone equal that row in the reader's API answer. */
async function expectRowsMatchApi(page: Page, rowsSelector: string, api: readonly DirectoryApiRow[]): Promise<number> {
  const byId = new Map(api.map((row) => [row.id, row]));
  const rows = page.locator(rowsSelector);
  const count = await rows.count();
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    const id = (await row.getAttribute("data-row-id"))!;
    const expected = byId.get(id);
    expect(expected, `row ${id} is in the API answer`).toBeDefined();
    await expect(row.locator("[data-slot=project-health]"), expected!.name).toHaveAttribute("data-health", shownHealthState(expected!.health));
    if (expected!.health.override !== null) {
      await expect(row.locator("[data-slot=health-override]"), expected!.name).toHaveText(
        new RegExp(`\\(computed: ${expected!.health.computed!.label}\\)$`),
      );
    }
    const milestone = row.locator("[data-slot=next-milestone]");
    if (expected!.nextMilestone === null) {
      await expect(milestone, expected!.name).toHaveAttribute("data-next-milestone", "none");
    } else {
      await expect(milestone, expected!.name).toContainText(expected!.nextMilestone.name);
      await expect(milestone.locator("time"), expected!.name).toHaveAttribute("datetime", expected!.nextMilestone.targetDate);
    }
  }
  return count;
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Infinite animations (the loading skeleton's pulse) never finish.
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/** Saves `<name>-<width>.html` gate snapshots and screenshots of the current page at each viewport. */
async function snapshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  viewports: readonly Viewport[] = GATE_VIEWPORTS,
): Promise<void> {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
    if (EVIDENCE_DIR && EVIDENCE_STATES.has(name) && viewport.width !== DESKTOP.width) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `project-directory-${name}-${viewport.width}.png`), fullPage: true });
    }
    if (ARCHIVED_EVIDENCE_DIR && name.startsWith("archived-")) {
      await page.screenshot({ path: path.join(ARCHIVED_EVIDENCE_DIR, `project-directory-${name}-${viewport.width}.png`) });
    }
  }
}

function isListRequest(request: Request): boolean {
  return request.method() === "GET" && new URL(request.url()).pathname === PROJECTS_PATH;
}

function isCreateRequest(request: Request): boolean {
  return request.method() === "POST" && new URL(request.url()).pathname === PROJECTS_PATH;
}

/** A Worker-shaped error envelope (`apiErrorBodySchema`). */
function errorEnvelope(
  status: number,
  error: string,
  message: string,
  extra: { fieldErrors?: Record<string, string[]>; reason?: string } = {},
) {
  return {
    status,
    contentType: "application/json",
    headers: { "X-Request-Id": "synthetic-request-044" },
    body: JSON.stringify({ ok: false, error, message, requestId: "synthetic-request-044", ...extra }),
  };
}

/** Answers the next create with `response` and records its Idempotency-Key. */
async function answerNextCreate(page: Page, response: ReturnType<typeof errorEnvelope>): Promise<() => string> {
  let key = "";
  await page.route(
    (url) => url.pathname === PROJECTS_PATH,
    async (route: Route) => {
      if (!isCreateRequest(route.request())) return route.fallback();
      key = route.request().headers()["idempotency-key"] ?? "";
      await route.fulfill(response);
    },
    { times: 1 },
  );
  return () => key;
}

/** Follows Load more to the last page; other suites add projects, so the number of pages varies. At least one more page must exist. */
async function loadEveryPage(page: Page, names: Locator): Promise<void> {
  const loadMore = page.getByRole("button", { name: "Load more" });
  await expect(loadMore).toBeVisible();
  while ((await loadMore.count()) > 0) {
    const before = await names.count();
    await loadMore.click();
    await expect.poll(() => names.count()).toBeGreaterThan(before);
    await expect(page.getByRole("button", { name: "Loading more…" })).toHaveCount(0);
  }
}

test("owner at 1366 px: the white table, Load more by cursor, a truncated long name with tooltip, search and URL filters across refresh", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/projects", DESKTOP);

  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await expect(newProjectButton(page)).toBeVisible();
  const table = page.getByRole("table", { name: "Projects" });
  await expect(table.getByRole("columnheader")).toHaveText(COLUMNS);
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);
  const geometry = await page.evaluate(() => {
    const head = document.querySelector("[data-slot=table-head]")!;
    const cell = document.querySelector("[data-slot=table-cell]")!;
    const container = document.querySelector("[data-slot=data-table]")!;
    return {
      headHeight: head.getBoundingClientRect().height,
      cellFont: getComputedStyle(cell).fontSize,
      tableBackground: getComputedStyle(container).backgroundColor,
      dateNumerals: getComputedStyle(document.querySelector("[data-slot=table-cell] time")!).fontVariantNumeric,
    };
  });
  expect(geometry).toEqual({
    headHeight: 40,
    cellFont: "14px",
    tableBackground: "rgb(255, 255, 255)",
    dateNumerals: "tabular-nums",
  });
  // Lifecycle is text; no KPI strip or chart.
  await expect(table.locator("tbody tr").first().locator("td").nth(1)).toHaveText(/^(Draft|Active|On hold|Completed|Canceled)$/);
  // Health and Next milestone stay inside their cells wherever the table shows (TASK-092).
  for (const width of [1024, 1100, DESKTOP.width, WIDE.width]) {
    await page.setViewportSize({ width, height: 800 });
    await expectRowCellsFit(page, `${width} px`);
  }
  await page.setViewportSize(DESKTOP);
  await expect(page.locator("svg[role=img], canvas, [data-slot=chart]")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await snapshot(page, testInfo, "list-owner");
  await page.setViewportSize(DESKTOP);

  // Load more follows the cursor until every visible project is listed.
  await loadEveryPage(page, tableNames(page));
  const allNames = await tableNames(page).allInnerTexts();
  expect(allNames.length).toBeGreaterThanOrEqual(SEED_PROJECT_NAMES.length);
  expect(allNames).toEqual(expect.arrayContaining([...SEED_PROJECT_NAMES]));
  expect(new Set(allNames).size).toBe(allNames.length);

  // A long name is cut at two lines in the table, keeps its full text as the name, and shows it as a tooltip.
  const longName = page.getByRole("button", { name: SEED_LONG_PROJECT_NAME, exact: true });
  expect(
    await longName.evaluate(
      (button) => button.scrollHeight > button.clientHeight + 1 || button.scrollWidth > button.clientWidth + 1,
    ),
  ).toBe(true);
  await longName.hover();
  await expect(page.getByRole("tooltip")).toHaveText(SEED_LONG_PROJECT_NAME);
  await page.mouse.move(0, 0);
  // A short name gets no tooltip.
  await page.getByRole("button", { name: "Payment Gateway Upgrade", exact: true }).hover();
  await page.waitForTimeout(300);
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  // Search writes `q` to the URL and survives a reload.
  await searchBox(page).fill("payment");
  await expect.poll(() => searchOf(page).get("q")).toBe("payment");
  await expectListed(page, ["Payment Gateway Upgrade"]);
  await page.reload();
  await expect(searchBox(page)).toHaveValue("payment");
  await expectListed(page, ["Payment Gateway Upgrade"]);

  // Filter chips write the URL too; filters combine with the search.
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect.poll(() => page.url()).toBe(`${E2E_ORIGIN}/app/projects`);
  await expect(searchBox(page)).toHaveValue("");
  await chooseFilter(page, "Team", "Engineering");
  await expect(chip(page, "Team")).toHaveText("Team: Engineering");
  expect(searchOf(page).get("teamId")).toBeTruthy();
  await expectListed(page, seedProjectNamesVisibleTo("staffEngineering"));
  await chooseFilter(page, "Ownership", "Needs owner");
  expect(searchOf(page).get("needsOwner")).toBe("true");
  await expect(listState(page)).toHaveAttribute("data-directory-state", "filtered-empty");
  await expect(listState(page)).toContainText("No projects match these filters");
  // One Reset filters on the page: the empty state's (TASK-059).
  await expect(page.getByRole("button", { name: "Reset filters" })).toHaveCount(1);
  await expect(listState(page).getByRole("button", { name: "Reset filters" })).toBeVisible();
  await snapshot(page, testInfo, "filtered-empty");
  await page.setViewportSize(DESKTOP);
  await page.reload();
  await expect(chip(page, "Team")).toHaveText("Team: Engineering");
  await expect(chip(page, "Ownership")).toHaveText("Ownership: Needs owner");
  await expect(listState(page)).toHaveAttribute("data-directory-state", "filtered-empty");
  await listState(page).getByRole("button", { name: "Reset filters" }).click();
  await expect.poll(() => page.url()).toBe(`${E2E_ORIGIN}/app/projects`);
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);

  await chooseFilter(page, "Ownership", "Needs owner");
  await expectListed(page, ["Warehouse Safety Review"]);
  await expect(page.locator("[data-slot=data-table] tbody")).toContainText("Needs owner");
  await chooseFilter(page, "Ownership", "Any ownership");
  await chooseFilter(page, "Lifecycle", "Active");
  expect(searchOf(page).get("lifecycle")).toBe("active");
  // Seed v3 (TASK-085) adds Active coordination projects; the filter lists only those.
  await expect(listState(page)).toHaveAttribute("data-directory-state", "list");
  await expect(page.locator("[data-slot=data-table] tbody")).toContainText("Active");
  await expect(page.locator("[data-slot=data-table] tbody")).not.toContainText(/Draft|On hold/);

  // A hand-edited invalid filter falls back to "no filter".
  await page.goto("/app/projects?lifecycle=archived&needsOwner=maybe");
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);
  await expect(chip(page, "Lifecycle")).toHaveText("Lifecycle: Any");
  expect(errors).toEqual([]);
});

test("the peek keeps list context, returns focus to its row, and Back from /app/projects/<id> restores search and filters", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/projects", DESKTOP);
  await searchBox(page).fill("platform");
  await expect.poll(() => searchOf(page).get("q")).toBe("platform");
  await chooseFilter(page, "Team", "Delivery");
  await expectListed(page, ["Shared Delivery Platform"]);
  const filteredUrl = page.url();

  // Keyboard: Enter on the row's name opens the peek; Escape closes it and focus returns.
  const nameButton = page.getByRole("button", { name: "Shared Delivery Platform", exact: true });
  await nameButton.focus();
  await page.keyboard.press("Enter");
  const peek = page.getByRole("dialog", { name: "Shared Delivery Platform" });
  await expect(peek).toBeVisible();
  await expect(peek).toContainText("Dara Delivery Director");
  await expect(peek).toContainText("Delivery, Engineering");
  // `ui.format` dates (TASK-059): the same `en` medium style as every Batch 01 screen.
  await expect(peek).toContainText("Jan 11, 2027");
  await expect(peek).toContainText("Apr 30, 2027");
  await expect(peek.locator("time").last()).toHaveText(WIB_INSTANT_TEXT);
  await expect(peek).toContainText("Synthetic brief for Shared Delivery Platform.");
  await expect(peek.getByRole("link", { name: "Open project" })).toBeVisible();
  expect((await peek.boundingBox())!.x).toBeGreaterThan(DESKTOP.width / 2);
  await expect(page.locator("[data-slot=data-table] tbody tr[data-state=selected]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(peek).toHaveCount(0);
  await expect(nameButton).toBeFocused();
  expect(page.url()).toBe(filteredUrl);

  // Pointer: a click anywhere on the row opens it; the close button returns focus to the row's name.
  await page.locator("[data-slot=data-table] tbody tr").first().locator("td").nth(1).click();
  await expect(peek).toBeVisible();
  await peek.getByRole("button", { name: "Close" }).click();
  await expect(peek).toHaveCount(0);
  await expect(nameButton).toBeFocused();

  await nameButton.click();
  await expect(peek).toBeVisible();
  await snapshot(page, testInfo, "peek-owner", [DESKTOP, WIDE]);
  await page.setViewportSize(DESKTOP);

  // Open project, then Back: the directory comes back with the same search and filters.
  await peek.getByRole("link", { name: "Open project" }).click();
  await page.waitForURL((url) => /^\/app\/projects\/[^/]+$/.test(url.pathname));
  // Let the project page render before Back, or the peek is still open on return.
  await expect(page.locator("main[data-route-id='/app/projects/$projectId']")).toHaveAttribute("data-project-state", "ready");
  await page.goBack();
  await page.waitForURL(filteredUrl);
  await expect(searchBox(page)).toHaveValue("platform");
  await expect(chip(page, "Team")).toHaveText("Team: Delivery");
  await expectListed(page, ["Shared Delivery Platform"]);

  // 390 px: the same project as a card; the peek fills the screen.
  await page.setViewportSize(MOBILE);
  await expect(cardNames(page)).toHaveText(["Shared Delivery Platform"]);
  const card = page.getByRole("list", { name: "Projects" }).locator("[data-peek-trigger]");
  await card.click();
  await expect(peek).toBeVisible();
  expect((await peek.boundingBox())!.width).toBe(MOBILE.width);
  await snapshot(page, testInfo, "peek-owner", [MOBILE]);
  await page.keyboard.press("Escape");
  await expect(card).toBeFocused();
  expect(errors).toEqual([]);
});

test("a Director creates a blank project: inline field errors, 422/409/403/400 recovery, one Idempotency-Key per open form, then the project opens", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, DIRECTOR, "/app/projects", DESKTOP);
  await expectListed(page, seedProjectNamesVisibleTo("directorDelivery"));
  let creates = 0;
  page.on("request", (request) => {
    if (isCreateRequest(request)) creates += 1;
  });

  await newProjectButton(page).click();
  const dialog = createDialog(page);
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
  // Teams limited to the Director's own; the only one starts chosen; the Director is the default owner.
  await expect(dialog.getByRole("checkbox")).toHaveCount(1);
  await expect(dialog.getByRole("checkbox", { name: "Delivery" })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: "Accountable owner" })).toHaveText(
    `${DIRECTOR.name} · Director (you)`,
  );
  // Owner approval is the owner's choice only.
  await expect(dialog.getByRole("checkbox", { name: /owner approval/ })).toHaveCount(0);

  // Shared-schema errors show inline, before any request.
  const name = dialog.getByRole("textbox", { name: "Name" });
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByText("Enter a project name.")).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  const projectName = `Directory Create ${randomUUID().slice(0, 8)}`;
  await name.fill(projectName);
  await dialog.getByLabel("Start date").fill("2027-05-10");
  await dialog.getByLabel("Target date").fill("2027-05-01");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByText("The target date cannot be before the start date.")).toBeVisible();
  expect(creates).toBe(0);
  await snapshot(page, testInfo, "create-errors");
  await page.setViewportSize(DESKTOP);
  await dialog.getByLabel("Target date").fill("2027-06-30");

  // 422 from the Worker: the field message lands under its field; entries are kept.
  const ownerMessage = "The accountable owner must belong to a team participating in the project.";
  const firstKey = await answerNextCreate(
    page,
    errorEnvelope(422, "VALIDATION_FAILED", "Check the highlighted fields.", {
      fieldErrors: { ownerUserId: [ownerMessage] },
    }),
  );
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByText(ownerMessage)).toBeVisible();
  await expect(name).toHaveValue(projectName);
  expect(firstKey()).toMatch(/^web-project-create:[0-9a-f-]{36}$/);

  // 409: the same open form resent its key; the recovery starts a new submission.
  const conflictKey = await answerNextCreate(
    page,
    errorEnvelope(409, "IDEMPOTENCY_CONFLICT", "This request conflicts with an earlier one.", {
      reason: "PAYLOAD_MISMATCH",
    }),
  );
  await dialog.getByRole("button", { name: "Create project" }).click();
  const conflict = dialog.locator("[data-create-alert=conflict]");
  await expect(conflict).toContainText("This form was already submitted.");
  expect(conflictKey()).toBe(firstKey());
  await conflict.getByRole("button", { name: "Submit as a new project" }).click();
  await expect(conflict).toHaveCount(0);

  // 403: explained, entries kept; the new submission carries a new key.
  const forbiddenKey = await answerNextCreate(
    page,
    errorEnvelope(403, "FORBIDDEN", "You do not have access to this action."),
  );
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.locator("[data-create-alert=forbidden]")).toContainText("You cannot create this project.");
  expect(forbiddenKey()).not.toBe(firstKey());
  await expect(name).toHaveValue(projectName);

  // 400 (non-envelope bad request): explained honestly, entries kept, same key reused.
  const badRequestKey = await answerNextCreate(page, {
    status: 400,
    contentType: "text/plain",
    headers: { "X-Request-Id": "synthetic-request-044" },
    body: "Bad Request",
  });
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.locator("[data-create-alert=failed]")).toContainText(
    "The request was not accepted. Check the form, then try again.",
  );
  expect(badRequestKey()).toBe(forbiddenKey());
  await expect(name).toHaveValue(projectName);

  // The real create reuses that key, then opens the new project.
  const created = page.waitForResponse((response) => isCreateRequest(response.request()));
  await dialog.getByRole("button", { name: "Create project" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().headers()["idempotency-key"]).toBe(forbiddenKey());
  const body = (await response.json()) as { project: { id: string; lifecycle: string; teams: { name: string }[] } };
  expect(body.project.lifecycle).toBe("draft");
  expect(body.project.teams.map((team) => team.name)).toEqual(["Delivery"]);
  await page.waitForURL(`${E2E_ORIGIN}/app/projects/${body.project.id}`);
  await expect(page.locator("[data-sonner-toast]")).toContainText(`Project created: ${projectName}`);

  // The invalidated list shows it first (newest update).
  await page.goBack();
  await page.waitForURL(`${E2E_ORIGIN}/app/projects`);
  await expect(tableNames(page).first()).toHaveText(projectName);

  // A newly opened form is a new submission: a new key, an empty form.
  await newProjectButton(page).click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Second attempt");
  const reopenedKey = await answerNextCreate(page, errorEnvelope(503, "TEMPORARILY_UNAVAILABLE", "Try again shortly."));
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.locator("[data-create-alert=failed]")).toContainText("Your entries are kept.");
  expect(reopenedKey()).not.toBe(forbiddenKey());
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(newProjectButton(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test("Staff get no create button and see only their teams' projects; Ops Staff see no Delivery row; a member with no team sees the first-run state", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, STAFF_OPS, "/app/projects", DESKTOP);
  const opsNames = seedProjectNamesVisibleTo("staffOps");
  await expectListed(page, opsNames);
  const deliveryNames = seedProjectNamesVisibleTo("staffDelivery");
  for (const deliveryName of deliveryNames) {
    expect(opsNames).not.toContain(deliveryName);
  }
  await expect(page.getByRole("table", { name: "Projects" })).not.toContainText("Delivery");
  await expect(newProjectButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  await snapshot(page, testInfo, "list-staff");
  await page.setViewportSize(MOBILE);
  await expect(cardNames(page)).toHaveCount(opsNames.length);
  await expect(newProjectButton(page)).toHaveCount(0);

  // Delivery Staff: the Delivery projects, still no create button.
  await page.context().clearCookies();
  await openAs(page, STAFF_DELIVERY, "/app/projects", DESKTOP);
  // Seeded Delivery projects plus any a Director created earlier in this run.
  await expect(listState(page)).toHaveAttribute("data-directory-state", "list");
  await expect(tableNames(page).first()).toBeVisible();
  const deliveryListed = await tableNames(page).allInnerTexts();
  expect(deliveryListed).toEqual(expect.arrayContaining(deliveryNames));
  expect(deliveryListed.filter((listed) => !deliveryNames.includes(listed) && !listed.startsWith("Directory Create "))).toEqual([]);
  await expect(newProjectButton(page)).toHaveCount(0);

  // An invited Staff member in no team: the first-run empty state, no create action.
  await page.context().clearCookies();
  const newcomer = await createInvitedMember("staff");
  await openAs(page, newcomer, "/app/projects", DESKTOP);
  await expect(listState(page)).toHaveAttribute("data-directory-state", "first-run-empty");
  await expect(listState(page)).toContainText("No projects yet");
  await expect(listState(page)).toContainText("once the owner, a Director or a CTO creates them");
  await expect(newProjectButton(page)).toHaveCount(0);
  await snapshot(page, testInfo, "first-run-empty");
  expect(errors).toEqual([]);
});

test("loading, error with retry and denied states render at runtime", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);

  // Loading: the list request is held; a neutral skeleton, no fabricated rows.
  const held = await holdNextRequest(page, PROJECTS_PATH);
  await page.goto("/app/projects");
  await held.arrived;
  await expect(listState(page)).toHaveAttribute("data-directory-state", "loading");
  await expect(listState(page).locator("[data-slot=data-state][data-status=loading]")).toBeVisible();
  await expect(tableNames(page)).toHaveCount(0);
  await snapshot(page, testInfo, "loading");
  await page.setViewportSize(DESKTOP);
  await held.release();
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);

  // Error: the Worker keeps failing; after the query's retries, an error with a user-started Retry.
  const failList = async (route: Route) =>
    isListRequest(route.request())
      ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE", "The service is temporarily unavailable."))
      : route.fallback();
  const projectsUrl = (url: URL) => url.pathname === PROJECTS_PATH;
  await page.route(projectsUrl, failList);
  await page.reload();
  await expect(listState(page)).toHaveAttribute("data-directory-state", "error", { timeout: 20_000 });
  await expect(listState(page)).toContainText("Projects could not be loaded.");
  await snapshot(page, testInfo, "error");
  await page.setViewportSize(DESKTOP);
  await page.unroute(projectsUrl, failList);
  await listState(page).getByRole("button", { name: "Retry" }).click();
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);

  // Denied: a 403 is a neutral refusal that names no project.
  await page.route(
    projectsUrl,
    (route) =>
      isListRequest(route.request())
        ? route.fulfill(errorEnvelope(403, "FORBIDDEN", "You do not have access to this action."))
        : route.fallback(),
  );
  await page.reload();
  await expect(listState(page)).toHaveAttribute("data-directory-state", "denied");
  await expect(listState(page)).toContainText("You do not have access to projects.");
  await expect(listState(page)).toContainText("If you need access, ask the workspace owner.");
  await expect(tableNames(page)).toHaveCount(0);
  // No toolbar above a denied state (TASK-059): no search, filters or New project.
  await expect(searchBox(page)).toHaveCount(0);
  await expect(page.locator("[data-filter-chip]")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Filter projects" })).toHaveCount(0);
  await expect(newProjectButton(page)).toHaveCount(0);
  await snapshot(page, testInfo, "denied");
  await page.setViewportSize(MOBILE);
  await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0);
  await expect(searchBox(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("390 px: wrapping cards, the filter sheet with removable chips, a full-screen create dialog and no sideways scroll", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, OWNER_PERSONA, "/app/projects", MOBILE);

  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(cardNames(page)).toHaveCount(PAGE_SIZE);
  await expectNoHorizontalOverflow(page);
  await loadEveryPage(page, cardNames(page));
  const longCard = cardNames(page).filter({ hasText: SEED_LONG_PROJECT_NAME });
  await expect(longCard).toHaveText(SEED_LONG_PROJECT_NAME);
  // The long name wraps onto several lines instead of overflowing.
  expect(await longCard.evaluate((span) => span.getClientRects().length > 1 || span.getBoundingClientRect().height > 30)).toBe(true);
  await expectNoHorizontalOverflow(page);
  for (const target of [page.getByRole("button", { name: /^Filters/ }), newProjectButton(page), searchBox(page)]) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  // The filter sheet applies right away; applied filters become removable chips.
  await page.getByRole("button", { name: /^Filters/ }).click();
  const sheet = page.getByRole("dialog", { name: "Filter projects" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("radio", { name: "Needs owner" }).check();
  await expect.poll(() => searchOf(page).get("needsOwner")).toBe("true");
  await snapshot(page, testInfo, "filter-sheet", [MOBILE]);
  await sheet.getByRole("button", { name: "Show projects" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Filters/ })).toBeFocused();
  await expect(page.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await expect(cardNames(page)).toHaveText(["Warehouse Safety Review"]);
  const removeChip = page.getByRole("button", { name: "Remove filter Ownership: Needs owner" });
  await removeChip.click();
  await expect.poll(() => searchOf(page).has("needsOwner")).toBe(false);
  // The unfiltered list comes back with every page loaded so far.
  await expect.poll(() => cardNames(page).count()).toBeGreaterThan(PAGE_SIZE);

  // New project fills the screen.
  await newProjectButton(page).click();
  const dialog = createDialog(page);
  await expect(dialog).toBeVisible();
  expect(await dialog.boundingBox()).toEqual({ x: 0, y: 0, width: MOBILE.width, height: MOBILE.height });
  // The owner may attach every team and decide on owner approval.
  await expect(dialog.getByRole("checkbox", { name: /owner approval/ })).toBeVisible();
  for (const teamName of ["Delivery", "Engineering", "Ops"]) {
    await expect(dialog.getByRole("checkbox", { name: teamName, exact: true })).toBeVisible();
  }
  await snapshot(page, testInfo, "create-owner", [MOBILE]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("TASK-092: Health and Next milestone equal the reader's list API without crowding the row at 1366 and 1536 px; the Health filter lists the API's rows; cards carry both at 390 px", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const api = await openPersonaApi(OWNER_PERSONA);
  await openAs(page, OWNER_PERSONA, "/app/projects", DESKTOP);
  const table = page.getByRole("table", { name: "Projects" });
  await expect(table.getByRole("columnheader")).toHaveText(COLUMNS);
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);
  // Load every page, then compare each row with the same reader's API answer at this moment.
  await loadEveryPage(page, tableNames(page));
  const all = await listAllRows(api, "");
  const compared = await expectRowsMatchApi(page, "[data-slot=data-table] tbody tr[data-row-id]", all);
  expect(compared).toBe(await tableNames(page).count());
  // The seed carries every health state, an override and an upcoming milestone (seed v3).
  for (const state of ["on_track", "at_risk", "off_track", "unknown"]) {
    await expect(table.locator(`[data-slot=project-health][data-health=${state}]`).first(), state).toBeVisible();
  }
  await expect(table.locator("[data-slot=project-health][data-override]").first()).toBeVisible();
  // A row keeps the base health under an override; the override reason and expiry live in the peek.
  const overridden = table.locator("[data-slot=project-health][data-override]").first();
  await expect(overridden.locator("[data-slot=health-override]")).toBeVisible();
  await expect(overridden.locator("[data-slot=health-override]")).toHaveText(/^Manual override by .+ \(computed: .+\)$/);
  await expect(overridden.locator("[data-slot=health-override-reason]")).toBeHidden();
  await expect(table.locator("[data-slot=next-milestone-name]").first()).toBeVisible();
  for (const viewport of [DESKTOP, WIDE]) {
    await page.setViewportSize(viewport);
    await expectRowCellsFit(page, `${viewport.width} px, every page`);
  }
  // A cut milestone name keeps its full text as the title.
  const milestoneName = table.locator("[data-slot=next-milestone-name]").first();
  await expect(milestoneName).toHaveAttribute("title", (await milestoneName.textContent())!);
  await expectNoHorizontalOverflow(page);

  // Health filter: `health` in the URL, exactly the API's rows for that health, kept across a reload.
  await page.goto("/app/projects");
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);
  await chooseFilter(page, "Health", "At risk");
  await expect(chip(page, "Health")).toHaveText("Health: At risk");
  await expect.poll(() => searchOf(page).get("health")).toBe("at_risk");
  const atRisk = await listAllRows(api, "health=at_risk");
  expect(atRisk.length).toBeGreaterThan(0);
  await expectListed(
    page,
    atRisk.map((row) => row.name),
  );
  await expect(table.locator("[data-slot=project-health]:not([data-health=at_risk])")).toHaveCount(0);
  await expectRowsMatchApi(page, "[data-slot=data-table] tbody tr[data-row-id]", atRisk);
  await snapshot(page, testInfo, "health-filter");
  await page.setViewportSize(DESKTOP);
  await page.goto("/app/projects?health=off_track");
  await expect(chip(page, "Health")).toHaveText("Health: Off track");
  const offTrack = await listAllRows(api, "health=off_track");
  await expectListed(
    page,
    offTrack.map((row) => row.name),
  );
  // The menu says why a closed project never matches.
  await chip(page, "Health").click();
  await expect(page.getByRole("menu")).toContainText("Completed and canceled projects have no live health.");
  await page.keyboard.press("Escape");

  // 390 px: each card carries its health and next milestone; nothing scrolls sideways.
  await page.goto("/app/projects?health=at_risk");
  await page.setViewportSize(MOBILE);
  await expect(cardNames(page)).toHaveCount(atRisk.length);
  await expect(page.getByRole("list", { name: "Projects" }).locator("li [data-slot=project-health]")).toHaveCount(atRisk.length);
  await expectRowsMatchApi(page, "ul[aria-label=Projects] > li[data-row-id]", atRisk);
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: /^Filters/ }).click();
  const sheet = page.getByRole("dialog", { name: "Filter projects" });
  await expect(sheet.getByRole("radio", { name: "At risk" })).toBeChecked();
  await snapshot(page, testInfo, "health-filter-sheet", [MOBILE]);
  await page.keyboard.press("Escape");
  await api.dispose();
  expect(errors).toEqual([]);
});

test("TASK-104: an archived project shows only with Include archived, marked in rows, cards and the peek, and the total follows", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createSharingFixture();
  const { owner } = fixture;
  const project = await createSharingProject(fixture, { published: false, closed: true });
  await send(owner, "POST", apiPath(project.id, "/archive"), { expectedVersion: await projectVersion(owner, project.id) });
  const totalOf = async (query: string) => {
    const response = await owner.get(`${PROJECTS_PATH}/summary${query}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { summary: { total: number } }).summary.total;
  };
  const without = await totalOf("");
  const withArchived = await totalOf("?archived=include");
  expect(withArchived).toBeGreaterThan(without);

  await openAs(page, OWNER_PERSONA, "/app/projects", DESKTOP);
  const total = page.locator("[data-slot=project-total]");
  const toggle = page.getByRole("checkbox", { name: "Include archived" });
  const archivedRow = page.locator(`[data-row-id="${project.id}"]`);
  await expect(tableNames(page)).toHaveCount(PAGE_SIZE);
  await expect(toggle).not.toBeChecked();
  await expect(total).toHaveText(`${without} projects`);
  await expect(archivedRow).toHaveCount(0);
  await snapshot(page, testInfo, "archived-hidden");
  await page.setViewportSize(DESKTOP);

  await toggle.check();
  await expect.poll(() => searchOf(page).get("archived")).toBe("include");
  await expect(archivedRow.locator("[data-slot=archived-badge]")).toHaveText("Archived");
  await expect(total).toHaveText(`${withArchived} projects, archived included`);
  await expectRowCellsFit(page, "archived row");
  await snapshot(page, testInfo, "archived-included");
  await page.setViewportSize(DESKTOP);
  // The URL carries it: a reload keeps it, and another filter combines with it.
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(archivedRow).toBeVisible();
  await chooseFilter(page, "Lifecycle", "Canceled");
  await expect(archivedRow).toBeVisible();
  await expect(total).toHaveCount(0);
  await archivedRow.getByRole("button").click();
  await expect(page.getByRole("dialog", { name: project.name }).locator("[data-slot=archived-badge]")).toHaveText("Archived");
  await page.keyboard.press("Escape");
  await toggle.uncheck();
  await expect.poll(() => searchOf(page).has("archived")).toBe(false);
  await expect(archivedRow).toHaveCount(0);

  await page.goto("/app/projects?archived=include");
  await page.setViewportSize(MOBILE);
  await expect(archivedRow.locator("[data-slot=archived-badge]")).toHaveText("Archived");
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "Filters (1)" }).click();
  const sheet = page.getByRole("dialog", { name: "Filter projects" });
  await expect(sheet.getByRole("checkbox", { name: "Include archived" })).toBeChecked();
  await sheet.getByRole("checkbox", { name: "Include archived" }).scrollIntoViewIfNeeded();
  await snapshot(page, testInfo, "archived-sheet", [MOBILE]);
  await sheet.getByRole("button", { name: "Show projects" }).click();
  await page.getByRole("button", { name: "Remove filter Archived: Included" }).click();
  await expect(archivedRow).toHaveCount(0);
  await owner.dispose();
  expect(errors).toEqual([]);
});
