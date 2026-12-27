import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { seedExecutionPlan } from "../../src/lib/dev-seed/seed-execution-dataset";
import { E2E_ORIGIN } from "../../playwright.config";
import { wibTodayDate } from "./inbox-fixture";
import {
  createReadyTask,
  DELIVERY_PROJECT_NAME,
  filledGroups,
  readMyWork,
  readTask,
  readTodayCheckin,
  workIds,
  type WorkResponse,
} from "./my-work-fixture";
import { findProject } from "./project-overview-fixture";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  userIdOf,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-071: UI-05 My Work (`/app/work`) with the daily check-in, as the
// seeded Delivery personas (TASK-066 seed v2). The Delivery Staff (Sasha)
// proves the API's groups, Start in place, the drawer with focus and scroll
// kept, and check-in submit then amend (the seed's own check-in belongs to
// the Engineering Staff, so this never collides with it); the Delivery
// Director proves the review queue. Tasks the suite changes are fresh ones
// (`my-work-fixture.ts`). `gate:my-work` gates the snapshots written to
// `design/compare/ui-gate/my-work`; with `MY_WORK_EVIDENCE_DIR` set (for
// example `docs/evidence/task-071`) the narrow and wide PNGs are written there
// too, so an ordinary run never rewrites tracked evidence.

const GATE_GROUP = "my-work";
const EVIDENCE_DIR = process.env.MY_WORK_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
const WORK_PATH = "/api/v1/me/work";
const CHECKIN_PATH = "/api/v1/checkins/today";
const GROUP_HEADINGS: Readonly<Record<string, string>> = {
  review: "Needs my review",
  overdue: "Overdue",
  today: "Due today",
  next_7_days: "Next 7 days",
  later: "Later",
  no_date: "No due date",
  not_ready: "Not ready",
};
/** A2 blue (`--color-blue`): the My Work accent on the prompted check-in card. */
const MY_WORK_BLUE = "rgb(37, 99, 235)";

const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;

type Viewport = { width: number; height: number };

interface Fixture {
  director: APIRequestContext;
  staff: APIRequestContext;
  projectId: string;
  staffId: string;
}

let fixture: Fixture;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const director = await openPersonaApi(DIRECTOR);
  const staff = await openPersonaApi(STAFF);
  fixture = {
    director,
    staff,
    projectId: (await findProject(director, DELIVERY_PROJECT_NAME)).id,
    staffId: await userIdOf(staff),
  };
});

test.afterAll(async () => {
  await fixture.director.dispose();
  await fixture.staff.dispose();
});

function workMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/work']");
}

function item(page: Page, taskId: string): Locator {
  return workMain(page).locator(`[data-slot=my-work-item][data-task-id='${taskId}']`);
}

function checkinCard(page: Page): Locator {
  return workMain(page).locator("[data-slot=daily-checkin]");
}

function sheet(page: Page): Locator {
  return page.locator("[data-task-detail-sheet]");
}

/** The kit title button of a row or card (it opens the drawer). */
function titleButton(entry: Locator): Locator {
  return entry.locator("[data-peek-trigger]");
}

function startButton(entry: Locator): Locator {
  return entry.getByRole("button", { name: /^Start/ });
}

async function openWorkAs(page: Page, persona: Persona, viewport: Viewport): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto("/app/work");
  await expect(page.getByRole("banner")).toBeVisible();
}

async function expectReady(page: Page): Promise<void> {
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "ready");
  await expect(checkinCard(page)).not.toHaveAttribute("data-checkin-state", /^(loading|error)$/);
}

async function scrollTop(page: Page): Promise<number> {
  return page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);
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

