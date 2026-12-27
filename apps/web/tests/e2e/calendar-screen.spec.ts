import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { CalendarItem, CalendarResponse, TeamWorkspaceListItem } from "@dotteam/shared/contracts/coordination";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-088: the read-only WIB calendar (`/app/calendar`, `B03-L2-13`,
// DEC-013) over the synthetic seed v3 (TASK-085), whose dates are relative to
// the seeding day, so no calendar date is hard-coded. Every rendered entry is
// compared with the reader's own `GET /api/v1/calendar` answer for the range
// the page shows (`data-calendar-from` / `-to`): `owner`, the Delivery
// Director and the Ops Staff member each see exactly their scope, and a team
// filter outside the reader's teams shows nothing (`B03-L2-01a`). A browser in
// Los Angeles, at a moment when its local date is the WIB day before, still
// shows WIB today and every entry on its WIB date. From 768 px the page is a
// Monday-first grid; at 390 px a chronological agenda (the contract's
// escalation). `gate:calendar` gates the snapshots this suite writes to
// `design/compare/ui-gate/calendar`; with `CALENDAR_EVIDENCE_DIR` set (for
// example `docs/evidence/task-088`), the narrow and wide PNGs are written
// there too, so an ordinary run never rewrites tracked evidence.

const GATE_GROUP = "calendar";
const EVIDENCE_DIR = process.env.CALENDAR_EVIDENCE_DIR;
const TABS = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const CALENDAR_PATH = "/api/v1/calendar";
/** Entries a month cell shows before its "N more". */
const MONTH_CELL_ITEMS = 3;
const UNAVAILABLE = '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}';
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const OPS_STAFF = SEED_E2E_PERSONAS.staffOps;

type Viewport = { width: number; height: number };
type Calendar = CalendarResponse["calendar"];

interface RenderedItem {
  id: string;
  kind: string;
  date: string;
  /** `data-calendar-day` of the day the entry sits in. */
  day: string | null;
  href: string | null;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

async function calendarOf(
  api: APIRequestContext,
  range: { from: string; to: string },
  filters: { teamId?: string; projectId?: string } = {},
): Promise<Calendar> {
  const params = new URLSearchParams({ from: range.from, to: range.to, ...filters });
  const response = await api.get(`${CALENDAR_PATH}?${params.toString()}`);
  expect(response.status(), "calendar read").toBe(200);
  return ((await response.json()) as CalendarResponse).calendar;
}

async function teamIdNamed(name: string): Promise<string> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const response = await owner.get("/api/v1/team-workspaces");
    expect(response.status()).toBe(200);
    const team = ((await response.json()) as { items: TeamWorkspaceListItem[] }).items.find((candidate) => candidate.name === name);
    if (!team) throw new Error(`no team named ${name}`);
    return team.id;
  } finally {
    await owner.dispose();
  }
}

function calendarMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/calendar']");
}

/** Waits for a settled state and returns the range the page shows. */
async function shownRange(page: Page): Promise<{ from: string; to: string }> {
  const main = calendarMain(page);
  await expect(main).toHaveAttribute("data-calendar-state", /^(ready|empty)$/);
  const from = await main.getAttribute("data-calendar-from");
  const to = await main.getAttribute("data-calendar-to");
  if (!from || !to) throw new Error("calendar range attributes missing");
  return { from, to };
}

