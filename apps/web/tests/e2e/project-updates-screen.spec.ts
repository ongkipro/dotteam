import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { delayRenders } from "./helpers/late-renders";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  userIdOf,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { findProject } from "./project-overview-fixture";
import { addDays as addCalendarDays, createUpdatesTeamFixture, readThread, wibTodayDate } from "./project-updates-fixture";

// TASK-069: UI-04 project Updates tab and the `/app/updates` roll-up with the
// seeded personas (seed v2, TASK-066). Expected rows come from the persona's
// own API in the same test (suggestions, drafts, feed, check-ins), never from
// hard-coded seed counts or dates: the seed runs relative to today in WIB and
// other suites in the run add records. `gate:project-updates` gates the
// snapshots this suite writes to `design/compare/ui-gate/project-updates`.
// TASK-093: the assigned-comment lifecycle on an update, the Handovers link,
// and the Weekly summary tab with the leader-only Missing check-ins, all on a
// fresh team and project (`project-updates-fixture.ts`); every count is
// compared with the same reader's API answer. With
// `PROJECT_UPDATES_EVIDENCE_DIR` set (for example `docs/evidence/task-093`)
// the narrow and wide PNGs are written there too, so an ordinary run never
// rewrites tracked evidence.

const GATE_GROUP = "project-updates";
const EVIDENCE_DIR = process.env.PROJECT_UPDATES_EVIDENCE_DIR;
const MOBILE = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [MOBILE, DESKTOP, WIDE] as const;
type Viewport = { width: number; height: number };

const STAFF = SEED_E2E_PERSONAS.staffDelivery;
const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const STAFF_OPS = SEED_E2E_PERSONAS.staffOps;
const STAFF_ENGINEERING = SEED_E2E_PERSONAS.staffEngineering;
/** The bulk Delivery project of seed v2: accepted tasks, open blockers, an amended update. */
const DELIVERY_PROJECT = "Client Portal Refresh";
/** A Delivery project without tasks or updates. */
const EMPTY_PROJECT = "Brand Guidelines Rollout";
/** Seed v2 accepts `delivery-05` (the first `done` shape of the Delivery run). */
const SEEDED_ACCEPTED_TASK = /\(delivery-05\)$/;
const SEEDED_CHECKIN_NOTE = "Synthetic seed: moved my tasks forward today.";
const MIN_TOUCH_PX = 44;

interface SuggestedTask {
  task: { id: string; title: string };
}
interface Suggestions {
  completedTasks: SuggestedTask[];
  openBlockers: { id: string; task: { id: string; title: string } }[];
}
interface UpdateRow {
  id: string;
  summary: string;
  version: number;
  status: "draft" | "posted";
  author: { id: string; name: string };
  completedTasks: { id: string; title: string }[];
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

/** The composer's default period: the seven WIB days ending today. */
function defaultPeriod(): { periodStart: string; periodEnd: string } {
  const today = wibToday();
  return { periodStart: addDays(today, -6), periodEnd: today };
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

async function suggestionsFor(persona: Persona, projectId: string): Promise<Suggestions> {
  return withApi(persona, async (api) => {
    const { periodStart, periodEnd } = defaultPeriod();
    const response = await api.get(
      `/api/v1/projects/${encodeURIComponent(projectId)}/updates/suggestions?periodStart=${periodStart}&periodEnd=${periodEnd}`,
    );
    expect(response.status(), "suggestions").toBe(200);
    return (await response.json()) as Suggestions;
  });
}

async function listUpdates(api: APIRequestContext, pathname: string): Promise<UpdateRow[]> {
  const response = await api.get(pathname);
  expect(response.status(), pathname).toBe(200);
  return ((await response.json()) as { items: UpdateRow[] }).items;
}

function updatesMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/projects/$projectId/updates']");
}

function rollupMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/updates']");
}

function composer(page: Page): Locator {
  return page.locator("[data-slot=update-composer]");
}

function entry(page: Page, updateId: string): Locator {
  return page.locator(`article[data-update-id="${updateId}"]`);
}

async function openAs(page: Page, persona: Persona, pathname: string, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(pathname);
}

async function expectPageFits(page: Page): Promise<void> {
  await expect(page.locator("main")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** Rejected by the visual contract: chat bubbles, KPI tiles, a client-publish label. */
async function expectNoRejectedPatterns(main: Locator): Promise<void> {
  expect(await main.innerText()).not.toMatch(/publish to client|client view|shared with client/i);
  await expect(main.locator("[data-slot=chart], svg[role=img], canvas")).toHaveCount(0);
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  await expect(main.getByRole("meter")).toHaveCount(0);
}

/** The only typed fields are Summary, Active work and Next steps (plus the two period dates): never a completed-work field. */
async function expectOnlyNarrativeTextFields(form: Locator): Promise<void> {
  await expect(form.locator("textarea")).toHaveCount(3);
  expect(
    await form.locator("textarea").evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLTextAreaElement).labels?.[0]?.textContent ?? ""),
    ),
  ).toEqual(["Summary", "Active work (optional)", "Next steps (optional)"]);
  expect(
    await form.locator("input").evaluateAll((nodes) => nodes.map((node) => (node as HTMLInputElement).type)),
  ).toEqual(["date", "date"]);
  await expect(form.locator("[contenteditable]")).toHaveCount(0);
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