/** Gate snapshot `<name>-<width>.html` at each viewport, a test-output screenshot, and the narrowest and widest as evidence. */
async function snapshotWork(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[]): Promise<void> {
  const evidenceWidths = new Set([viewports[0]?.width, viewports.at(-1)?.width]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await expect(workMain(page)).toHaveAttribute("data-my-work-layout", viewport.width < 768 ? "cards" : "rows");
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `my-work-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
}

/** The page shows exactly the API's filled groups, in order, each with the API's tasks in order. */
async function expectGroupsMatch(page: Page, work: WorkResponse): Promise<void> {
  const main = workMain(page);
  const sections = main.locator("[data-work-group-section]");
  expect(await sections.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-work-group-section")))).toEqual(
    filledGroups(work),
  );
  await expect(sections.locator("h2")).toHaveText(filledGroups(work).map((group) => GROUP_HEADINGS[group]!));
  for (const group of work.groups.filter((candidate) => candidate.items.length > 0)) {
    const ids = await main
      .locator(`[data-work-group-section='${group.group}'] [data-slot=my-work-item]`)
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));
    expect(ids, group.group).toEqual(group.items.map((entry) => entry.id));
  }
}

/** Visual Contract: no leaderboard, score, activity count or chart; no progress bar. */
async function expectNoRejectedPatterns(main: Locator): Promise<void> {
  expect(await main.innerText()).not.toMatch(/leaderboard|streak|score|points|productivity|\d+ (?:changes|updates) today/i);
  await expect(main.locator("[data-slot=chart], svg[role=img], canvas")).toHaveCount(0);
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  await expect(main.getByRole("meter")).toHaveCount(0);
}

/**
 * TASK-077 (Batch 02 visual Low): every dated due chip keeps its date on one
 * line; the year never wraps below its month and day.
 */
async function expectDueChipsOnOneLine(page: Page): Promise<void> {
  const chips = workMain(page).locator("[data-slot=task-due-date] time");
  expect(await chips.count()).toBeGreaterThan(0);
  const lines = await chips.evaluateAll((times) =>
    times.map((time) => ({
      text: time.textContent ?? "",
      lines: time.getClientRects().length,
      whiteSpace: getComputedStyle(time).whiteSpace,
    })),
  );
  for (const chip of lines) {
    expect(chip, chip.text).toEqual({ text: chip.text, lines: 1, whiteSpace: "nowrap" });
  }
}

/** `16:42 WIB` of a UTC instant, the same native format the card uses. */
function wibTime(instant: string): string {
  const time = new Intl.DateTimeFormat("en", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Jakarta",
  }).format(new Date(instant));
  return `${time} WIB`;
}

/** Errors other than the requests the test failed on purpose (`requestfailed` lines of `paths`). */
function unexpected(errors: string[], paths: readonly string[]): string[] {
  return errors.filter((line) => !(line.startsWith("requestfailed:") && paths.some((target) => line.includes(target))));
}

test("Delivery Staff: the API's groups in order with empty groups hidden, kit rows, Start only on own Ready tasks", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openWorkAs(page, STAFF, DESKTOP);
  await expectReady(page);
  const work = await readMyWork(fixture.staff);
  await expectGroupsMatch(page, work);

  // Seed v2: Sasha's Ready, In progress, In review and assigned Backlog
  // tasks fill every due-date group and Not ready; she reviews nothing.
  const groups = filledGroups(work);
  expect(groups).toEqual(expect.arrayContaining(["overdue", "today", "next_7_days", "later", "no_date", "not_ready"]));
  expect(groups).not.toContain("review");
  // Reopen condition: no assigned non-terminal seeded task is missing.
  const shownTitles = await workMain(page).locator("[data-slot=my-work-item] [data-peek-trigger]").allInnerTexts();
  const seededOpen = seedExecutionPlan(wibTodayDate())
    .tasks.filter(
      (plan) =>
        (plan.assignee === "staffDelivery" ||
          plan.steps.some((step) => step.kind === "assign" && step.assignee === "staffDelivery")) &&
        plan.finalStatus !== "done" &&
        plan.finalStatus !== "canceled",
    )
    .map((plan) => plan.title);
  expect(seededOpen.length).toBeGreaterThan(10);
  expect(shownTitles).toEqual(expect.arrayContaining(seededOpen));

  // From 768 px: one kit row per task, no card; each row names its project.
  const total = workIds(work).length;
  await expect(workMain(page).locator("[data-slot=task-row]")).toHaveCount(total);
  await expect(workMain(page).locator("[data-slot=task-card]")).toHaveCount(0);
  await expect(workMain(page).locator("[data-slot=my-work-project]")).toHaveCount(total);

  // Start on exactly her own Ready tasks; Open on every task, to the full page.
  const items = work.groups.flatMap((group) => group.items);
  for (const entry of items) {
    const row = item(page, entry.id);
    await expect(startButton(row), entry.title).toHaveCount(
      entry.status === "ready" && entry.assignee?.id === fixture.staffId ? 1 : 0,
    );
    await expect(row.getByRole("link", { name: /^Open/ }), entry.title).toHaveAttribute(
      "href",
      `/app/tasks/${entry.id}`,
    );
  }
  expect(items.some((entry) => entry.status === "ready")).toBe(true);
  await expectNoRejectedPatterns(workMain(page));
  await expectDueChipsOnOneLine(page);
  await snapshotWork(page, testInfo, "staff", GATE_VIEWPORTS);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await expect(workMain(page)).toHaveAttribute("data-my-work-layout", viewport.width < 768 ? "cards" : "rows");
    await expectDueChipsOnOneLine(page);
  }
  expect(errors).toEqual([]);
});

test("Start moves an own Ready task to In progress in place, with one Idempotency-Key reused on retry", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const today = wibTodayDate();
  const task = await createReadyTask(fixture.director, fixture.projectId, fixture.staffId, "Prepare the My Work start check", today);
  const retried = await createReadyTask(fixture.director, fixture.projectId, fixture.staffId, "Prepare the My Work retry check", today);
  await openWorkAs(page, STAFF, DESKTOP);
  await expectReady(page);

  const transitionKeys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/tasks\/[^/]+\/transitions$/.test(new URL(request.url()).pathname)) {
      transitionKeys.push(request.headers()["idempotency-key"] ?? "");
    }
  });

  const row = item(page, task.id);
  await expect(row).toHaveAttribute("data-work-group", "today");
  await expect(row.locator("[data-slot=task-status]")).toHaveText("Ready");
  await startButton(row).click();
  await expect(row.locator("[data-slot=task-status]")).toHaveText("In progress");
  await expect(startButton(row)).toHaveCount(0);
  // Focus moves to the task title once Start has gone; the page never changed.
  await expect(titleButton(row)).toBeFocused();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work`);
  expect((await readTask(fixture.staff, task.id)).status).toBe("in_progress");
  expect(transitionKeys).toHaveLength(1);
  expect(transitionKeys[0]).toMatch(/^[0-9a-f-]{36}$/);

  // A Start whose request fails keeps the task Ready and says so; the retry
  // sends the same Idempotency-Key, so a lost answer can never start it twice.
  const retryRow = item(page, retried.id);
  await page.route(
    (url) => url.pathname === `/api/v1/tasks/${retried.id}/transitions`,
    (route) => route.abort("connectionrefused"),
    { times: 1 },
  );
  await startButton(retryRow).click();
  await expect(retryRow.locator("[data-slot=my-work-start-error]")).toHaveText(
    "Start did not complete. Check your connection, then try again.",
  );
  await expect(retryRow.locator("[data-slot=task-status]")).toHaveText("Ready");
  await startButton(retryRow).click();
  await expect(retryRow.locator("[data-slot=task-status]")).toHaveText("In progress");
  await expect(retryRow.locator("[data-slot=my-work-start-error]")).toHaveCount(0);
  expect(transitionKeys).toHaveLength(3);
  expect(transitionKeys[2]).toBe(transitionKeys[1]);
  expect(transitionKeys[2]).not.toBe(transitionKeys[0]);
  expect(unexpected(errors, [`/api/v1/tasks/${retried.id}/transitions`])).toEqual([]);
});

