import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
  type Route,
  type TestInfo,
} from "@playwright/test";
import { SEED_E2E_PERSONAS, seedProjectNamesVisibleTo } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-045: UI-01 Workspace Overview (`/app`) with the seeded owner, Director
// and Staff personas (TASK-041). Every expected number is read from the
// persona's own project API in the same test (other suites in the run create
// projects), by walking the list for the count's filter, so a count is proved
// equal to the rows that filter lists. `gate:workspace-overview` gates the
// snapshots this suite writes to `design/compare/ui-gate/workspace-overview`.
// TASK-069 adds "My next work" (the first five rows of `/api/v1/me/work`) and
// "Latest updates" (the five newest of `/api/v1/updates`), each proved equal
// to the persona's own API while the counts stay equal to the list API.
// TASK-092 adds "Portfolio health" (the summary's live health counts, each
// proved equal to the UI-02 rows of its `health` drill-down) and "Pending
// handovers" (offered and changes requested on the reader's teams, proved
// equal to the same reader's Team Workspace reads, a lower bound when a read
// is truncated or failed, and never holding back the rest of the Overview).

const GATE_GROUP = "workspace-overview";
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

const PROJECTS_PATH = "/api/v1/projects";
const SUMMARY_PATH = "/api/v1/projects/summary";
const LIST_LIMIT = 5;
const MIN_TOUCH_PX = 44;
/** Retries of a failing query (3, with backoff) end within this time. */
const RETRIES_TIMEOUT = 20_000;
/** A runtime-state test waits for up to three rounds of query retries. */
const STATE_TEST_TIMEOUT = 90_000;

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;
const STAFF_DELIVERY = SEED_E2E_PERSONAS.staffDelivery;

type CountId = "active" | "draft" | "on_hold" | "needs_owner" | "on_track" | "at_risk" | "off_track" | "unknown";

/**
 * Section order (`docs/spec/04` UI-01, TASK-069 `B02-L2-22`): leaders read
 * attention and their review queue before the counts, updates last; Staff
 * read their next work, then their projects before the counts.
 */
const LEADER_SECTIONS = [
  "needs-attention",
  "pending-handovers",
  "my-next-work",
  "portfolio-health",
  "counts",
  "recent",
  "latest-updates",
  "conversations",
];
const STAFF_SECTIONS = ["my-next-work", "your-projects", "portfolio-health", "counts", "pending-handovers", "latest-updates", "conversations"];

/** Each count with the exact UI-02 search its drill-down must carry. */
const COUNTS: readonly { id: CountId; label: string; query: string; search: [string, string][] }[] = [
  { id: "active", label: "Active", query: "lifecycle=active", search: [["lifecycle", "active"]] },
  { id: "draft", label: "Draft", query: "lifecycle=draft", search: [["lifecycle", "draft"]] },
  { id: "on_hold", label: "On hold", query: "lifecycle=on_hold", search: [["lifecycle", "on_hold"]] },
  { id: "needs_owner", label: "Needs owner", query: "needsOwner=true", search: [["needsOwner", "true"]] },
  // Portfolio health (TASK-092): the effective live health of open projects, as UI-02 filters it.
  { id: "on_track", label: "On track", query: "health=on_track", search: [["health", "on_track"]] },
  { id: "at_risk", label: "At risk", query: "health=at_risk", search: [["health", "at_risk"]] },
  { id: "off_track", label: "Off track", query: "health=off_track", search: [["health", "off_track"]] },
  { id: "unknown", label: "Unknown", query: "health=unknown", search: [["health", "unknown"]] },
];

interface ListRow {
  id: string;
  name: string;
}

interface Expected {
  /** Rows the list API returns for each count's filter (every page). */
  counts: Record<CountId, number>;
  /** The newest rows of the unfiltered list, in order. */
  recent: string[];
  total: number;
  needsOwnerNames: string[];
}

/**
 * With `WORKSPACE_OVERVIEW_EVIDENCE_DIR` set (e.g. `docs/evidence/task-092`), the TASK-092 states also
 * write narrow and wide PNGs there; an ordinary run writes none.
 */
const EVIDENCE_DIR = process.env.WORKSPACE_OVERVIEW_EVIDENCE_DIR;
const EVIDENCE_STATES: ReadonlySet<string> = new Set(["leader-owner", "staff-ops", "pending-handovers-owner", "pending-handovers-staff", "pending-partial", "pending-error"]);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