async function snapshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  viewports: readonly Viewport[] = GATE_VIEWPORTS,
): Promise<void> {
  const evidenceWidths = new Set([viewports[0]?.width, viewports.at(-1)?.width]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await expectPageFits(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await page.screenshot({
        path: path.join(EVIDENCE_DIR, `project-updates-${name}-${viewport.width}.png`),
        fullPage: true,
      });
    }
  }
  await page.setViewportSize(DESKTOP);
}

let deliveryProjectId = "";
let postedUpdateId = "";
let amendedSummary = "";

test("Staff drafts from the suggestions (accepted task pre-checked, removable), saves, posts and amends with history", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  deliveryProjectId = await projectIdOf(STAFF, DELIVERY_PROJECT);
  const suggestions = await suggestionsFor(STAFF, deliveryProjectId);
  const accepted = suggestions.completedTasks.find((suggestion) => SEEDED_ACCEPTED_TASK.test(suggestion.task.title));
  expect(accepted, "the seeded accepted task is suggested").toBeDefined();
  expect(suggestions.completedTasks.length).toBeGreaterThanOrEqual(2);
  expect(suggestions.openBlockers.length).toBeGreaterThan(0);
  const staffId = await withApi(STAFF, userIdOf);

  await openAs(page, STAFF, `/app/projects/${encodeURIComponent(deliveryProjectId)}/updates`);
  const main = updatesMain(page);
  await expect(main).toHaveAttribute("data-updates-state", "ready");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Updates"]);
  await expect(main.locator("[data-slot=updates-project-name]")).toHaveText(DELIVERY_PROJECT);
  // Reading order: open blockers (live references) above the feed.
  expect(
    await main.locator("[data-updates-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-updates-section"))),
  ).toEqual(["blockers", "feed"]);
  const blockers = main.locator("[data-updates-section=blockers] [data-blocker-id]");
  await expect(blockers).toHaveCount(Math.min(10, suggestions.openBlockers.length));
  await expect(blockers.first().getByRole("link")).toHaveAttribute(
    "href",
    `/app/tasks/${suggestions.openBlockers[0]!.task.id}`,
  );
  // The seeded amended update of the Delivery Director: "Amended" with its time.
  const seededAmended = main.locator("article[data-update-amended=true]").first();
  await expect(seededAmended.locator("[data-slot=update-amended]")).toContainText(/^Amended [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB$/);
  await expectNoRejectedPatterns(main);
  await snapshot(page, testInfo, "feed-staff");

  // The composer: completed tasks are checkboxes from the records, all pre-checked; no free-text completed field.
  await main.getByRole("button", { name: "Write update" }).click();
  const form = composer(page);
  await expect(form).toHaveAttribute("data-composer-mode", "new");
  await expect(form.getByRole("heading", { name: "New update" })).toBeFocused();
  const options = form.locator("[data-task-option]");
  await expect(options).toHaveCount(suggestions.completedTasks.length);
  expect(await options.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-option")))).toEqual(
    suggestions.completedTasks.map((suggestion) => suggestion.task.id),
  );
  for (const checkbox of await form.getByRole("checkbox").all()) {
    await expect(checkbox).toBeChecked();
  }
  await expect(form.getByRole("checkbox", { name: accepted!.task.title })).toBeChecked();
  await expectOnlyNarrativeTextFields(form);
  await expect(form.locator("[data-slot=update-referenced-blockers] li")).toHaveCount(suggestions.openBlockers.length);

  // Remove one suggestion (not the seeded accepted task) by keyboard.
  const removed = suggestions.completedTasks.find((suggestion) => suggestion.task.id !== accepted!.task.id)!;
  const removedBox = form.getByRole("checkbox", { name: removed.task.title });
  await removedBox.focus();
  await page.keyboard.press("Space");
  await expect(removedBox).not.toBeChecked();

  const run = randomUUID().slice(0, 8);
  const summary = `Synthetic e2e ${run}: the portal copy is ready for review.`;
  await form.getByLabel("Summary").fill(summary);
  await form.getByLabel(/^Active work/).fill("Help centre articles.");
  await form.getByLabel(/^Next steps/).fill("Close the open blockers.");
  await form.getByRole("button", { name: "Save draft" }).click();
  await expect(form).toHaveAttribute("data-composer-state", "draft-saved");
  await expect(form.locator("[data-slot=update-composer-status]")).toContainText(
    /^Draft saved [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} WIB\. Only you can see it until you post it\.$/,
  );
  await expect(form).toHaveAttribute("data-composer-mode", "draft");

  // The saved draft holds exactly the checked task references, and only its author sees it.
  const draft = await withApi(STAFF, async (api) =>
    (await listUpdates(api, `/api/v1/projects/${deliveryProjectId}/updates?status=draft`)).find((row) => row.summary === summary),
  );
  expect(draft, "the saved draft").toBeDefined();
  expect(draft!.completedTasks.map((task) => task.id).sort()).toEqual(
    suggestions.completedTasks.map((suggestion) => suggestion.task.id).filter((id) => id !== removed.task.id).sort(),
  );
  const directorDrafts = await withApi(DIRECTOR, (api) =>
    listUpdates(api, `/api/v1/projects/${deliveryProjectId}/updates?status=draft`),
  );
  expect(directorDrafts.map((row) => row.id)).not.toContain(draft!.id);
  // The open draft is not listed twice under Your drafts.
  await expect(main.locator(`[data-draft-id="${draft!.id}"]`)).toHaveCount(0);
  await snapshot(page, testInfo, "draft-saved");

  // Post: the composer closes, focus returns to Write update, and the update leads the feed.
  await delayRenders(page);
  await form.getByRole("button", { name: "Post update" }).click();
  await expect(form).toHaveCount(0);
  await expect(main.locator("[data-slot=updates-notice]")).toHaveText("Update posted.");
  await expect(main.getByRole("button", { name: "Write update" })).toBeFocused();
  postedUpdateId = draft!.id;
  const posted = entry(page, postedUpdateId);
  await expect(main.locator("[data-slot=update-feed] article").first()).toHaveAttribute("data-update-id", postedUpdateId);
  await expect(posted.locator("[data-slot=update-summary]")).toHaveText(summary);
  await expect(posted.locator("[data-slot=update-author]")).toHaveText(STAFF.name);
  await expect(posted).toHaveAttribute("data-update-amended", "false");
  await expect(posted.getByRole("link", { name: accepted!.task.title })).toHaveAttribute(
    "href",
    `/app/tasks/${accepted!.task.id}`,
  );
  await expect(posted.getByRole("link", { name: removed.task.title })).toHaveCount(0);
  await expect(posted.getByRole("button", { name: "Amend" })).toBeVisible();
  // Another author's update offers no Amend to this member.
  const othersEntries = main.locator("article[data-update-id]").filter({ hasNotText: STAFF.name });
  if ((await othersEntries.count()) > 0) {
    await expect(othersEntries.first().getByRole("button", { name: "Amend" })).toHaveCount(0);
  }
  await snapshot(page, testInfo, "posted");

  // Amend: a new revision; "Amended" appears with the revision history.
  await posted.getByRole("button", { name: "Amend" }).click();
  const amend = posted.locator("[data-slot=update-composer]");
  await expect(amend).toHaveAttribute("data-composer-mode", "amend");
  await expect(amend.getByRole("heading", { name: "Amend update" })).toBeFocused();
  await expect(amend.getByRole("checkbox", { name: accepted!.task.title })).toBeChecked();
  await expect(amend.getByRole("checkbox", { name: removed.task.title })).not.toBeChecked();
  amendedSummary = `${summary} Amended: the settings flow too.`;
  await amend.getByLabel("Summary").fill(amendedSummary);
  await amend.getByRole("button", { name: "Save amendment" }).click();
  await expect(amend).toHaveCount(0);
  await expect(posted).toHaveAttribute("data-update-amended", "true");
  await expect(posted.locator("[data-slot=update-summary]")).toHaveText(amendedSummary);
  await expect(posted.locator("[data-slot=update-amended]")).toContainText(/^Amended /);
  await expect(posted.getByRole("button", { name: "Amend" })).toBeFocused();
  const revisionsButton = posted.getByRole("button", { name: "Revisions (2)" });
  await revisionsButton.click();
  await expect(posted.getByRole("button", { name: "Hide revisions" })).toHaveAttribute("aria-expanded", "true");
  const revisions = posted.locator("[data-slot=update-revisions] li");
  await expect(revisions).toHaveCount(2);
  await expect(revisions.nth(0)).toHaveAttribute("data-revision", "2");
  await expect(revisions.nth(0)).toContainText(amendedSummary);
  await expect(revisions.nth(1)).toHaveAttribute("data-revision", "1");
  await expect(revisions.nth(1)).toContainText("Posted");
  await expect(revisions.nth(1)).toContainText(summary);
  const stored = await withApi(STAFF, (api) => api.get(`/api/v1/updates/${postedUpdateId}`).then((r) => r.json()));
  expect((stored as { update: { revisionCount: number; author: { id: string } } }).update.revisionCount).toBe(2);
  expect((stored as { update: { author: { id: string } } }).update.author.id).toBe(staffId);
  await snapshot(page, testInfo, "amended");

  // 390 px: the composer controls and the entry actions are 44 px targets.
  await page.setViewportSize(MOBILE);
  await settle(page);
  expect((await main.getByRole("button", { name: "Write update" }).boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  expect((await posted.getByRole("button", { name: "Amend" }).boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await expectPageFits(page);
  expect(errors).toEqual([]);
});

test("a comment with a mention on the posted update (kit CommentThread and PersonPicker by keyboard)", async ({ page }, testInfo) => {
  test.skip(postedUpdateId === "", "needs the update posted by the previous test");
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, STAFF, `/app/projects/${encodeURIComponent(deliveryProjectId)}/updates`);
  const posted = entry(page, postedUpdateId);
  await posted.getByRole("button", { name: "Comments" }).click();
  const thread = posted.locator("[data-slot=comment-thread]");
  await expect(thread).toContainText("No comments yet.");
  const body = `Synthetic e2e comment ${randomUUID().slice(0, 8)}: please check the copy.`;
  await thread.getByLabel("Comment", { exact: true }).fill(`${body} `);
  const picker = thread.getByRole("combobox", { name: "Mention someone" });
  await picker.focus();
  await page.keyboard.type("Dara");
  await expect(thread.getByRole("option", { name: DIRECTOR.name })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(thread.getByRole("list", { name: "Mentioned people" })).toContainText(`@${DIRECTOR.name}`);
  await expect(thread.getByLabel("Comment", { exact: true })).toHaveValue(`${body} @${DIRECTOR.name} `);
  await thread.getByRole("button", { name: "Post comment" }).click();
  const comment = thread.locator("ol[aria-label='Comment threads'] > li").last();
  await expect(comment).toContainText(body);
  await expect(comment).toContainText(STAFF.name);
  await expect(comment).toContainText(`@${DIRECTOR.name}`);
  await snapshot(page, testInfo, "comment-mention");

  // The mentioned Director gets a `mentioned` inbox item on this update.
  const mentions = await withApi(DIRECTOR, async (api) => {
    const response = await api.get("/api/v1/inbox?tab=updates&limit=100");
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: { kind: string; update: { id: string } | null }[] }).items;
  });
  expect(mentions.some((item) => item.kind === "mentioned" && item.update?.id === postedUpdateId)).toBe(true);
  expect(errors).toEqual([]);
});

test("conflict: a draft changed elsewhere shows the conflict state, and Load latest version reloads it", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = deliveryProjectId || (await projectIdOf(STAFF, DELIVERY_PROJECT));
  const run = randomUUID().slice(0, 8);
  const original = `Synthetic e2e ${run}: draft opened in two tabs.`;
  const elsewhere = `Synthetic e2e ${run}: changed in the other tab.`;
  const draft = await withApi(STAFF, async (api) => {
    const response = await api.post(`/api/v1/projects/${projectId}/updates`, {
      headers: commandHeaders(),
      data: { ...defaultPeriod(), summary: original },
    });
    expect(response.status(), "draft create").toBe(201);
    return ((await response.json()) as { update: UpdateRow }).update;
  });

  await openAs(page, STAFF, `/app/projects/${encodeURIComponent(projectId)}/updates`);
  const main = updatesMain(page);
  const row = main.locator(`[data-draft-id="${draft.id}"]`);
  await row.getByRole("button", { name: "Continue editing" }).click();
  const form = composer(page);
  await expect(form).toHaveAttribute("data-composer-mode", "draft");
  await expect(form.getByLabel("Summary")).toHaveValue(original);

  // The other tab saves first.
  await withApi(STAFF, async (api) => {
    const response = await api.patch(`/api/v1/updates/${draft.id}`, {
      headers: commandHeaders(),
      data: { expectedVersion: draft.version, summary: elsewhere },
    });
    expect(response.status(), "edit elsewhere").toBe(200);
  });
  await form.getByLabel("Summary").fill(`${original} Edited here.`);
  await form.getByRole("button", { name: "Save draft" }).click();
  await expect(form).toHaveAttribute("data-composer-state", "conflict");
  await expect(form.getByRole("alert")).toContainText("changed in another tab or device");
  await expect(form.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await expect(form.getByRole("button", { name: "Post update" })).toBeDisabled();
  await snapshot(page, testInfo, "conflict");

  await form.getByRole("button", { name: "Load latest version" }).click();
  await expect(form).toHaveAttribute("data-composer-state", "editing");
  await expect(form.getByLabel("Summary")).toHaveValue(elsewhere);
  await form.getByRole("button", { name: "Close" }).click();
  await expect(form).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Continue editing" })).toBeFocused();
  expect(errors).toEqual([]);
});

test("no updates and empty suggestions on a project without tasks", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const projectId = await projectIdOf(DIRECTOR, EMPTY_PROJECT);
  const suggestions = await suggestionsFor(DIRECTOR, projectId);
  expect(suggestions.completedTasks).toEqual([]);
  const posted = await withApi(DIRECTOR, (api) => listUpdates(api, `/api/v1/projects/${projectId}/updates`));
  expect(posted).toEqual([]);

  await openAs(page, DIRECTOR, `/app/projects/${encodeURIComponent(projectId)}/updates`);
  const main = updatesMain(page);
  await expect(main).toHaveAttribute("data-updates-state", "empty");
  await expect(main.locator("[data-updates-section=feed]")).toContainText("No updates yet");
  await expect(main.locator("[data-updates-section=blockers]")).toContainText("No open blockers.");
  await expectNoRejectedPatterns(main);
  await snapshot(page, testInfo, "no-updates");

  await main.getByRole("button", { name: "Write update" }).click();
  const form = composer(page);
  await expect(form.locator("[data-slot=update-no-suggestions]")).toHaveText("No task was accepted as done in this period.");
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await expectOnlyNarrativeTextFields(form);
  // A post without a summary is stopped in the browser, with the reason on the field.
  await form.getByRole("button", { name: "Post update" }).click();
  await expect(form.getByLabel("Summary")).toHaveAttribute("aria-invalid", "true");
  await expect(form).toContainText("Write a summary.");
  await snapshot(page, testInfo, "empty-suggestions");
  await form.getByRole("button", { name: "Close" }).click();
  const after = await withApi(DIRECTOR, (api) => listUpdates(api, `/api/v1/projects/${projectId}/updates?status=draft`));
  expect(after).toEqual([]);
  expect(errors).toEqual([]);
});