test("a title opens TaskDetailSheet over the list keeping its scroll; a write in the drawer refreshes My Work; focus returns", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const task = await createReadyTask(fixture.director, fixture.projectId, fixture.staffId, "Prepare the My Work drawer check", null);
  await openWorkAs(page, STAFF, DESKTOP);
  await expectReady(page);

  const row = item(page, task.id);
  await expect(row).toHaveAttribute("data-work-group", "no_date");
  await row.scrollIntoViewIfNeeded();
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(0);
  await titleButton(row).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work?task=${task.id}`);
  const drawer = sheet(page);
  await expect(drawer).toBeVisible();
  const detail = drawer.locator("[data-task-detail='sheet']");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  await expect(drawer.getByRole("heading", { name: task.title })).toBeVisible();
  expect(await scrollTop(page)).toBe(before);
  await saveUiGateSnapshot(page, GATE_GROUP, "drawer");
  await page.screenshot({ path: testInfo.outputPath("drawer-1366.png") });

  // Start inside the drawer (its own dialog), then close with Escape.
  await detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name: "Start", exact: true }).click();
  const startDialog = page.locator("[data-task-dialog='transition-in_progress']");
  await startDialog.getByRole("button", { name: "Start" }).click();
  await expect(startDialog).toBeHidden();
  await expect(detail.locator("[data-task-status-value]")).toContainText("In progress");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work`);
  await expect(titleButton(row)).toBeFocused();
  expect(await scrollTop(page)).toBe(before);
  // The list was refreshed by the drawer's write, without a reload.
  await expect(row.locator("[data-slot=task-status]")).toHaveText("In progress");
  await expect(startButton(row)).toHaveCount(0);

  // Back closes a drawer opened from the list.
  await titleButton(row).click();
  await expect(drawer).toBeVisible();
  await page.goBack();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work`);
  expect(errors).toEqual([]);
});

test("daily check-in: Delivery Staff submits then amends; the auto list is read-only links; no typed task list", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const before = await readTodayCheckin(fixture.staff);
  expect(before.checkin, "the Delivery Staff has not checked in yet").toBeNull();
  // The earlier tests started tasks today, so the auto list holds them.
  expect(before.autoList.length).toBeGreaterThan(0);
  await openWorkAs(page, STAFF, DESKTOP);
  await expectReady(page);

  const card = checkinCard(page);
  await expect(card).toHaveAttribute("data-checkin-state", "open");
  await expect(card).toHaveAttribute("data-prompt-open", String(before.promptOpen));
  await expect(card.getByRole("heading", { level: 2, name: "Daily check-in" })).toBeVisible();
  const toggle = card.locator("[data-slot=checkin-toggle]");
  if ((await toggle.getAttribute("aria-expanded")) === "false") {
    await toggle.click();
  }
  // The five most recent changes show first; the rest open on request.
  const autoItems = card.locator("[data-slot=checkin-auto-item]");
  const autoIds = () => autoItems.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));
  expect(before.autoList.length).toBeGreaterThan(5);
  expect(await autoIds()).toEqual(before.autoList.slice(0, 5).map((entry) => entry.task.id));
  const showAll = card.getByRole("button", { name: "Show all task changes" });
  await expect(showAll).toHaveAttribute("aria-expanded", "false");
  await showAll.click();
  await expect(card.getByRole("button", { name: "Show fewer task changes" })).toHaveAttribute("aria-expanded", "true");
  expect(await autoIds()).toEqual(before.autoList.map((entry) => entry.task.id));
  for (const entry of before.autoList) {
    await expect(card.getByRole("link", { name: entry.task.title, exact: true })).toHaveAttribute(
      "href",
      `/app/work?task=${entry.task.id}`,
    );
  }
  // The note is the only typed field: no task inputs, no editable list.
  await expect(card.locator("textarea")).toHaveCount(1);
  await expect(card.locator("input, select, [contenteditable=true], [role=checkbox]")).toHaveCount(0);
  await expect(card.getByLabel("Note (optional)")).toBeVisible();

  // Submit fails once (connection refused): the note stays, the reason shows.
  const note = `Synthetic check-in: closed the start checks ${Date.now()}.`;
  await card.getByLabel("Note (optional)").fill(note);
  const putKeys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === CHECKIN_PATH) {
      putKeys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await page.route((url) => url.pathname === CHECKIN_PATH, (route) =>
    route.request().method() === "PUT" ? route.abort("connectionrefused") : route.fallback(), { times: 1 });
  await card.getByRole("button", { name: "Submit check-in" }).click();
  await expect(card.locator("[data-slot=checkin-error]")).toHaveText(
    "The save response was lost, so your check-in may already be saved. Your note is kept: choose Submit check-in to try again.",
  );
  await expect(card.locator("[data-slot=checkin-form]")).toHaveAttribute("data-checkin-failure", "form");
  await expect(card.getByLabel("Note (optional)")).toHaveValue(note);
  await snapshotWork(page, testInfo, "checkin-failed", [MOBILE, DESKTOP]);
  await page.setViewportSize(DESKTOP);

  await card.getByRole("button", { name: "Submit check-in" }).click();
  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  const submitted = await readTodayCheckin(fixture.staff);
  expect(submitted.checkin?.note).toBe(note);
  expect(submitted.checkin?.version).toBe(1);
  expect(putKeys).toHaveLength(2);
  expect(putKeys[1]).toBe(putKeys[0]);
  const receipt = card.locator("[data-slot=checkin-receipt]");
  await expect(receipt).toHaveText(`Checked in at ${wibTime(submitted.checkin!.createdAt)}`);
  await expect(receipt).toHaveText(/^Checked in at \d{2}:\d{2} WIB$/);
  await expect(receipt).toBeFocused();
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");
  await card.locator("[data-slot=checkin-toggle]").click();
  await expect(card.locator("[data-slot=checkin-note]")).toHaveText(note);
  await expect(card.locator("textarea")).toHaveCount(0);
  await expect(card).toHaveAttribute("data-prompt-open", "false");
  await snapshotWork(page, testInfo, "checkin-submitted", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);

  // Amend: the note is prefilled and focused; the save carries expectedVersion.
  await card.getByRole("button", { name: "Amend check-in" }).click();
  await expect(card).toHaveAttribute("data-checkin-state", "amending");
  const noteField = card.getByLabel("Note (optional)");
  await expect(noteField).toBeFocused();
  await expect(noteField).toHaveValue(note);
  // Cancel returns to the submitted view and to Amend.
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  await expect(card.getByRole("button", { name: "Amend check-in" })).toBeFocused();
  await card.getByRole("button", { name: "Amend check-in" }).click();
  const amendedNote = `${note} Amended: the drawer check is done too.`;
  await noteField.fill(amendedNote);
  const amendBody = page.waitForRequest((request) => request.method() === "PUT" && new URL(request.url()).pathname === CHECKIN_PATH);
  await card.getByRole("button", { name: "Save amendment" }).click();
  expect((await amendBody).postDataJSON()).toEqual({ note: amendedNote, expectedVersion: 1 });
  await expect(card).toHaveAttribute("data-checkin-state", "amended");
  const amended = await readTodayCheckin(fixture.staff);
  expect(amended.checkin?.version).toBe(2);
  expect(amended.checkin?.note).toBe(amendedNote);
  await expect(receipt).toHaveText(
    `Checked in at ${wibTime(amended.checkin!.createdAt)} · Amended at ${wibTime(amended.checkin!.updatedAt)}`,
  );
  await expect(card).toHaveAttribute("data-checkin-expanded", "false");
  await card.locator("[data-slot=checkin-toggle]").click();
  await expect(card.locator("[data-slot=checkin-note]")).toHaveText(amendedNote);
  await snapshotWork(page, testInfo, "checkin-amended", [MOBILE, DESKTOP]);
  await page.setViewportSize(DESKTOP);

  // An auto-list link opens the task drawer over My Work.
  const first = before.autoList[0]!;
  await card.getByRole("link", { name: first.task.title, exact: true }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/work?task=${first.task.id}`);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(card.getByRole("link", { name: first.task.title, exact: true })).toBeFocused();
  await expectNoRejectedPatterns(workMain(page));
  expect(unexpected(errors, [CHECKIN_PATH])).toEqual([]);
});