async function renderedItems(page: Page): Promise<RenderedItem[]> {
  return calendarMain(page)
    .locator("[data-slot=calendar-item]")
    .evaluateAll((elements) =>
      elements.map((element) => ({
        id: element.getAttribute("data-calendar-item") ?? "",
        kind: element.getAttribute("data-kind") ?? "",
        date: element.getAttribute("data-date") ?? "",
        day: element.closest("[data-calendar-day]")?.getAttribute("data-calendar-day") ?? null,
        href: element.getAttribute("href"),
      })),
    );
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Today's WIB date from the test runner's clock (WIB is UTC+7). */
function wibDateNow(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

function monthOf(date: string): { from: string; to: string } {
  const from = `${date.slice(0, 7)}-01`;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { from, to: addDays(nextMonth, -1) };
}

function monthTitle(date: string): string {
  return `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

function inRange(item: { date: string }, range: { from: string; to: string }): boolean {
  return item.date >= range.from && item.date <= range.to;
}

/** Every entry the reader may see, as `kind:id@date`, in the API's order. */
function keysOf(items: readonly { kind: string; id: string; date: string }[]): string[] {
  return items.map((item) => `${item.kind}:${item.id}@${item.date}`);
}

/** Expands any capped day lists in week view or mobile agenda so full API parity can be asserted. */
async function expandAllDays(page: Page): Promise<void> {
  const buttons = calendarMain(page).locator("[data-slot=calendar-day-expand][aria-expanded=false]");
  while ((await buttons.count()) > 0) {
    await buttons.first().click();
  }
}

/** The full grid (week view) or agenda shows exactly `expected`, each inside its own WIB day. */
async function expectAllShown(page: Page, expected: readonly CalendarItem[]): Promise<void> {
  await expandAllDays(page);
  const rendered = await renderedItems(page);
  expect(keysOf(rendered)).toEqual(keysOf(expected));
  for (const item of rendered) {
    expect(item.day, `${item.kind} ${item.id} sits in its WIB day`).toBe(item.date);
  }
}

/** Month grid: each day shows its first three entries in API order and counts the rest. */
async function expectMonthCells(page: Page, calendar: Calendar): Promise<void> {
  const byDay = new Map<string, CalendarItem[]>();
  for (const item of calendar.items) byDay.set(item.date, [...(byDay.get(item.date) ?? []), item]);
  const rendered = await renderedItems(page);
  const expected: CalendarItem[] = [];
  for (const items of byDay.values()) expected.push(...items.slice(0, MONTH_CELL_ITEMS));
  expect(keysOf(rendered)).toEqual(keysOf(expected));
  for (const item of rendered) expect(item.day).toBe(item.date);
  for (const [day, items] of byDay) {
    const more = calendarMain(page).locator(`[data-calendar-day='${day}'] [data-slot=calendar-day-more]`);
    if (items.length > MONTH_CELL_ITEMS) await expect(more).toHaveText(`${items.length - MONTH_CELL_ITEMS} more`);
    else await expect(more).toHaveCount(0);
  }
}

async function openAs(page: Page, persona: Persona, viewport: Viewport, appPath: string): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  });
}

/**
 * Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px with no
 * sideways page scroll and no `<header>` inside `main`; 390 px is the agenda,
 * the wider widths the grid. Narrow and wide PNGs go to the evidence folder.
 */
async function snapshotScreen(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[] = GATE_VIEWPORTS): Promise<void> {
  const evidenceWidths = new Set([viewports[0]?.width, viewports.at(-1)?.width]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const state = await calendarMain(page).getAttribute("data-calendar-state");
    if (state === "ready" || state === "empty") {
      await expect(calendarMain(page)).toHaveAttribute("data-calendar-layout", viewport.width < 768 ? "agenda" : "grid");
    }
    await settle(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} at ${viewport.width} px scrolls sideways`,
    ).toBeLessThanOrEqual(0);
    await expect(page.locator("main header")).toHaveCount(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `calendar-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

/** The day of the reader's busiest week inside `calendar`, for a week view with entries. */
function busiestDay(calendar: Calendar): string {
  const counts = new Map<string, number>();
  for (const item of calendar.items) counts.set(item.date, (counts.get(item.date) ?? 0) + 1);
  const [day] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  if (!day) throw new Error("the calendar has no entries");
  return day;
}

test("owner: the month grid and the week view match the API in WIB; entries deep-link; Back restores the period", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    await openAs(page, OWNER_PERSONA, DESKTOP, "/app/calendar");
    await expect(page.locator("[data-slot=shell-title]")).toHaveText("Calendar");
    const range = await shownRange(page);
    const calendar = await calendarOf(owner, range);
    expect(calendar.timeZone).toBe("Asia/Jakarta");
    expect(calendar.items.length, "the seed dates fall around today").toBeGreaterThan(0);
    const main = calendarMain(page);
    await expect(main).toHaveAttribute("data-calendar-layout", "grid");
    await expect(main.locator("[data-slot=calendar-period]")).toHaveText(monthTitle(calendar.today));
    await expect(main.locator("[data-slot=calendar-zone]")).toHaveText("WIB (Asia/Jakarta)");
    // Today (WIB, from the API) is marked in words.
    const todayCell = main.locator(`[data-calendar-day='${calendar.today}']`);
    await expect(todayCell).toHaveAttribute("aria-current", "date");
    await expect(todayCell).toContainText("Today");
    await expect(main.locator("[aria-current=date]")).toHaveCount(1);
    await expectMonthCells(page, calendar);
    await snapshotScreen(page, testInfo, "month");

    // 390 px: the chronological agenda of the month holds every entry of the month.
    await page.setViewportSize(TABS);
    await expect(main).toHaveAttribute("data-calendar-layout", "agenda");
    await expectAllShown(page, calendar.items.filter((item) => inRange(item, monthOf(calendar.today))));
    await page.setViewportSize(DESKTOP);

    // Week view of the busiest day: every entry in full, in API order, inside its own day.
    const day = busiestDay(calendar);
    await page.goto(`/app/calendar?view=week&date=${day}`);
    const weekRange = await shownRange(page);
    expect(weekRange.from <= day && day <= weekRange.to).toBe(true);
    const week = await calendarOf(owner, weekRange);
    await expect(main.locator("[data-slot=calendar-grid]")).toHaveAttribute("data-calendar-view", "week");
    await expect(main.locator("[data-view-option=week]")).toHaveAttribute("aria-pressed", "true");
    await expectAllShown(page, week.items);
    // Compact week entries show title + status word; full description is in aria-label.
    for (const [index, item] of week.items.entries()) {
      const entry = main.locator("[data-slot=calendar-item]").nth(index);
      await expect(entry.locator("[data-slot=calendar-item-title]")).toHaveText(item.title);
      await expect(entry.locator("[data-slot=calendar-item-status]")).toBeVisible();
      await expect(entry.locator("[data-slot=calendar-item-project]")).toHaveCount(0);
    }
    // REPAIR-B03-VISUAL: in the narrow 7-column week the kind and status line wraps inside its card.
    const outsideCard = await main.locator("[data-slot=calendar-item]").evaluateAll((entries) =>
      entries.flatMap((entry) => {
        const box = entry.getBoundingClientRect();
        const right = box.right - Number.parseFloat(getComputedStyle(entry).paddingRight) + 0.5;
        return [...entry.querySelectorAll("[data-slot^=calendar-item-]")]
          .filter((part) => part.getBoundingClientRect().right > right)
          .map((part) => `${entry.getAttribute("data-calendar-item")}: ${part.textContent}`);
      }),
    );
    expect(outsideCard, "week entries keep every line inside the card").toEqual([]);
    await snapshotScreen(page, testInfo, "week");

    // Deep links: a task opens its detail, a milestone its project Timeline.
    for (const item of await renderedItems(page)) {
      const source = week.items.find((candidate) => candidate.id === item.id && candidate.kind === item.kind);
      if (!source) throw new Error("rendered entry without an API row");
      expect(item.href).toBe(source.kind === "task" ? `/app/tasks/${source.id}` : `/app/projects/${source.project.id}/timeline`);
    }
    const task = week.items.find((item) => item.kind === "task");
    if (task) {
      await main.locator(`[data-slot=calendar-item][data-kind=task][data-calendar-item='${task.id}']`).click();
      await expect(page).toHaveURL(`${E2E_ORIGIN}/app/tasks/${task.id}`);
      await page.goBack();
      await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar?view=week&date=${day}`);
      await expect(main).toHaveAttribute("data-calendar-from", weekRange.from);
    }

    // Next and previous week, Today, and the Month view keep the URL as the only state.
    await main.getByRole("button", { name: "Next week" }).click();
    await expect(main).toHaveAttribute("data-calendar-from", addDays(weekRange.from, 7));
    await main.getByRole("button", { name: "Previous week" }).click();
    await expect(main).toHaveAttribute("data-calendar-from", weekRange.from);
    await page.goBack();
    await expect(main).toHaveAttribute("data-calendar-from", addDays(weekRange.from, 7));
    await main.getByRole("button", { name: "Today" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar?view=week`);
    await main.getByRole("button", { name: "Month" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar`);
    await expect(main).toHaveAttribute("data-calendar-from", range.from);
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("WIB parity: a Los Angeles browser on the previous local day shows WIB today and every entry on its WIB date", async ({
  browser,
}) => {
  const owner = await openPersonaApi(OWNER_PERSONA);
  const context = await browser.newContext({ timezoneId: "America/Los_Angeles", viewport: DESKTOP });
  const page = await context.newPage();
  const errors = collectUnexpectedPageErrors(page);
  try {
    const serverDay = wibDateNow();
    const today = (await calendarOf(owner, { from: serverDay, to: serverDay })).today;
    // 00:30 WIB on today = 09:30 the day before in Los Angeles (UTC−8 or −7).
    await page.clock.setFixedTime(new Date(`${today}T00:30:00+07:00`));
    await useSyntheticClientIp(context);
    await signInPersona(context, OWNER_PERSONA);
    await page.goto("/app/calendar?view=week");
    await expect(page.getByRole("banner")).toBeVisible();
    expect(
      await page.evaluate(() => new Date().toLocaleDateString("en-CA")),
      "the browser's local date is the WIB day before",
    ).toBe(addDays(today, -1));
    const range = await shownRange(page);
    expect(range.from <= today && today <= range.to, "the shown week holds WIB today").toBe(true);
    const main = calendarMain(page);
    await expect(main.locator(`[data-calendar-day='${today}']`)).toHaveAttribute("aria-current", "date");
    await expectAllShown(page, (await calendarOf(owner, range)).items);

    // The busiest week too, so the comparison covers entries on several days.
    const month = await calendarOf(owner, monthOf(today));
    const day = month.items.length > 0 ? busiestDay(month) : today;
    await page.goto(`/app/calendar?view=week&date=${day}`);
    const busyRange = await shownRange(page);
    await expectAllShown(page, (await calendarOf(owner, busyRange)).items);
    // Agenda day headings name the WIB day of each entry.
    await page.setViewportSize(TABS);
    await expect(main).toHaveAttribute("data-calendar-layout", "agenda");
    for (const heading of await main.locator("[data-slot=calendar-agenda] > li").all()) {
      const date = await heading.getAttribute("data-calendar-day");
      await expect(heading.locator("h2 time")).toHaveAttribute("datetime", date ?? "");
    }
  } finally {
    await context.close();
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("team and project filters narrow the entries exactly as the API does; Reset clears them", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const designId = await teamIdNamed("Design");
    await openAs(page, OWNER_PERSONA, TABS, "/app/calendar");
    const range = await shownRange(page);
    const month = monthOf((await calendarOf(owner, range)).today);
    const main = calendarMain(page);

    await main.locator("[data-filter-chip=Team]").click();
    await page.getByRole("menuitemradio", { name: "Design", exact: true }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar?teamId=${designId}`);
    await expect(main.locator("[data-filter-chip=Team]")).toHaveText(/Team: Design/);
    await shownRange(page);
    const design = await calendarOf(owner, range, { teamId: designId });
    await expectAllShown(page, design.items.filter((item) => inRange(item, month)));

    // Project choices are the Design team's projects; choosing one narrows further.
    const project = design.items[0]?.project;
    if (!project) throw new Error("the Design calendar has no entries");
    await main.locator("[data-filter-chip=Project]").click();
    await page.getByRole("menuitemradio", { name: project.name, exact: true }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar?teamId=${designId}&projectId=${project.id}`);
    await shownRange(page);
    const narrowed = await calendarOf(owner, range, { teamId: designId, projectId: project.id });
    await expectAllShown(page, narrowed.items.filter((item) => inRange(item, month)));
    for (const item of await renderedItems(page)) {
      expect(narrowed.items.find((entry) => entry.id === item.id && entry.kind === item.kind)?.project.name).toBe(
        project.name,
      );
    }

    await main.getByRole("button", { name: "Reset filters" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar`);
    await shownRange(page);
    await expectAllShown(page, (await calendarOf(owner, range)).items.filter((item) => inRange(item, month)));
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("Director and Ops Staff see exactly their scope; a team outside it shows nothing", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  const director = await openPersonaApi(DIRECTOR);
  const staff = await openPersonaApi(OPS_STAFF);
  try {
    const deliveryId = await teamIdNamed("Delivery");
    const designId = await teamIdNamed("Design");

    // Director: own scope only; the Team filter offers Delivery alone.
    await openAs(page, DIRECTOR, TABS, "/app/calendar");
    const range = await shownRange(page);
    const directorCalendar = await calendarOf(director, range);
    const month = monthOf(directorCalendar.today);
    await expectAllShown(page, directorCalendar.items.filter((item) => inRange(item, month)));
    // Design-only projects (not shared with Delivery) have entries around today, none of which reach the Director.
    const wide = { from: addDays(directorCalendar.today, -30), to: addDays(directorCalendar.today, 60) };
    const deliveryProjects = new Set((await calendarOf(owner, wide, { teamId: deliveryId })).items.map((item) => item.project.id));
    const designOnly = (await calendarOf(owner, wide, { teamId: designId })).items.filter(
      (item) => !deliveryProjects.has(item.project.id),
    );
    expect(designOnly.length, "Design-only entries exist").toBeGreaterThan(0);
    const designOnlyProjects = new Set(designOnly.map((item) => item.project.id));
    const designOnlyNames = new Set(designOnly.map((item) => item.project.name));
    expect((await calendarOf(director, wide)).items.filter((item) => designOnlyProjects.has(item.project.id))).toEqual([]);
    for (const name of await calendarMain(page).locator("[data-slot=calendar-item-project]").allTextContents()) {
      expect(designOnlyNames.has(name), `${name} is a Design-only project`).toBe(false);
    }
    await calendarMain(page).locator("[data-filter-chip=Team]").click();
    await expect(page.getByRole("menuitemradio")).toHaveText(["All teams", "Delivery"]);
    await page.keyboard.press("Escape");

    // Ops Staff: own scope only (no Delivery entry); the Delivery team in the URL shows nothing.
    await page.context().clearCookies();
    await signInPersona(page.context(), OPS_STAFF);
    await page.goto("/app/calendar");
    await shownRange(page);
    const staffCalendar = await calendarOf(staff, range);
    await expectAllShown(page, staffCalendar.items.filter((item) => inRange(item, month)));
    const deliveryItems = await calendarOf(owner, range, { teamId: deliveryId });
    const shownKeys = new Set(keysOf(await renderedItems(page)));
    for (const key of keysOf(deliveryItems.items)) expect(shownKeys.has(key)).toBe(false);

    const outside = await calendarOf(staff, range, { teamId: deliveryId });
    expect(outside.items).toEqual([]);
    await page.goto(`/app/calendar?teamId=${deliveryId}`);
    const main = calendarMain(page);
    await expect(main).toHaveAttribute("data-calendar-state", "empty");
    await expect(main.locator("[data-slot=calendar-item]")).toHaveCount(0);
    await expect(main.locator("[data-filter-chip=Team]")).toHaveText(/Team: Unknown team/);
    await expect(main).not.toContainText("Delivery");
    await expect(main.locator("[data-slot=data-state][data-status=empty]")).toContainText("Nothing is due this month");
    await expect(main.locator("[data-slot=data-state] button", { hasText: "Reset filters" })).toBeVisible();
    await snapshotScreen(page, testInfo, "filtered-empty");
  } finally {
    await staff.dispose();
    await director.dispose();
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("loading, error with retry, a crowded day's N more opens its week, and the truncation note", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const calendarRoute = (url: URL) => url.pathname === CALENDAR_PATH;

  // Loading: the calendar request is held; a skeleton, no fabricated entries.
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);
  const held = await holdNextRequest(page, CALENDAR_PATH);
  await page.goto("/app/calendar");
  await held.arrived;
  const main = calendarMain(page);
  await expect(main).toHaveAttribute("data-calendar-state", "loading");
  await expect(main.locator("[aria-busy=true]")).toHaveCount(1);
  await expect(main.locator("[data-slot=calendar-item]")).toHaveCount(0);
  await snapshotScreen(page, testInfo, "loading");
  await held.release();
  await shownRange(page);

  // Error: every calendar request fails (after the client's own retries); Retry recovers.
  await page.route(calendarRoute, (route) => route.fulfill({ status: 503, contentType: "application/json", body: UNAVAILABLE }));
  await page.reload();
  await expect(main).toHaveAttribute("data-calendar-state", "error", { timeout: 20_000 });
  await expect(main.getByRole("alert")).toContainText("The calendar could not be loaded.");
  await snapshotScreen(page, testInfo, "error");
  await page.unroute(calendarRoute);
  await main.getByRole("button", { name: "Retry" }).click();
  await shownRange(page);

  // A crowded day (fulfilled, synthetic): three entries and "2 more", which opens that day's week.
  const crowd = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as CalendarResponse;
    const { today } = body.calendar;
    const items: CalendarItem[] = Array.from({ length: 5 }, (_, index) => ({
      kind: "task",
      id: `synthetic-crowded-task-${index + 1}`,
      title: `Synthetic crowded task ${index + 1}`,
      date: today,
      project: { id: "synthetic-project-crowded", name: "Synthetic Crowded Project" },
      status: "ready",
      assignee: null,
    }));
    await route.fulfill({ response, json: { ok: true, calendar: { ...body.calendar, items, truncated: true } } });
  };
  await page.route(calendarRoute, crowd);
  await page.reload();
  await shownRange(page);
  const today = await page.evaluate(() => document.querySelector("[aria-current=date]")?.getAttribute("data-calendar-day") ?? "");
  const todayCell = main.locator(`[data-calendar-day='${today}']`);
  await expect(todayCell.locator("[data-slot=calendar-item]")).toHaveCount(MONTH_CELL_ITEMS);
  await expect(todayCell.locator("[data-slot=calendar-day-more]")).toHaveText("2 more");
  await expect(main.locator("[data-slot=calendar-truncated]")).toHaveText(
    "Showing the first 5 entries. Filter by team or project to see the rest.",
  );
  await todayCell.locator("[data-slot=calendar-day-more]").click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/calendar?view=week&date=${today}`);
  await shownRange(page);
  await expect(main.locator(`[data-calendar-day='${today}'] [data-slot=calendar-item]`)).toHaveCount(5);
  await page.unroute(calendarRoute, crowd);
  expect(errors).toEqual([]);
});