test("roll-up: the Delivery Director sees the posted update and Ops Staff does not; My check-ins read the check-in records", async ({
  page,
}, testInfo) => {
  test.skip(postedUpdateId === "", "needs the update posted by the first test");
  const errors = collectUnexpectedPageErrors(page);

  await openAs(page, DIRECTOR, "/app/updates");
  const main = rollupMain(page);
  await expect(main).toHaveAttribute("data-rollup-state", "ready");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Updates"]);
  const feedIds = await withApi(DIRECTOR, (api) => listUpdates(api, "/api/v1/updates"));
  const shown = main.locator("[data-rollup-section=feed] article[data-update-id]");
  expect(await shown.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-update-id")))).toEqual(
    feedIds.map((row) => row.id),
  );
  const rolled = entry(page, postedUpdateId);
  await expect(rolled.locator("[data-slot=update-summary]")).toHaveText(amendedSummary);
  await expect(rolled.locator("[data-slot=update-project]")).toHaveText(DELIVERY_PROJECT);
  await expect(rolled.locator("[data-slot=update-project]")).toHaveAttribute(
    "href",
    `/app/projects/${deliveryProjectId}/updates`,
  );
  await expect(rolled).toHaveAttribute("data-update-amended", "true");
  // Read only here: no composer and no Amend.
  await expect(main.getByRole("button", { name: "Write update" })).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Amend" })).toHaveCount(0);
  const checkins = main.locator("[data-rollup-section=checkins]");
  await expect(checkins.getByRole("heading", { name: "My check-ins" })).toBeVisible();
  await expect(checkins).toContainText("No check-ins yet");
  await expectNoRejectedPatterns(main);
  await snapshot(page, testInfo, "rollup-director");

  // Ops Staff: the Delivery update is not in the roll-up (TASK-050 scope).
  await page.context().clearCookies();
  await openAs(page, STAFF_OPS, "/app/updates");
  await expect(rollupMain(page)).toHaveAttribute("data-rollup-state", /^(empty|ready)$/);
  await expect(entry(page, postedUpdateId)).toHaveCount(0);
  await expect(rollupMain(page)).not.toContainText(DELIVERY_PROJECT);
  const opsFeed = await withApi(STAFF_OPS, (api) => listUpdates(api, "/api/v1/updates"));
  expect(opsFeed.map((row) => row.id)).not.toContain(postedUpdateId);
  await snapshot(page, testInfo, "rollup-ops-staff");

  // Engineering Staff: My check-ins lists the seeded check-in, read from the same records as the API.
  await page.context().clearCookies();
  await openAs(page, STAFF_ENGINEERING, "/app/updates");
  const engineering = rollupMain(page).locator("[data-rollup-section=checkins]");
  const engineeringId = await withApi(STAFF_ENGINEERING, userIdOf);
  const records = await withApi(STAFF_ENGINEERING, async (api) => {
    const response = await api.get(`/api/v1/checkins?userId=${engineeringId}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: { id: string; note: string }[] }).items;
  });
  expect(records.map((record) => record.note)).toContain(SEEDED_CHECKIN_NOTE);
  await expect(engineering.locator("[data-checkin-id]")).toHaveCount(records.length);
  await expect(engineering).toContainText(SEEDED_CHECKIN_NOTE);
  await snapshot(page, testInfo, "rollup-checkins");
  expect(errors).toEqual([]);
});

// TASK-093 -------------------------------------------------------------------

interface WeeklySummaryAnswer {
  weekStart: string;
  weekEnd: string;
  isCurrentWeek: boolean;
  computedAt: string;
  basis: string;
  projectCount: number;
  tasks: { completed: number; created: number; dueInWeek: number };
  updates: { posted: number };
  blockers: { raised: number; resolved: number };
  handovers: { offered: number; acknowledged: number; escalated: number };
  milestones: { verified: number; dueInWeek: number };
  staleProjects: { count: number; items: { id: string; name: string }[] };
}

interface MissingCheckinsAnswer {
  date: string;
  disclaimer: string;
  scopedMemberCount: number;
  submittedCount: number;
  items: { user: { id: string; name: string } }[];
}

const MISSING_CHECKINS_COPY = "Coordination check only — not an employee performance metric";
/** Ranking or scoring wording the Missing check-ins section must never use (AC-15). */
const PERFORMANCE_WORDING = /\b(rank|ranking|ranked|score|scored|leaderboard|productivity|top performer|worst|best)\b/i;

async function weeklySummaryOf(persona: Persona, weekStart?: string): Promise<WeeklySummaryAnswer> {
  return withApi(persona, async (api) => {
    const response = await api.get(`/api/v1/weekly-summary${weekStart ? `?weekStart=${weekStart}` : ""}`);
    expect(response.status(), "weekly summary").toBe(200);
    return ((await response.json()) as { summary: WeeklySummaryAnswer }).summary;
  });
}

async function missingCheckinsOf(persona: Persona, date?: string): Promise<MissingCheckinsAnswer> {
  return withApi(persona, async (api) => {
    const response = await api.get(`/api/v1/checkins/missing${date ? `?date=${date}` : ""}`);
    expect(response.status(), "missing check-ins").toBe(200);
    return ((await response.json()) as { missingCheckins: MissingCheckinsAnswer }).missingCheckins;
  });
}

/** The counts of the summary band, keyed like `data-summary-count`. */
function expectedCounts(summary: WeeklySummaryAnswer): Record<string, string> {
  return {
    "tasks.completed": String(summary.tasks.completed),
    "tasks.created": String(summary.tasks.created),
    "tasks.dueInWeek": String(summary.tasks.dueInWeek),
    "updates.posted": String(summary.updates.posted),
    "blockers.raised": String(summary.blockers.raised),
    "blockers.resolved": String(summary.blockers.resolved),
    "handovers.offered": String(summary.handovers.offered),
    "handovers.acknowledged": String(summary.handovers.acknowledged),
    "handovers.escalated": String(summary.handovers.escalated),
    "milestones.verified": String(summary.milestones.verified),
    "milestones.dueInWeek": String(summary.milestones.dueInWeek),
  };
}

async function shownCounts(main: Locator): Promise<Record<string, string>> {
  const pairs = await main
    .locator("[data-summary-count]")
    .evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-summary-count") ?? "", node.textContent ?? ""]));
  return Object.fromEntries(pairs);
}

async function expectSummaryMatches(main: Locator, summary: WeeklySummaryAnswer): Promise<void> {
  await expect(main.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "ready");
  await expect.poll(() => shownCounts(main)).toEqual(expectedCounts(summary));
  await expect(main.locator("[data-slot=summary-project-count]")).toHaveText(
    `${summary.projectCount} ${summary.projectCount === 1 ? "project" : "projects"}`,
  );
  await expect(main.locator("[data-slot=summary-computed-at]")).toHaveText(/ WIB$/);
  await expect(main.locator("[data-slot=summary-basis]")).toContainText(summary.basis);
  expect(
    await main.locator("[data-stale-project-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-stale-project-id"))),
  ).toEqual(summary.staleProjects.items.map((item) => item.id));
}

function mondayOf(date: string): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addCalendarDays(date, weekday === 0 ? -6 : 1 - weekday);
}

test("assigned comment on an update: assign, acknowledge, resolve, reopen with a reason, 409 reload, one key per dialog; the update is unchanged", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createUpdatesTeamFixture();
  const updatePath = `/api/v1/updates/${encodeURIComponent(fixture.update.id)}`;
  const before = await withApi(fixture.lead, (api) => api.get(updatePath).then((response) => response.json()));

  await openAs(page, fixture.lead, `/app/projects/${encodeURIComponent(fixture.project.id)}/updates`);
  const main = updatesMain(page);
  await expect(main).toHaveAttribute("data-updates-state", "ready");
  // The Handovers tab of the same project, one link away.
  await expect(main.locator("[data-slot=updates-handovers-link]")).toHaveAttribute(
    "href",
    `/app/projects/${fixture.project.id}/handovers`,
  );
  const posted = entry(page, fixture.update.id);
  await posted.getByRole("button", { name: "Comments" }).click();
  const bar = posted.locator(`[data-slot=assigned-comment-bar][data-comment-id="${fixture.commentId}"]`);
  await expect(bar).toHaveAttribute("data-assignment", "none");
  await expect(bar).toContainText("Not assigned");
  const leadThread = await withApi(fixture.lead, (api) => readThread(api, fixture.update.id, fixture.commentId));
  expect(leadThread.allowedActions).toEqual({ assign: true, acknowledge: false, resolve: false, reopen: false });
  expect(await bar.locator("[data-action]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-action")))).toEqual([
    "assign",
  ]);

  // Assign through the dialog with the project people picker (keyboard).
  const assignKeys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/comments\/[^/]+\/assign$/.test(new URL(request.url()).pathname)) {
      assignKeys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await bar.getByRole("button", { name: "Assign" }).click();
  const dialog = page.locator("[data-comment-assignment-dialog=assign]");
  await expect(dialog.getByRole("heading", { name: "Assign comment" })).toBeVisible();
  await snapshot(page, testInfo, "assign-dialog");
  const picker = dialog.getByRole("combobox", { name: "Assignee" });
  await picker.focus();
  await page.keyboard.type(fixture.assignee.name.slice(-8));
  await expect(dialog.getByRole("option", { name: fixture.assignee.name })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(dialog.locator("[data-slot=assignment-assignee]")).toHaveText(`Assign to ${fixture.assignee.name}`);
  await dialog.getByRole("button", { name: "Assign" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bar).toHaveAttribute("data-assignment", "open");
  await expect(bar).toContainText(`Assigned to ${fixture.assignee.name} by ${fixture.lead.name}`);
  expect(assignKeys).toHaveLength(1);
  expect(assignKeys[0]).toMatch(/^web-comment-assign:/);
  await snapshot(page, testInfo, "assigned-open");

  // The leader may acknowledge and resolve: exactly the server's actions are offered.
  const opened = await withApi(fixture.lead, (api) => readThread(api, fixture.update.id, fixture.commentId));
  expect(await bar.locator("[data-action]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-action")))).toEqual(
    (["assign", "acknowledge", "resolve", "reopen"] as const).filter((action) => opened.allowedActions[action]),
  );
  await bar.getByRole("button", { name: "Acknowledge" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "acknowledged");
  await expect(posted.locator("[data-slot=assignment-notice]")).toHaveText("Assignment acknowledged.");
  await bar.getByRole("button", { name: "Resolve" }).click();
  await expect(bar).toHaveAttribute("data-assignment", "resolved");
  await expect(bar).toContainText(`Resolved by ${fixture.lead.name}`);
  await snapshot(page, testInfo, "assigned-resolved");

  // Reopen needs a reason; a failed send is retried with the same key.
  const reopenKeys: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/assignment/reopen")) {
      reopenKeys.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await bar.getByRole("button", { name: "Reopen" }).click();
  const reopen = page.locator("[data-comment-assignment-dialog=reopen]");
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen.getByLabel("Reason")).toHaveAttribute("aria-invalid", "true");
  await expect(reopen).toContainText("Enter a reason.");
  const reason = "Synthetic e2e: the bleed marks are still missing.";
  await reopen.getByLabel("Reason").fill(reason);
  const reopenUrl = (url: URL) => url.pathname.endsWith("/assignment/reopen");
  await page.route(reopenUrl, (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}' }),
  );
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen.getByRole("alert")).toContainText("temporarily unavailable");
  await page.unroute(reopenUrl);
  await reopen.getByRole("button", { name: "Reopen" }).click();
  await expect(reopen).toHaveCount(0);
  await expect(bar).toHaveAttribute("data-assignment", "open");
  await expect(bar).toContainText(`Reopened: ${reason}`);
  expect(reopenKeys.length).toBeGreaterThanOrEqual(2);
  expect(new Set(reopenKeys).size).toBe(1);
  expect(reopenKeys[0]).toMatch(/^web-comment-reopen:/);

  // 409: the assignee resolves in another session while this page still shows Open.
  const fresh = await withApi(fixture.assignee, (api) => readThread(api, fixture.update.id, fixture.commentId));
  await withApi(fixture.assignee, (api) =>
    api
      .post(`/api/v1/comments/${encodeURIComponent(fixture.commentId)}/assignment/resolve`, {
        headers: commandHeaders(),
        data: { expectedVersion: fresh.assignment!.version },
      })
      .then((response) => expect(response.status(), "resolve elsewhere").toBe(200)),
  );
  // The page still shows Open: its Resolve is sent with the old version and answered 409.
  const conflict = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/assignment/resolve"));
  await bar.getByRole("button", { name: "Resolve" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(posted.locator("[data-slot=assignment-notice]")).toContainText("changed elsewhere");
  await expect(bar).toHaveAttribute("data-assignment", "resolved");
  await snapshot(page, testInfo, "assignment-conflict");

  // The update itself is unchanged by the whole lifecycle.
  const after = await withApi(fixture.lead, (api) => api.get(updatePath).then((response) => response.json()));
  expect((after as { update: unknown }).update).toEqual((before as { update: unknown }).update);

  // A member who is neither assignee, assigner nor leader: status only, no actions.
  await page.context().clearCookies();
  await openAs(page, fixture.bystander, `/app/projects/${encodeURIComponent(fixture.project.id)}/updates`);
  await entry(page, fixture.update.id).getByRole("button", { name: "Comments" }).click();
  const bystanderThread = await withApi(fixture.bystander, (api) => readThread(api, fixture.update.id, fixture.commentId));
  expect(bystanderThread.allowedActions).toEqual({ assign: false, acknowledge: false, resolve: false, reopen: false });
  const bystanderBar = page.locator(`[data-slot=assigned-comment-bar][data-comment-id="${fixture.commentId}"]`);
  await expect(bystanderBar).toHaveAttribute("data-assignment", "resolved");
  await expect(bystanderBar.locator("[data-action]")).toHaveCount(0);
  await snapshot(page, testInfo, "assigned-bystander");
  expect(errors).toEqual([]);
});

test("Weekly summary: URL tab, counts equal to the reader's API answer, week picker; leader-only Missing check-ins, omitted for Staff", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createUpdatesTeamFixture();
  // One of the three fresh members checks in today (a weekday), so the day has a submitted and a missing member.
  await withApi(fixture.assignee, (api) =>
    api
      .put("/api/v1/checkins/today", { headers: commandHeaders(), data: { note: "Synthetic TASK-093 check-in." } })
      .then(async (response) => expect(response.status(), `check-in: ${await response.text()}`).toBeLessThan(300)),
  );

  // The tab lives in the URL; an unknown value falls back to Project updates.
  await openAs(page, fixture.lead, "/app/updates?tab=bogus");
  const main = rollupMain(page);
  await expect(main).toHaveAttribute("data-rollup-tab", "updates");
  await expect(main.getByRole("tab", { name: "Project updates" })).toHaveAttribute("aria-selected", "true");
  await main.getByRole("tab", { name: "Weekly summary" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/updates?tab=summary`);
  await expect(main).toHaveAttribute("data-rollup-tab", "summary");
  await expect(main.locator("[data-summary-section]")).toHaveCount(3);
  expect(
    await main.locator("[data-summary-section]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-summary-section"))),
  ).toEqual(["counts", "stale", "missing-checkins"]);

  // Scoping: the fresh Director's summary is exactly their API answer, over their one fresh project.
  const current = await weeklySummaryOf(fixture.lead);
  expect(current.projectCount).toBe(1);
  expect(current.updates.posted).toBeGreaterThanOrEqual(1);
  await expectSummaryMatches(main, current);
  await expect(main.locator("[data-slot=summary-week]")).toContainText(" – ");
  await expect(main.getByRole("button", { name: "Next week" })).toBeDisabled();
  await expect(main.getByRole("button", { name: "This week" })).toBeDisabled();
  for (const seeded of [DELIVERY_PROJECT, EMPTY_PROJECT]) {
    await expect(main.locator("[data-summary-section=stale]")).not.toContainText(seeded);
  }

  // Missing check-ins: the Director's own team, ordered by name, labelled as a coordination check.
  const missing = await missingCheckinsOf(fixture.lead);
  const section = main.locator("[data-summary-section=missing-checkins]");
  await expect(section).toHaveAttribute("data-missing-checkins-state", missing.items.length === 0 ? "empty" : "ready");
  await expect(section.locator("[data-slot=missing-checkins-disclaimer]")).toHaveText(MISSING_CHECKINS_COPY);
  expect(missing.disclaimer).toBe(MISSING_CHECKINS_COPY);
  expect(
    await section.locator("[data-missing-checkin-user]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-missing-checkin-user"))),
  ).toEqual(missing.items.map((item) => item.user.id));
  await expect(section.locator("ol")).toHaveCount(0);
  const sectionText = (await section.innerText()).replace(MISSING_CHECKINS_COPY, "");
  expect(sectionText).not.toMatch(PERFORMANCE_WORDING);
  expect(sectionText).not.toMatch(/performance|percent|%/i);
  if (missing.date === wibTodayDate()) {
    // Today is a workday: the member who checked in is not listed.
    expect(missing.items.map((item) => item.user.id)).not.toContain(fixture.assigneeId);
  }
  await snapshot(page, testInfo, "summary-director");

  // The previous workday and the previous week come from the API answer for that day or week.
  await section.getByRole("button", { name: "Previous workday" }).click();
  const previousDay = (() => {
    let day = addCalendarDays(missing.date, -1);
    for (;;) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6) return day;
      day = addCalendarDays(day, -1);
    }
  })();
  const missingBefore = await missingCheckinsOf(fixture.lead, previousDay);
  await expect(section).toHaveAttribute("data-missing-checkins-state", missingBefore.items.length === 0 ? "empty" : "ready");
  expect(
    await section.locator("[data-missing-checkin-user]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-missing-checkin-user"))),
  ).toEqual(missingBefore.items.map((item) => item.user.id));
  await expect(section.getByRole("button", { name: "Latest workday" })).toBeEnabled();
  // Stepping forward again lands on the latest workday: both forward controls are disabled.
  await section.getByRole("button", { name: "Next workday" }).click();
  await expect(section).toHaveAttribute("data-missing-checkins-state", missing.items.length === 0 ? "empty" : "ready");
  await expect(section.getByRole("button", { name: "Next workday" })).toBeDisabled();
  await expect(section.getByRole("button", { name: "Latest workday" })).toBeDisabled();
  await main.getByRole("button", { name: "Previous week" }).click();
  const previousWeek = await weeklySummaryOf(fixture.lead, addCalendarDays(mondayOf(current.weekStart), -7));
  await expectSummaryMatches(main, previousWeek);
  await expect(main.getByRole("button", { name: "Next week" })).toBeEnabled();
  await main.getByRole("button", { name: "This week" }).click();
  await expectSummaryMatches(main, await weeklySummaryOf(fixture.lead));

  // The owner sees every project: the same screen, their own API answer.
  await page.context().clearCookies();
  await openAs(page, OWNER_PERSONA, "/app/updates?tab=summary");
  const ownerSummary = await weeklySummaryOf(OWNER_PERSONA);
  expect(ownerSummary.projectCount).toBeGreaterThan(current.projectCount);
  await expectSummaryMatches(rollupMain(page), ownerSummary);
  await expect(rollupMain(page).locator("[data-summary-section=missing-checkins]")).toBeVisible();
  await snapshot(page, testInfo, "summary-owner");

  // Staff: the summary of their own scope, no Missing check-ins section and no request for it (the API answers 403).
  await page.context().clearCookies();
  const missingRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/checkins/missing") missingRequests.push(request.url());
  });
  await openAs(page, fixture.bystander, "/app/updates?tab=summary");
  const staffMain = rollupMain(page);
  await expectSummaryMatches(staffMain, await weeklySummaryOf(fixture.bystander));
  await expect(staffMain.locator("[data-summary-section]")).toHaveCount(2);
  await expect(staffMain.locator("[data-summary-section=missing-checkins]")).toHaveCount(0);
  await expect(staffMain).not.toContainText("Missing check-ins");
  expect(missingRequests).toEqual([]);
  await withApi(fixture.bystander, async (api) => {
    expect((await api.get("/api/v1/checkins/missing")).status()).toBe(403);
  });
  await snapshot(page, testInfo, "summary-staff");
  expect(errors).toEqual([]);
});