test("a check-in refused because another window checked in keeps the form disabled until today reloads, then carries the note", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const member = await createInvitedMember("staff");
  const memberApi = await openPersonaApi(member);
  try {
    await openWorkAs(page, member, DESKTOP);
    const card = checkinCard(page);
    await expect(card).toHaveAttribute("data-checkin-state", "open");
    const toggle = card.locator("[data-slot=checkin-toggle]");
    if ((await toggle.getAttribute("aria-expanded")) === "false") {
      await toggle.click();
    }
    const note = `Synthetic note typed before the other window ${Date.now()}.`;
    await card.getByLabel("Note (optional)").fill(note);

    // Another window checks in first.
    const elsewhere = await memberApi.put(CHECKIN_PATH, {
      headers: { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() },
      data: { note: "Synthetic note from the other window." },
    });
    expect(elsewhere.status(), await elsewhere.text()).toBe(201);

    // Hold the reload of today's check-in that the refusal starts.
    let reloadArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      reloadArrived = resolve;
    });
    let releaseReload!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseReload = resolve;
    });
    const isCheckin = (url: URL) => url.pathname === CHECKIN_PATH;
    const holdReload = async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      reloadArrived();
      await released;
      return route.fallback();
    };
    const puts: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && new URL(request.url()).pathname === CHECKIN_PATH) puts.push(request.postDataJSON());
    });
    await page.route(isCheckin, holdReload);

    await card.getByRole("button", { name: "Submit check-in" }).click();
    await arrived;
    // While today reloads, the stale form cannot send anything.
    const form = card.locator("[data-slot=checkin-form]");
    await expect(form).toHaveAttribute("data-checkin-reloading", "true");
    await expect(card.getByRole("button", { name: "Reloading…" })).toBeDisabled();
    await expect(card.getByLabel("Note (optional)")).toBeDisabled();
    await expect(card).toHaveAttribute("data-checkin-state", "open");
    await expect(card.locator("[data-slot=checkin-note]")).toHaveCount(0);
    expect(puts).toEqual([{ note }]);

    releaseReload();
    await page.unroute(isCheckin, holdReload);
    // Reloaded: the note is carried into an amendment of the other window's check-in.
    await expect(card).toHaveAttribute("data-checkin-state", "amending");
    await expect(form).not.toHaveAttribute("data-checkin-reloading", "true");
    await expect(card.getByLabel("Note (optional)")).toHaveValue(note);
    await expect(card.locator("[data-slot=checkin-error]")).toHaveText(
      "You already checked in today in another window. Your note is kept: save it as an amendment, or cancel.",
    );
    const amendBody = page.waitForRequest(
      (request) => request.method() === "PUT" && new URL(request.url()).pathname === CHECKIN_PATH,
    );
    await card.getByRole("button", { name: "Save amendment" }).click();
    expect((await amendBody).postDataJSON()).toEqual({ note, expectedVersion: 1 });
    await expect(card).toHaveAttribute("data-checkin-state", "amended");
    expect((await readTodayCheckin(memberApi)).checkin?.note).toBe(note);
  } finally {
    await memberApi.dispose();
  }
  expect(errors).toEqual([]);
});