/** Every row of `GET /api/v1/projects?<query>`, following `nextCursor`. */
async function listAll(api: APIRequestContext, query: string): Promise<ListRow[]> {
  const rows: ListRow[] = [];
  let cursor: string | null = null;
  do {
    const page: string = `${PROJECTS_PATH}?${query ? `${query}&` : ""}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const response = await api.get(page);
    expect(response.status(), page).toBe(200);
    const body = (await response.json()) as { items: ListRow[]; nextCursor: string | null };
    rows.push(...body.items);
    cursor = body.nextCursor;
  } while (cursor !== null);
  return rows;
}

/** What `persona` may see, from its own list API (TASK-050 scope). */
async function expectedFor(persona: Persona): Promise<Expected> {
  const api = await openPersonaApi(persona);
  try {
    const counts = {} as Record<CountId, number>;
    for (const count of COUNTS) {
      counts[count.id] = (await listAll(api, count.query)).length;
    }
    const all = await listAll(api, "");
    const needsOwner = await listAll(api, "needsOwner=true");
    return {
      counts,
      recent: all.slice(0, LIST_LIMIT).map((row) => row.name),
      total: all.length,
      needsOwnerNames: needsOwner.map((row) => row.name),
    };
  } finally {
    await api.dispose();
  }
}

function overviewMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/']");
}

function section(page: Page, name: string): Locator {
  return overviewMain(page).locator(`[data-overview-section="${name}"]`);
}

function countLink(page: Page, id: CountId): Locator {
  return overviewMain(page).locator(`[data-overview-count="${id}"]`);
}

function rowNames(list: Locator): Locator {
  return list.locator("[data-slot=overview-project-name]");
}

async function openOverview(page: Page, persona: Persona, viewport: Viewport): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto("/app");
  await expect(overviewMain(page)).toBeVisible();
}

/** The number a count link shows. */
async function shownCount(page: Page, id: CountId): Promise<number> {
  const text = await countLink(page, id).locator("[data-slot=overview-count-value]").innerText();
  const match = /^(\d+)\b/.exec(text.trim());
  if (!match) throw new Error(`count ${id} shows no number: ${text}`);
  return Number(match[1]);
}

async function expectCounts(page: Page, expected: Expected): Promise<void> {
  await expect(section(page, "counts")).toHaveAttribute("data-section-state", "ready");
  await expect(section(page, "portfolio-health")).toHaveAttribute("data-section-state", "ready");
  for (const count of COUNTS) {
    await expect(countLink(page, count.id).locator("[data-slot=overview-count-label]")).toHaveText(count.label);
    expect(await shownCount(page, count.id), count.label).toBe(expected.counts[count.id]);
  }
}

/** `data-overview-section` values in DOM order. */
async function sectionOrder(page: Page): Promise<(string | null)[]> {
  // Shows once the server said that rooms are on (TASK-118).
  await expect(section(page, "conversations")).toBeVisible();
  return overviewMain(page)
    .locator("[data-overview-section]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-overview-section")));
}

/** `formatWibInstant` output, e.g. `Jan 11, 2027, 09:30 WIB` (`src/app/lib/format.ts`, TASK-059). */
const WIB_INSTANT = String.raw`[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB`;

/** The expected `formatWibInstant` text of a UTC instant, computed independently of the app. */
function wibInstantText(instant: string): string {
  const text = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
    timeZone: "Asia/Jakarta",
  }).format(new Date(instant));
  return `${text} WIB`;
}

function isSummaryRequest(url: URL): boolean {
  return url.pathname === SUMMARY_PATH;
}

function isListRequest(url: URL): boolean {
  return url.pathname === PROJECTS_PATH;
}

function unavailable(route: Route) {
  return route.fulfill({
    status: 503,
    contentType: "application/json",
    headers: { "X-Request-Id": "synthetic-request-045" },
    body: JSON.stringify({
      ok: false,
      error: "TEMPORARILY_UNAVAILABLE",
      message: "The service is temporarily unavailable.",
      requestId: "synthetic-request-045",
    }),
  });
}

/** No sideways page scroll and one `<main>`. */
async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** No invented metric surface: chart, sparkline, progress bar or meter. */
async function expectNoChart(page: Page): Promise<void> {
  const main = overviewMain(page);
  await expect(main.locator("svg[role=img], canvas, [data-slot=chart]")).toHaveCount(0);
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  await expect(main.getByRole("meter")).toHaveCount(0);
  expect(await main.innerText()).not.toMatch(/\d\s?%/);
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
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
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `workspace-overview-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
}

/** Rows UI-02 lists for the current URL, after loading every page. */
async function directoryRowCount(page: Page): Promise<number> {
  const state = page.locator("section[data-directory-state]");
  await expect(state).toHaveAttribute("data-directory-state", /^(list|filtered-empty)$/);
  if ((await state.getAttribute("data-directory-state")) === "filtered-empty") {
    return 0;
  }
  const loadMore = page.getByRole("button", { name: "Load more" });
  while ((await loadMore.count()) > 0) {
    const before = await page.locator("[data-slot=data-table] tbody [data-peek-trigger]").count();
    await loadMore.click();
    await expect
      .poll(() => page.locator("[data-slot=data-table] tbody [data-peek-trigger]").count())
      .toBeGreaterThan(before);
    await expect(page.getByRole("button", { name: "Loading more…" })).toHaveCount(0);
  }
  return page.locator("[data-slot=data-table] tbody [data-peek-trigger]").count();
}

/** Each count drills down to UI-02 with exactly its typed search, which lists exactly that many rows. */
async function expectDrillDowns(page: Page, expected: Expected): Promise<void> {
  for (const count of COUNTS) {
    await countLink(page, count.id).click();
    await page.waitForURL((url) => url.pathname === "/app/projects");
    expect([...new URL(page.url()).searchParams.entries()], count.label).toEqual(count.search);
    await expect(page.locator("main[data-route-id='/app/projects/']")).toBeVisible();
    expect(await directoryRowCount(page), `${count.label} rows in UI-02`).toBe(expected.counts[count.id]);
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/app");
    await expect(section(page, "counts")).toHaveAttribute("data-section-state", "ready");
  }
}

test("owner: scope and as-of header, needs attention before the counts, counts equal to the UI-02 rows of each drill-down, five recent projects", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(OWNER_PERSONA);
  expect(expected.needsOwnerNames).toContain("Warehouse Safety Review");
  const summaryResponse = page.waitForResponse((response) => new URL(response.url()).pathname === SUMMARY_PATH);
  await openOverview(page, OWNER_PERSONA, DESKTOP);
  const summary = (await (await summaryResponse).json()) as { summary: { computedAt: string } };

  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-overview-layout", "leader");
  await expect(main).toHaveAttribute("data-overview-state", "ready");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Overview"]);
  await expect(main.locator("[data-slot=overview-scope]")).toHaveText(
    `All workspace projects · as of ${wibInstantText(summary.summary.computedAt)}`,
  );
  await expect(main.locator("[data-slot=overview-scope] time")).toHaveAttribute("datetime", summary.summary.computedAt);
  expect(await sectionOrder(page)).toEqual(LEADER_SECTIONS);
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([
    "Needs attention",
    "Pending handovers",
    "My next work",
    "Portfolio health",
    "Project counts",
    "Recently updated",
    "Latest updates",
    "Recent conversations",
  ]);

  // Needs attention: the needs-owner projects (at most five, with a counted "View all").
  const attention = section(page, "needs-attention");
  await expect(attention).toHaveAttribute("data-section-state", "ready");
  const attentionShown = expected.needsOwnerNames.slice(0, LIST_LIMIT);
  await expect(rowNames(attention)).toHaveText(attentionShown);
  await expect(attention).toContainText("Needs an accountable owner");
  if (expected.needsOwnerNames.length > LIST_LIMIT) {
    await expect(attention.locator("[data-slot=overview-view-all]")).toHaveText(
      `View all ${expected.needsOwnerNames.length} projects that need an owner`,
    );
  } else {
    await expect(attention.locator("[data-slot=overview-view-all]")).toHaveCount(0);
  }

  await expectCounts(page, expected);
  // Seed v3 (TASK-085) adds Active and On hold coordination projects; both counts render as numbers.
  expect(expected.counts.active).toBeGreaterThan(0);
  expect(expected.counts.on_hold).toBeGreaterThan(0);

  // Recently updated: the five newest of the same visible list, linked to UI-03, then View all.
  const recent = section(page, "recent");
  await expect(rowNames(recent)).toHaveText(expected.recent);
  await expect(recent.getByRole("link").first()).toHaveAttribute("href", /^\/app\/projects\/[^/?]+$/);
  await expect(recent.locator("[data-slot=overview-view-all]")).toHaveText(`View all ${expected.total} projects`);
  await expect(recent.locator("[data-slot=overview-view-all]")).toHaveAttribute("href", "/app/projects");

  // Portfolio health (TASK-092): what it counts and its WIB computedAt, each health beside a status dot.
  const health = section(page, "portfolio-health");
  await expect(health.locator("[data-slot=overview-count-basis]")).toHaveText(
    `Live health of open projects; completed and canceled projects have none · computed ${wibInstantText(summary.summary.computedAt)}`,
  );
  await expect(health.locator("[data-slot=portfolio-health-computed-at]")).toHaveAttribute("datetime", summary.summary.computedAt);
  await expect(health.locator("[data-slot=status-dot]")).toHaveCount(4);
  // The open projects split into the four health states.
  expect(expected.counts.on_track + expected.counts.at_risk + expected.counts.off_track + expected.counts.unknown).toBe(
    expected.counts.active + expected.counts.draft + expected.counts.on_hold,
  );

  // No finance, workload or check-in widget (DEC-018); no invented metric.
  await expect(main).not.toContainText(/Finance|Workload|Check-in/);
  await expectNoChart(page);
  await expectPageFits(page);
  const countValueStyle = await countLink(page, "draft")
    .locator("[data-slot=overview-count-value]")
    .evaluate((element) => ({
      size: getComputedStyle(element).fontSize,
      numerals: getComputedStyle(element).fontVariantNumeric,
    }));
  expect(countValueStyle).toEqual({ size: "28px", numerals: "tabular-nums" });
  // Each count is visibly a link at rest (TASK-059): an underlined brand label, not only a hover.
  await page.mouse.move(0, 0);
  const countLabelStyle = await countLink(page, "draft")
    .locator("[data-slot=overview-count-label]")
    .evaluate((element) => ({
      line: getComputedStyle(element).textDecorationLine,
      color: getComputedStyle(element).color,
    }));
  expect(countLabelStyle).toEqual({ line: "underline", color: "rgb(79, 70, 229)" });
  // Recently updated rows carry the same `ui.format` WIB instant.
  await expect(recent.locator("time").first()).toHaveText(new RegExp(`^${WIB_INSTANT}$`));
  await snapshot(page, testInfo, "leader-owner");

  // 390 px: the same reading order stacked; every link is a 44 px target; nothing scrolls sideways.
  await page.setViewportSize(MOBILE);
  await settle(page);
  for (const count of COUNTS) {
    expect((await countLink(page, count.id).boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  expect((await recent.getByRole("link").first().boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect((await page.getByRole("button", { name: "Refresh" }).boundingBox())!.height).toBeGreaterThanOrEqual(
    MIN_TOUCH_PX,
  );
  await expectPageFits(page);

  // Drill-downs: each count lands on UI-02 with its typed search and the same number of rows.
  await page.setViewportSize(DESKTOP);
  await expectDrillDowns(page, expected);

  // A recent project opens its overview (UI-03).
  await rowNames(recent).first().click();
  await page.waitForURL((url) => /^\/app\/projects\/[^/]+$/.test(url.pathname));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(expected.recent[0]!);
  expect(errors).toEqual([]);
});

test("a Delivery Director: leader layout scoped to the Director's projects, nothing needs attention", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(DIRECTOR);
  // The seeded needs-owner project is an Ops project; the Director's scope has none.
  expect(expected.needsOwnerNames).toEqual([]);
  await openOverview(page, DIRECTOR, DESKTOP);

  await expect(overviewMain(page)).toHaveAttribute("data-overview-layout", "leader");
  await expect(overviewMain(page).locator("[data-slot=overview-scope]")).toHaveText(
    new RegExp(`^Projects you own or your teams take part in · as of ${WIB_INSTANT}$`),
  );
  expect(await sectionOrder(page)).toEqual(LEADER_SECTIONS);
  const attention = section(page, "needs-attention");
  await expect(attention).toHaveAttribute("data-section-state", "empty");
  await expect(attention).toContainText("Nothing needs attention");
  await expect(rowNames(attention)).toHaveCount(0);
  await expectCounts(page, expected);
  expect(expected.counts.needs_owner).toBe(0);
  await expect(rowNames(section(page, "recent"))).toHaveText(expected.recent);
  await expect(overviewMain(page)).not.toContainText("Warehouse Safety Review");
  await expectNoChart(page);
  await expectPageFits(page);
  await snapshot(page, testInfo, "nothing-needs-attention");
  expect(errors).toEqual([]);
});

test("Ops Staff: their projects first, then the same counts scoped to Ops (Delivery excluded; Active and On hold 0), drill-downs equal", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(STAFF_OPS);
  const owner = await expectedFor(OWNER_PERSONA);
  const deliveryNames = seedProjectNamesVisibleTo("staffDelivery");
  // The scope (TASK-050) is narrower than the owner's and holds no Delivery project.
  expect(expected.counts.draft).toBeLessThan(owner.counts.draft);
  expect(expected.counts.draft).toBeGreaterThanOrEqual(seedProjectNamesVisibleTo("staffOps").length);
  expect(expected.counts.active).toBe(0);
  expect(expected.counts.on_hold).toBe(0);
  await openOverview(page, STAFF_OPS, DESKTOP);

  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-overview-layout", "staff");
  expect(await sectionOrder(page)).toEqual(STAFF_SECTIONS);
  await expect(main.getByRole("heading", { level: 2 })).toHaveText([
    "My next work",
    "Your projects",
    "Portfolio health",
    "Project counts",
    "Pending handovers",
    "Latest updates",
    "Recent conversations",
  ]);
  await expect(section(page, "needs-attention")).toHaveCount(0);
  await expect(main.locator("[data-slot=overview-scope]")).toHaveText(
    new RegExp(`^Projects you own or your teams take part in · as of ${WIB_INSTANT}$`),
  );

  const yours = section(page, "your-projects");
  await expect(rowNames(yours)).toHaveText(expected.recent);
  for (const deliveryName of deliveryNames) {
    await expect(main).not.toContainText(deliveryName);
  }
  await expectCounts(page, expected);
  await expect(countLink(page, "active").locator("[data-slot=overview-count-value]")).toHaveText("0 projects");
  await expect(countLink(page, "on_hold").locator("[data-slot=overview-count-value]")).toHaveText("0 projects");
  await expectNoChart(page);
  await expectPageFits(page);
  await snapshot(page, testInfo, "staff-ops");

  // 390 px: their projects still come first.
  await page.setViewportSize(MOBILE);
  const yoursBox = (await yours.boundingBox())!;
  const countsBox = (await section(page, "counts").boundingBox())!;
  expect(yoursBox.y + yoursBox.height).toBeLessThanOrEqual(countsBox.y);
  await expectPageFits(page);

  await page.setViewportSize(DESKTOP);
  await expectDrillDowns(page, expected);
  expect(errors).toEqual([]);
});

test("a member with no project sees one first-run state instead of empty widgets", async ({ page }, testInfo) => {
  test.setTimeout(STATE_TEST_TIMEOUT);
  const errors = collectUnexpectedPageErrors(page);
  const newcomer = await createInvitedMember("staff");
  const expected = await expectedFor(newcomer);
  expect(expected.total).toBe(0);
  await openOverview(page, newcomer, DESKTOP);

  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-overview-state", "no-projects");
  await expect(main).toContainText("No projects yet");
  await expect(main).toContainText("once the owner, a Director or a CTO creates them");
  await expect(main.locator("[data-overview-section]")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Overview"]);
  await expectPageFits(page);
  await snapshot(page, testInfo, "no-projects");

  // A failed refresh is not silent in the first-run state either.
  await page.setViewportSize(DESKTOP);
  const asOf = await main.locator("[data-slot=overview-scope] time").innerText();
  await page.route(isSummaryRequest, unavailable);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(main.locator("[data-slot=overview-stale]")).toContainText(`Could not refresh. This is as of ${asOf}.`, {
    timeout: RETRIES_TIMEOUT,
  });
  await expect(main).toContainText("No projects yet");
  await page.unroute(isSummaryRequest, unavailable);
  await main.getByRole("button", { name: "Retry" }).click();
  await expect(main.locator("[data-slot=overview-stale]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("loading and partial failure render at runtime; a count never shows 0 for missing data", async ({
  page,
}, testInfo) => {
  test.setTimeout(STATE_TEST_TIMEOUT);
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);

  // Loading: every project request is held; still skeletons, no number, no row.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const projectRequests = (url: URL) => url.pathname.startsWith(PROJECTS_PATH);
  const continued: Promise<void>[] = [];
  const hold = async (route: Route) => {
    const done = released.then(() => route.continue());
    continued.push(done);
    await done;
  };
  await page.route(projectRequests, hold);
  await page.goto("/app");
  await expect(section(page, "counts")).toHaveAttribute("data-section-state", "loading");
  await expect(section(page, "portfolio-health")).toHaveAttribute("data-section-state", "loading");
  expect(await section(page, "portfolio-health").innerText()).not.toMatch(/\d/);
  await expect(section(page, "needs-attention")).toHaveAttribute("data-section-state", "loading");
  await expect(section(page, "recent")).toHaveAttribute("data-section-state", "loading");
  await expect(overviewMain(page).locator("[data-slot=overview-count-value]")).toHaveCount(0);
  expect(await section(page, "counts").innerText()).not.toMatch(/\d/);
  await expect(overviewMain(page).locator("[data-slot=overview-scope]")).toHaveText("All workspace projects");
  await snapshot(page, testInfo, "loading");
  release();
  await Promise.all(continued);
  await page.unroute(projectRequests, hold);
  await page.setViewportSize(DESKTOP);
  await expectCounts(page, expected);

  // Partial failure: the summary keeps failing; the lists stay, the counts show an error, never 0.
  await page.route(isSummaryRequest, unavailable);
  await page.reload();
  const counts = section(page, "counts");
  await expect(counts).toHaveAttribute("data-section-state", "error", { timeout: RETRIES_TIMEOUT });
  await expect(counts).toContainText("Project counts could not be loaded.");
  await expect(counts.locator("[data-slot=overview-count-value]")).toHaveCount(0);
  expect(await counts.innerText()).not.toMatch(/\d/);
  const health = section(page, "portfolio-health");
  await expect(health).toHaveAttribute("data-section-state", "error");
  await expect(health).toContainText("Portfolio health could not be loaded.");
  expect(await health.innerText()).not.toMatch(/\d/);
  await expect(overviewMain(page).locator("[data-slot=overview-scope]")).toHaveText("All workspace projects");
  await expect(section(page, "needs-attention")).toHaveAttribute("data-section-state", "ready");
  await expect(rowNames(section(page, "recent"))).toHaveText(expected.recent);
  await snapshot(page, testInfo, "partial-failure");
  await page.setViewportSize(DESKTOP);
  await page.unroute(isSummaryRequest, unavailable);
  await counts.getByRole("button", { name: "Retry" }).click();
  await expectCounts(page, expected);
  expect(errors).toEqual([]);
});

test("stale after a failed refresh keeps the last counts with their time; failed lists keep the counts", async ({
  page,
}, testInfo) => {
  test.setTimeout(STATE_TEST_TIMEOUT);
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(OWNER_PERSONA);
  await openOverview(page, OWNER_PERSONA, DESKTOP);
  await expectCounts(page, expected);
  const counts = section(page, "counts");

  // Stale: a refresh fails; the last counts stay with their time, labelled stale, with Retry.
  const asOf = await overviewMain(page).locator("[data-slot=overview-scope] time").innerText();
  await page.route(isSummaryRequest, unavailable);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(counts).toHaveAttribute("data-section-state", "stale", { timeout: RETRIES_TIMEOUT });
  await expect(counts.locator("[data-slot=overview-stale]")).toContainText(
    `Could not refresh. These counts are as of ${asOf}.`,
  );
  await expect(section(page, "portfolio-health")).toHaveAttribute("data-section-state", "stale");
  await expect(section(page, "portfolio-health").locator("[data-slot=overview-stale]")).toContainText(
    `Could not refresh. This health is as of ${asOf}.`,
  );
  await expect(overviewMain(page).locator("[data-slot=overview-scope] time")).toHaveText(asOf);
  for (const count of COUNTS) {
    expect(await shownCount(page, count.id)).toBe(expected.counts[count.id]);
  }
  await snapshot(page, testInfo, "stale");
  await page.setViewportSize(DESKTOP);
  await page.unroute(isSummaryRequest, unavailable);
  await counts.getByRole("button", { name: "Retry" }).click();
  await expect(counts).toHaveAttribute("data-section-state", "ready");
  await expect(counts.locator("[data-slot=overview-stale]")).toHaveCount(0);

  // Failed lists: both list sections show their own error; the counts stay.
  await page.route(isListRequest, unavailable);
  await page.reload();
  await expect(section(page, "recent")).toHaveAttribute("data-section-state", "error", { timeout: RETRIES_TIMEOUT });
  await expect(section(page, "needs-attention")).toHaveAttribute("data-section-state", "error", {
    timeout: RETRIES_TIMEOUT,
  });
  await expect(section(page, "recent")).toContainText("Projects could not be loaded.");
  await expectCounts(page, expected);
  await snapshot(page, testInfo, "list-failure", [DESKTOP]);
  await page.unroute(isListRequest, unavailable);
  await section(page, "recent").getByRole("button", { name: "Retry" }).click();
  await expect(rowNames(section(page, "recent"))).toHaveText(expected.recent);
  expect(errors).toEqual([]);
});

/** The first five My Work rows in group order, and the five newest posted updates, from the persona's API. */
async function dailyFor(persona: Persona): Promise<{ work: { id: string; group: string }[]; updates: string[] }> {
  const api = await openPersonaApi(persona);
  try {
    const workResponse = await api.get("/api/v1/me/work");
    expect(workResponse.status()).toBe(200);
    const work = (await workResponse.json()) as { groups: { group: string; items: { id: string }[] }[] };
    const feedResponse = await api.get("/api/v1/updates");
    expect(feedResponse.status()).toBe(200);
    const feed = (await feedResponse.json()) as { items: { id: string }[] };
    return {
      work: work.groups.flatMap((group) => group.items.map((item) => ({ id: item.id, group: group.group }))).slice(0, LIST_LIMIT),
      updates: feed.items.slice(0, LIST_LIMIT).map((item) => item.id),
    };
  } finally {
    await api.dispose();
  }
}

/**
 * REPAIR-B03-VISUAL: at 1366 and 1536 px every due label of `My next work`
 * (icon and `Due today · <date>`) sits on one line inside its task row's
 * content box, so it never crosses the card border.
 */
async function expectDueLabelsInside(page: Page, work: Locator): Promise<void> {
  for (const viewport of [DESKTOP, WIDE]) {
    await page.setViewportSize(viewport);
    await settle(page);
    const outside = await work.locator("[data-slot=task-row]").evaluateAll((rows) =>
      rows.flatMap((row) => {
        const box = row.getBoundingClientRect();
        const right = box.right - Number.parseFloat(getComputedStyle(row).paddingRight) + 0.5;
        const due = row.querySelector("[data-slot=task-due-date]");
        if (due === null) return [];
        // The painted label (icon and text), which may overflow the fixed grid track of its element box.
        const painted = document.createRange();
        painted.selectNodeContents(due);
        // One client rect per line box of the label's text.
        const text = document.createRange();
        text.selectNodeContents(due.querySelector("time") ?? due);
        const lines = new Set([...text.getClientRects()].map((rect) => Math.round(rect.top))).size;
        return painted.getBoundingClientRect().right > right || lines !== 1 ? [`${due.textContent} (${lines} lines)`] : [];
      }),
    );
    expect(outside, `${viewport.width} px: due labels stay inside their rows`).toEqual([]);
  }
}

async function rowIds(list: Locator): Promise<(string | null)[]> {
  return list.locator("li[data-row-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-row-id")));
}

test("Delivery Staff: My next work and Latest updates equal the persona's API, with the counts unchanged", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(STAFF_DELIVERY);
  const daily = await dailyFor(STAFF_DELIVERY);
  expect(daily.work.length).toBe(LIST_LIMIT);
  expect(daily.updates.length).toBeGreaterThan(0);
  await openOverview(page, STAFF_DELIVERY, DESKTOP);

  const main = overviewMain(page);
  await expect(main).toHaveAttribute("data-overview-layout", "staff");
  expect(await sectionOrder(page)).toEqual(STAFF_SECTIONS);
  await expectCounts(page, expected);

  // My next work: the first five My Work rows in group order, as kit task rows with their group.
  const work = section(page, "my-next-work");
  await expect(work).toHaveAttribute("data-section-state", "ready");
  await expect(work.locator("[data-slot=task-row]")).toHaveCount(daily.work.length);
  expect(await rowIds(work)).toEqual(daily.work.map((row) => row.id));
  expect(
    await work.locator("li[data-work-group]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-work-group"))),
  ).toEqual(daily.work.map((row) => row.group));
  for (const slot of ["task-status", "task-priority", "task-assignee", "task-due-date"]) {
    await expect(work.locator(`[data-slot=${slot}]`)).toHaveCount(daily.work.length);
  }
  await expect(work.locator("[data-slot=overview-view-all]")).toHaveAttribute("href", "/app/work");
  await expectDueLabelsInside(page, work);

  // Latest updates: the five newest posted updates of the projects the member sees.
  const updates = section(page, "latest-updates");
  await expect(updates).toHaveAttribute("data-section-state", "ready");
  expect(await rowIds(updates)).toEqual(daily.updates);
  await expect(updates.getByRole("link").first()).toHaveAttribute("href", /^\/app\/projects\/[^/]+\/updates$/);
  await expect(updates.locator("[data-slot=overview-view-all]")).toHaveAttribute("href", "/app/updates");
  await expectNoChart(page);
  await expectPageFits(page);
  await snapshot(page, testInfo, "staff-daily");

  // 390 px: next work first, every row a 44 px target, nothing sideways.
  await page.setViewportSize(MOBILE);
  await settle(page);
  const workBox = (await work.boundingBox())!;
  const countsBox = (await section(page, "counts").boundingBox())!;
  expect(workBox.y).toBeLessThan(countsBox.y);
  expect((await updates.getByRole("link").first().boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expectPageFits(page);

  // A task title opens the task detail route (UI-06) from the keyboard.
  await page.setViewportSize(DESKTOP);
  const firstTitle = work.locator("[data-slot=task-row] button[data-peek-trigger]").first();
  await firstTitle.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === `/app/tasks/${daily.work[0]!.id}`);
  await page.goBack();
  await expect(section(page, "counts")).toHaveAttribute("data-section-state", "ready");
  await expectCounts(page, expected);
  expect(errors).toEqual([]);
});

const TEAM_WORKSPACES_PATH = "/api/v1/team-workspaces";
const PENDING_STATUSES = new Set(["offered", "changes_requested"]);

interface WorkspaceHandoverRow {
  id: string;
  status: string;
  project: { id: string };
  offeredAt: string | null;
  escalatedAt: string | null;
  updatedAt: string;
}

interface ExpectedPending {
  /** Distinct pending handovers, escalated first, then the longest waiting offer. */
  ids: string[];
  projectOf: Map<string, string>;
  escalated: Set<string>;
  lowerBound: boolean;
  /** Teams with a pending handover or a cut list, in the API's team order. */
  byTeam: { id: string; text: string }[];
  /** Each team's pending handover ids. */
  teamPending: Map<string, string[]>;
  teamIds: string[];
}

/** What UI-01 "Pending handovers" must show for `persona`, from its own Team Workspace reads. */
async function pendingFor(persona: Persona): Promise<ExpectedPending> {
  const api = await openPersonaApi(persona);
  try {
    const list = await api.get(TEAM_WORKSPACES_PATH);
    expect(list.status()).toBe(200);
    const teams = ((await list.json()) as { items: { id: string }[] }).items;
    const byId = new Map<string, WorkspaceHandoverRow>();
    const byTeam: { id: string; text: string }[] = [];
    const teamPending = new Map<string, string[]>();
    let lowerBound = false;
    for (const team of teams) {
      const response = await api.get(`${TEAM_WORKSPACES_PATH}/${team.id}`);
      expect(response.status()).toBe(200);
      const { workspace } = (await response.json()) as {
        workspace: { team: { id: string; name: string }; handovers: WorkspaceHandoverRow[]; handoversTruncated: boolean };
      };
      const pending = workspace.handovers.filter((handover) => PENDING_STATUSES.has(handover.status));
      for (const handover of pending) byId.set(handover.id, handover);
      teamPending.set(team.id, pending.map((handover) => handover.id));
      lowerBound ||= workspace.handoversTruncated;
      if (pending.length > 0 || workspace.handoversTruncated) {
        byTeam.push({
          id: team.id,
          text: `${workspace.team.name}: ${workspace.handoversTruncated ? "at least " : ""}${pending.length}`,
        });
      }
    }
    const rows = [...byId.values()].sort(
      (a, b) =>
        Number(b.escalatedAt !== null) - Number(a.escalatedAt !== null) ||
        (a.offeredAt ?? a.updatedAt).localeCompare(b.offeredAt ?? b.updatedAt) ||
        a.id.localeCompare(b.id),
    );
    return {
      ids: rows.map((row) => row.id),
      projectOf: new Map(rows.map((row) => [row.id, row.project.id])),
      escalated: new Set(rows.filter((row) => row.escalatedAt !== null).map((row) => row.id)),
      lowerBound,
      byTeam,
      teamPending,
      teamIds: teams.map((team) => team.id),
    };
  } finally {
    await api.dispose();
  }
}

function pendingTotal(count: number, lowerBound: boolean): string {
  return `${lowerBound ? "At least " : ""}${count} awaiting acknowledgment`;
}

/** The section equals the reader's Team Workspace answer: total, first five rows in order, per-team links. */
async function expectPending(page: Page, expected: ExpectedPending): Promise<void> {
  const pending = section(page, "pending-handovers");
  await expect(pending).toHaveAttribute("data-section-state", "ready");
  await expect(pending.locator("[data-slot=pending-handovers-total]")).toHaveText(
    pendingTotal(expected.ids.length, expected.lowerBound),
  );
  const shown = expected.ids.slice(0, LIST_LIMIT);
  expect(await rowIds(pending)).toEqual(shown);
  for (const id of shown) {
    const row = pending.locator(`li[data-row-id="${id}"]`);
    await expect(row.getByRole("link")).toHaveAttribute("href", `/app/projects/${expected.projectOf.get(id)}/handovers?handover=${id}`);
    await expect(row.locator("[data-slot=handover-status]")).toHaveCount(1);
    await expect(row.locator("[data-slot=handover-escalation]")).toHaveCount(expected.escalated.has(id) ? 1 : 0);
  }
  const teamLinks = pending.locator("[data-pending-team]");
  await expect(teamLinks).toHaveText(expected.byTeam.map((team) => team.text));
  for (const team of expected.byTeam) {
    await expect(pending.locator(`[data-pending-team="${team.id}"]`)).toHaveAttribute("href", `/app/teams/${team.id}`);
  }
}

test("TASK-092 pending handovers: offered and changes requested on the reader's teams, equal to their Team Workspace reads, escalated first, never a count of another team's", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await pendingFor(OWNER_PERSONA);
  // Seed v3 (TASK-085) offers handovers and requests changes on one; an escalated one (stamped by the
  // escalation sweep, if any ran) carries its badge and sorts first.
  expect(owner.ids.length).toBeGreaterThan(0);
  await openOverview(page, OWNER_PERSONA, DESKTOP);
  const pending = section(page, "pending-handovers");
  await expect(pending.locator("[data-slot=pending-handovers-scope]")).toHaveText(
    "Handovers of all teams · awaiting the receiving team's acknowledgment",
  );
  await expectPending(page, owner);
  const statuses = await pending
    .locator("li[data-handover-status]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-handover-status")));
  expect(statuses.filter((status) => !PENDING_STATUSES.has(status ?? ""))).toEqual([]);
  await expectNoChart(page);
  await expectPageFits(page);
  await snapshot(page, testInfo, "pending-handovers-owner");

  // 390 px: rows and team links are 44 px targets; nothing scrolls sideways.
  await page.setViewportSize(MOBILE);
  await settle(page);
  expect((await pending.locator("li[data-row-id] a").first().boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect((await pending.locator("[data-pending-team]").first().boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expectPageFits(page);

  // A team link opens that team's workspace (UI-07).
  await page.setViewportSize(DESKTOP);
  await pending.locator("[data-pending-team]").first().click();
  await page.waitForURL((url) => url.pathname === `/app/teams/${owner.byTeam[0]!.id}`);
  await page.goBack();
  await expect(section(page, "pending-handovers")).toHaveAttribute("data-section-state", "ready");

  // Delivery Staff: only their teams' handovers, as their own reads answer.
  await page.context().clearCookies();
  const staff = await pendingFor(STAFF_DELIVERY);
  expect(staff.teamIds.length).toBeLessThan(owner.teamIds.length);
  await openOverview(page, STAFF_DELIVERY, DESKTOP);
  await expect(section(page, "pending-handovers").locator("[data-slot=pending-handovers-scope]")).toHaveText(
    "Handovers of your teams · awaiting the receiving team's acknowledgment",
  );
  if (staff.ids.length === 0) {
    await expect(section(page, "pending-handovers")).toHaveAttribute("data-section-state", "empty");
  } else {
    await expectPending(page, staff);
  }
  for (const teamId of owner.teamIds.filter((id) => !staff.teamIds.includes(id))) {
    await expect(section(page, "pending-handovers").locator(`[data-pending-team="${teamId}"]`)).toHaveCount(0);
  }
  await snapshot(page, testInfo, "pending-handovers-staff");
  expect(errors).toEqual([]);
});

test("TASK-092 pending handovers load on their own: a held read never holds the counts; a failed or truncated team read shows at least N; all failed shows Retry", async ({
  page,
}, testInfo) => {
  test.setTimeout(STATE_TEST_TIMEOUT * 2);
  const errors = collectUnexpectedPageErrors(page);
  const expected = await expectedFor(OWNER_PERSONA);
  const owner = await pendingFor(OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);
  const pending = section(page, "pending-handovers");
  const total = pending.locator("[data-slot=pending-handovers-total]");

  // Loading: the team list is held; the section waits alone, the counts are ready.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const isTeamList = (url: URL) => url.pathname === TEAM_WORKSPACES_PATH;
  const hold = async (route: Route) => {
    await released;
    await route.continue();
  };
  await page.route(isTeamList, hold);
  await page.goto("/app");
  await expectCounts(page, expected);
  await expect(pending).toHaveAttribute("data-section-state", "loading");
  expect(await pending.innerText()).not.toMatch(/\d/);
  await snapshot(page, testInfo, "pending-loading", [DESKTOP]);
  release();
  await expectPending(page, owner);
  await page.unroute(isTeamList, hold);

  // One team read keeps failing: the total becomes a lower bound over the other teams, never a lower exact count.
  const failedTeam = owner.byTeam[0]!.id;
  const others = new Set(
    owner.teamIds.filter((id) => id !== failedTeam).flatMap((id) => owner.teamPending.get(id) ?? []),
  );
  const isFailedTeam = (url: URL) => url.pathname === `${TEAM_WORKSPACES_PATH}/${failedTeam}`;
  await page.route(isFailedTeam, unavailable);
  await page.reload();
  await expect(pending).toHaveAttribute("data-section-state", "partial", { timeout: RETRIES_TIMEOUT });
  await expect(total).toHaveText(pendingTotal(others.size, true));
  await expect(pending.locator("[data-slot=overview-stale]")).toContainText(
    `Handovers of 1 of ${owner.teamIds.length} teams could not be loaded, so the total is incomplete.`,
  );
  await expect(pending.locator(`[data-pending-team="${failedTeam}"]`)).toHaveCount(0);
  await expectCounts(page, expected);
  await snapshot(page, testInfo, "pending-partial");
  await page.setViewportSize(DESKTOP);
  await page.unroute(isFailedTeam, unavailable);
  await pending.getByRole("button", { name: "Retry" }).click();
  await expectPending(page, owner);

  // A cut team list: every read loaded, but the total and that team's number are lower bounds.
  const truncate = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { workspace: { handoversTruncated: boolean } };
    body.workspace.handoversTruncated = true;
    await route.fulfill({ response, body: JSON.stringify(body) });
  };
  await page.route(isFailedTeam, truncate);
  await page.reload();
  await expect(pending).toHaveAttribute("data-section-state", "ready");
  await expect(total).toHaveText(pendingTotal(owner.ids.length, true));
  await expect(pending.locator(`[data-pending-team="${failedTeam}"]`)).toContainText(": at least ");
  await snapshot(page, testInfo, "pending-truncated", [DESKTOP]);
  await page.unroute(isFailedTeam, truncate);

  // Every team read fails: one error with Retry; the rest of the Overview stays.
  const isTeamRead = (url: URL) => url.pathname.startsWith(`${TEAM_WORKSPACES_PATH}/`);
  await page.route(isTeamRead, unavailable);
  await page.reload();
  await expect(pending).toHaveAttribute("data-section-state", "error", { timeout: RETRIES_TIMEOUT });
  await expect(pending).toContainText("Pending handovers could not be loaded.");
  expect(await pending.innerText()).not.toMatch(/\d/);
  await expectCounts(page, expected);
  await expect(rowNames(section(page, "recent"))).toHaveText(expected.recent);
  await snapshot(page, testInfo, "pending-error");
  await page.setViewportSize(DESKTOP);
  await page.unroute(isTeamRead, unavailable);
  await pending.getByRole("button", { name: "Retry" }).click();
  await expectPending(page, owner);
  expect(errors).toEqual([]);
});