test("Weekly summary loading and error never show an invented count", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const summaryPath = (url: URL) => url.pathname === "/api/v1/weekly-summary";
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // One handler for the whole test: hold the first read, then pass or fail on demand.
  let mode: "hold" | "pass" | "fail" = "hold";
  await page.route(summaryPath, async (route) => {
    if (mode === "hold") await held;
    if (mode === "fail") {
      await route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}' });
      return;
    }
    await route.continue();
  });
  await openAs(page, STAFF, "/app/updates?tab=summary", MOBILE);
  const main = rollupMain(page);
  await expect(main.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "loading");
  await expect(main.locator("[data-summary-count]")).toHaveCount(0);
  // Only the week picker carries digits (its dates); the loading body shows no number at all.
  await expect(main.locator("[data-summary-section]")).toHaveCount(0);
  await expect(main.locator("[data-summary-state] [data-slot=data-state][data-status=loading]")).toBeVisible();
  await expect(main.locator("[data-summary-state] [data-slot=data-state]")).not.toContainText(/\d/);
  await snapshot(page, testInfo, "summary-loading", [MOBILE, DESKTOP]);
  mode = "pass";
  release();
  await expect(main.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "ready");

  mode = "fail";
  await page.reload();
  await expect(main.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "error", { timeout: 20_000 });
  await expect(main.locator("[data-summary-count]")).toHaveCount(0);
  await expect(main.locator("[data-summary-state]")).toContainText("No counts are shown until it loads.");
  await snapshot(page, testInfo, "summary-error", [MOBILE, DESKTOP]);
  mode = "pass";
  await main.getByRole("button", { name: "Retry" }).click();
  await expect(main.locator("[data-summary-state]")).toHaveAttribute("data-summary-state", "ready");
  await page.unroute(summaryPath);
  expect(errors).toEqual([]);
});