test("Delivery Director: Needs my review comes first and holds the review queue, with Open and no Start", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await openWorkAs(page, DIRECTOR, DESKTOP);
  await expectReady(page);
  const work = await readMyWork(fixture.director);
  const review = work.groups.find((group) => group.group === "review")!;
  expect(review.items.length).toBeGreaterThan(0);
  expect(filledGroups(work)[0]).toBe("review");
  await expectGroupsMatch(page, work);

  const section = workMain(page).locator("[data-work-group-section=review]");
  await expect(section.getByRole("heading", { level: 2 })).toHaveText("Needs my review");
  // The seeded Delivery task waiting in review (`delivery-04`).
  await expect(section.locator("[data-peek-trigger]", { hasText: "(delivery-04)" })).toHaveCount(1);
  await expect(section.locator("[data-slot=task-status]").first()).toHaveText("In review");
  await expect(section.getByRole("button", { name: /^Start/ })).toHaveCount(0);
  await expect(section.getByRole("link", { name: /^Open/ })).toHaveCount(review.items.length);
  await expectNoRejectedPatterns(workMain(page));
  await snapshotWork(page, testInfo, "director", GATE_VIEWPORTS);
  expect(errors).toEqual([]);
});

test("390 px: kit cards with 44 px actions, a full-screen drawer that returns focus, no sideways scroll", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  await openWorkAs(page, STAFF, MOBILE);
  await expectReady(page);
  const work = await readMyWork(fixture.staff);
  await expect(workMain(page)).toHaveAttribute("data-my-work-layout", "cards");
  await expect(workMain(page).locator("[data-slot=task-card]")).toHaveCount(workIds(work).length);
  await expect(workMain(page).locator("[data-slot=task-row]")).toHaveCount(0);
  await expectGroupsMatch(page, work);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);

  const ready = work.groups.flatMap((group) => group.items).find((entry) => entry.status === "ready")!;
  const card = item(page, ready.id);
  for (const control of [startButton(card), card.getByRole("link", { name: /^Open/ })]) {
    const box = await control.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await titleButton(card).click();
  const drawer = sheet(page);
  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  expect(box?.width).toBe(MOBILE.width);
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(titleButton(card)).toBeFocused();
  expect(errors).toEqual([]);
});

test("states: loading, nothing assigned, the prompted check-in, all caught up, truncated, and a failed load with Retry", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);

  // A new member: nothing assigned, no task change today; the 16:30 WIB
  // prompt (served from the real response with `promptOpen` set) adds the
  // blue border and the prompt line.
  const member = await createInvitedMember("staff");
  // One predicate and handler pair: `unroute` matches the registered
  // predicate by identity, so a fresh arrow function would leave it active.
  const isCheckinToday = (url: URL) => url.pathname === CHECKIN_PATH;
  const forcePrompt = async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    return route.fulfill({ response, json: { ...body, promptOpen: true } });
  };
  await page.route(isCheckinToday, forcePrompt);
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), member);
  const held = await holdNextRequest(page, WORK_PATH);
  await page.goto("/app/work");
  await held.arrived;
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "loading");
  await expect(workMain(page).locator("[aria-busy=true]").first()).toBeVisible();
  await settle(page);
  await saveUiGateSnapshot(page, GATE_GROUP, "loading");
  await held.release();
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "nothing-assigned");
  await expect(workMain(page)).toContainText("Nothing assigned to you");
  const card = checkinCard(page);
  await expect(card).toHaveAttribute("data-checkin-state", "open");
  await expect(card).toHaveAttribute("data-prompt-open", "true");
  await expect(card.locator("[data-slot=checkin-prompt]")).toHaveText(
    "It is past 16:30 WIB. Check in before you finish today.",
  );
  await expect(card).toHaveCSS("border-top-color", MY_WORK_BLUE);
  await expect(card.locator("[data-slot=checkin-auto-list-empty]")).toBeVisible();
  await snapshotWork(page, testInfo, "nothing-assigned", GATE_VIEWPORTS);
  await page.context().clearCookies();

  // The Delivery Staff with review, overdue and due-today emptied and
  // `truncated` set (her real response, reshaped): all caught up, truncated.
  await page.route(
    (url) => url.pathname === WORK_PATH,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as WorkResponse;
      const groups = body.groups.map((group) =>
        ["review", "overdue", "today"].includes(group.group) ? { ...group, items: [] } : group,
      );
      return route.fulfill({ response, json: { ...body, groups, truncated: true } });
    },
  );
  await openWorkAs(page, STAFF, DESKTOP);
  await expectReady(page);
  // The prompt override stays on: the Delivery Staff checked in earlier in
  // this file, so `promptOpen: true` beside a stored check-in shows no prompt.
  const checkedIn = checkinCard(page);
  await expect(checkedIn).toHaveAttribute("data-checkin-state", /^(submitted|amended)$/);
  await expect(checkedIn).toHaveAttribute("data-prompt-open", "false");
  await expect(checkedIn.locator("[data-slot=checkin-prompt]")).toHaveCount(0);
  await expect(workMain(page).locator("[data-slot=my-work-caught-up]")).toHaveText(
    "All caught up: nothing waits for your review, is overdue or is due today.",
  );
  await expect(workMain(page).locator("[data-slot=my-work-truncated]")).toBeVisible();
  await expect(workMain(page).locator("[data-work-group-section=overdue]")).toHaveCount(0);
  await snapshotWork(page, testInfo, "caught-up-truncated", [MOBILE, DESKTOP]);
  await page.unroute((url) => url.pathname === WORK_PATH);
  await page.unroute(isCheckinToday, forcePrompt);

  // A failed load (after the client's three retries): the error state with a
  // user-initiated Retry.
  await page.setViewportSize(DESKTOP);
  const refuseWork = (url: URL) => url.pathname === WORK_PATH;
  await page.route(refuseWork, (route) => route.abort("connectionrefused"));
  await page.reload();
  await expect(workMain(page)).toHaveAttribute("data-my-work-state", "error", { timeout: 20_000 });
  await expect(workMain(page).getByRole("alert")).toContainText("My Work could not be loaded.");
  await settle(page);
  await saveUiGateSnapshot(page, GATE_GROUP, "load-failed");
  await page.unroute(refuseWork);
  await workMain(page).getByRole("button", { name: "Retry" }).click();
  await expectReady(page);
  expect(unexpected(errors, [WORK_PATH])).toEqual([]);
});
