import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import {
  createInboxFixture,
  inboxItemsOf,
  readTask,
  removeRecipientFromTeam,
  transitionTask,
  type InboxFixture,
} from "./inbox-fixture";

// TASK-070: the Inbox screen (`/app/inbox`) and the shell's unread count, as
// a fresh invited Staff member whose inbox `inbox-fixture.ts` builds through
// the real commands. Refetches are triggered by a `visibilitychange` (the
// TanStack Query focus signal) or by `page.clock`, never by a real 30 s wait.
// `gate:inbox` gates the snapshots this suite writes to
// `design/compare/ui-gate/inbox`; with `INBOX_EVIDENCE_DIR` set (for example
// `docs/evidence/task-070`), the narrow and wide PNGs are written there too, so
// an ordinary run never rewrites tracked evidence.
// TASK-077: the wide unread Action PNG, the collapsed rail's count described
// once, no poll while the page is hidden, and a failed Mark all read whose
// error clears once nothing is unread.

const GATE_GROUP = "inbox";
const EVIDENCE_DIR = process.env.INBOX_EVIDENCE_DIR;
const TABS = { width: 390, height: 844 } as const;
const RAIL = { width: 768, height: 1024 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const UNREAD_COUNT_PATH = "/api/v1/inbox/unread-count";
/** The shell's foreground polling interval (DEC-032 (6)). */
const POLL_MS = 30_000;

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

function inboxMain(page: Page): Locator {
  return page.locator("main[data-route-id='/app/inbox']");
}

function listState(page: Page): Locator {
  return inboxMain(page).locator("[data-inbox-list-state]");
}

function rows(page: Page): Locator {
  return inboxMain(page).locator("[data-slot=inbox-item]");
}

function rowTitled(page: Page, title: string | RegExp): Locator {
  return rows(page).filter({ has: page.locator("[data-slot=inbox-title]", { hasText: title }) });
}

function primaryNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Primary" });
}

function inboxNavLink(page: Page): Locator {
  return primaryNav(page).getByRole("link", { name: "Inbox", exact: true });
}

/** The visible count beside the Inbox nav item or tab (the shell renders one navigation per tier). */
function shellCount(page: Page): Locator {
  return primaryNav(page).locator("[data-slot=inbox-unread-count]");
}

function unreadStatus(page: Page): Locator {
  return inboxMain(page).locator("[data-slot=inbox-unread-status]");
}

function tab(page: Page, name: "Action needed" | "Updates"): Locator {
  return inboxMain(page).getByRole("tab", { name });
}

/** Fires the TanStack Query focus signal (`visibilitychange` while visible). */
async function signalFocus(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

async function openInboxAs(page: Page, persona: Persona, viewport: Viewport, appPath = "/app/inbox"): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** Shell count `text` and its accessible description on the Inbox destination. */
async function expectShellCount(page: Page, count: number): Promise<void> {
  if (count === 0) {
    await expect(shellCount(page)).toHaveCount(0);
    await expect(inboxNavLink(page)).not.toHaveAttribute("aria-describedby", /.+/);
    return;
  }
  await expect(shellCount(page)).toHaveText(String(count));
  await expect(inboxNavLink(page)).toHaveAccessibleDescription(`${count} unread`);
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
 * Gate snapshot `<name>-<width>.html` at each viewport, a test-output
 * screenshot, and the narrowest and widest as evidence PNGs.
 */
async function snapshotInbox(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[]): Promise<void> {
  const evidenceWidths = new Set([viewports[0]?.width, viewports.at(-1)?.width]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `inbox-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
}

/** Visual Contract: the count is plain text, never a colored (red) badge. */
async function expectPlainTextCount(page: Page): Promise<void> {
  const style = await shellCount(page).evaluate((element) => {
    const computed = getComputedStyle(element);
    return { color: computed.color, background: computed.backgroundColor };
  });
  expect(style).toEqual({ color: "rgb(23, 32, 51)", background: "rgba(0, 0, 0, 0)" });
}

test("a mention appears once; opening a review request marks it read without resolving the review; Mark all read", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture: InboxFixture = await createInboxFixture();
  const recipientApi = await openPersonaApi(fixture.recipient);
  try {
    await openInboxAs(page, fixture.recipient, DESKTOP);

    // Shell count as text beside Inbox (hidden at 0), header status, no bell.
    await expectShellCount(page, 3);
    await expectPlainTextCount(page);
    await expect(page.getByRole("button", { name: /notification|bell/i })).toHaveCount(0);
    await expect(unreadStatus(page)).toHaveText("3 unread");

    // Action needed: the review request, unread by weight and a labelled dot.
    await expect(tab(page, "Action needed")).toHaveAttribute("aria-selected", "true");
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    await expect(rows(page)).toHaveCount(1);
    const review = rows(page).first();
    await expect(review).toHaveAttribute("data-kind", "review_requested");
    await expect(review).toHaveAttribute("data-read", "false");
    await expect(review.locator("[data-slot=inbox-kind]")).toHaveText("Review requested");
    await expect(review.locator("[data-slot=inbox-title]")).toHaveText(fixture.task.title);
    await expect(review.locator("[data-slot=inbox-project]")).toHaveText(fixture.project.name);
    await expect(review.locator("[data-slot=inbox-actor]")).toHaveText(fixture.assignee.name);
    await expect(review.locator("time")).toHaveText(/ WIB$/);
    await expect(review.locator("[data-slot=inbox-unread]")).toHaveText("Unread");
    await expect(review.locator("[data-slot=inbox-resolved]")).toHaveCount(0);
    await expect(review.locator("[data-slot=inbox-title]")).toHaveCSS("font-weight", "600");

    // Updates: each mention exactly once (task comment, update comment).
    await tab(page, "Updates").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox?tab=updates`);
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).locator("[data-slot=inbox-kind]")).toHaveText(["Mentioned you", "Mentioned you"]);
    await expect(rowTitled(page, fixture.task.title)).toHaveCount(1);
    await expect(rowTitled(page, /^Update for /)).toHaveCount(1);
    expect((await inboxItemsOf(recipientApi, "updates")).filter((item) => item.kind === "mentioned")).toHaveLength(2);

    // Opening the review request marks it read and deep-links to the task.
    await tab(page, "Action needed").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox`);
    const markedRead = page.waitForResponse(
      (response) => response.request().method() === "POST" && /\/api\/v1\/inbox\/[^/]+\/read$/.test(new URL(response.url()).pathname),
    );
    await rows(page).first().getByRole("link").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/tasks/${encodeURIComponent(fixture.task.id)}`);
    expect((await markedRead).status()).toBe(200);
    // Read is not resolved: the task stays in review and the item unresolved.
    expect((await readTask(recipientApi, fixture.task.id)).status).toBe("in_review");
    const [reviewItem] = await inboxItemsOf(recipientApi, "action");
    expect(reviewItem?.readAt).not.toBeNull();
    expect(reviewItem?.resolved).toBe(false);

    await page.goBack();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox`);
    await expect(rows(page).first()).toHaveAttribute("data-read", "true");
    await expect(rows(page).first().locator("[data-slot=inbox-unread]")).toHaveCount(0);
    await expect(rows(page).first().locator("[data-slot=inbox-resolved]")).toHaveCount(0);
    await expect(rows(page).first().locator("[data-slot=inbox-title]")).toHaveCSS("font-weight", "400");
    await expectShellCount(page, 2);
    await expect(unreadStatus(page)).toHaveText("2 unread");

    // A mention on a project update deep-links to the project's Updates tab.
    await tab(page, "Updates").click();
    await rowTitled(page, /^Update for /).getByRole("link").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/projects/${encodeURIComponent(fixture.project.id)}/updates`);
    await page.goBack();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox?tab=updates`);
    await expect(tab(page, "Updates")).toHaveAttribute("aria-selected", "true");
    await expect(rowTitled(page, /^Update for /)).toHaveAttribute("data-read", "true");
    await expectShellCount(page, 1);

    // The reviewer accepts: on the next refetch the review request reads Resolved.
    await transitionTask(recipientApi, fixture.task.id, "done");
    await tab(page, "Action needed").click();
    await signalFocus(page);
    await expect(rows(page).first().locator("[data-slot=inbox-resolved]")).toHaveText("Resolved");
    await expect(rows(page).first()).toHaveAttribute("data-resolved", "true");
    await snapshotInbox(page, testInfo, "action-resolved", GATE_VIEWPORTS);
    await page.setViewportSize(DESKTOP);
    await tab(page, "Updates").click();
    await expect(rows(page)).toHaveCount(2);
    await snapshotInbox(page, testInfo, "updates-unread", GATE_VIEWPORTS);

    // Mark all read: no unread item on either tab, the count hides.
    await page.setViewportSize(DESKTOP);
    const markedAll = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/inbox/read-all");
    await inboxMain(page).getByRole("button", { name: "Mark all read" }).click();
    expect((await markedAll).status()).toBe(200);
    await expectShellCount(page, 0);
    await expect(unreadStatus(page)).toHaveText("All read");
    await expect(inboxMain(page).getByRole("button", { name: "Mark all read" })).toBeDisabled();
    await expect(rows(page).locator("[data-slot=inbox-unread]")).toHaveCount(0);
    await tab(page, "Action needed").click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toHaveAttribute("data-read", "true");
    await snapshotInbox(page, testInfo, "all-read", [TABS, WIDE]);
  } finally {
    await recipientApi.dispose();
  }
  expect(errors).toEqual([]);
});

test("removal from the team drops the items and the count on the next refetch (page.clock, then focus)", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createInboxFixture();
  await page.clock.install();
  await openInboxAs(page, fixture.recipient, TABS);

  // Mobile: the count beside the Inbox tab, outside its one-line label.
  await expectShellCount(page, 3);
  await expect(primaryNav(page).getByRole("link")).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
  await expect(rows(page)).toHaveCount(1);
  await snapshotInbox(page, testInfo, "action-unread", [TABS, WIDE]);
  await page.setViewportSize(TABS);
  // TASK-077 (Batch 02 visual Low): the active `Action needed` tab keeps 16 px
  // inline padding at 390 px.
  const actionTab = await tab(page, "Action needed").evaluate((element) => {
    const style = getComputedStyle(element);
    return { start: style.paddingInlineStart, end: style.paddingInlineEnd };
  });
  expect(actionTab).toEqual({ start: "16px", end: "16px" });

  await removeRecipientFromTeam(fixture);
  // Nothing refetched yet: the page still shows what it last loaded.
  await expectShellCount(page, 3);

  // The 30 s foreground poll refetches the count only: it drops to 0 and hides.
  const polled = page.waitForResponse((response) => new URL(response.url()).pathname === UNREAD_COUNT_PATH);
  await page.clock.fastForward(POLL_MS);
  const pollAnswer = (await (await polled).json()) as { unreadCount: number };
  expect(pollAnswer.unreadCount).toBe(0);
  await expectShellCount(page, 0);
  await expect(rows(page)).toHaveCount(1);

  // Focus refetches the list: the item (title, project, actor) is gone.
  await signalFocus(page);
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(rows(page)).toHaveCount(0);
  await expect(inboxMain(page)).not.toContainText(fixture.task.title);
  await expect(inboxMain(page)).toContainText("Nothing needs your action.");
  await expect(unreadStatus(page)).toHaveText("All read");
  await tab(page, "Updates").click();
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(inboxMain(page)).toContainText("No updates for you.");
  await expect(inboxMain(page)).not.toContainText(fixture.project.name);
  await snapshotInbox(page, testInfo, "updates-empty", [TABS, DESKTOP]);
  expect(errors).toEqual([]);
});

/** Sets what `document.visibilityState` reports and fires the TanStack Query focus signal. */
async function setPageVisibility(page: Page, state: "visible" | "hidden"): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => next });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => next === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

test("768 px rail: the count is in the tooltip and described once; no poll while hidden; a failed Mark all read clears at 0", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createInboxFixture();
  const recipientApi = await openPersonaApi(fixture.recipient);
  try {
    await page.clock.install();
    await openInboxAs(page, fixture.recipient, RAIL);
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    await expectShellCount(page, 3);

    // The rail hides the inline digits; the tooltip shows "Inbox, 3 unread",
    // and the link's description names the count once (its own "3 unread",
    // then the tooltip's accessible copy, which is the label alone).
    await expect(shellCount(page)).toBeHidden();
    await inboxNavLink(page).focus();
    const tooltip = page.locator("[data-slot=tooltip-content]");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Inbox, 3 unread");
    await expect(page.getByRole("tooltip")).toHaveText("Inbox");
    await expect(inboxNavLink(page)).toHaveAccessibleDescription("3 unread Inbox");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Hidden page: the 30 s poll does not run (refetchIntervalInBackground
    // stays off); showing the page again refetches the count once.
    const countRequests: string[] = [];
    const onRequest = (request: { url(): string }) => {
      if (new URL(request.url()).pathname === UNREAD_COUNT_PATH) countRequests.push(request.url());
    };
    page.on("request", onRequest);
    await setPageVisibility(page, "hidden");
    await page.clock.fastForward(POLL_MS * 2);
    // A poll would send its request from the timer callback; give it real time to show up.
    await page.waitForTimeout(500);
    expect(countRequests).toEqual([]);
    const refetched = page.waitForResponse((response) => new URL(response.url()).pathname === UNREAD_COUNT_PATH);
    await setPageVisibility(page, "visible");
    await refetched;
    expect(countRequests).toHaveLength(1);
    page.off("request", onRequest);

    // Mark all read fails: the error shows while items stay unread.
    const readAll = (url: URL) => url.pathname === "/api/v1/inbox/read-all";
    const refuseReadAll = (route: Route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}' });
    await page.route(readAll, refuseReadAll);
    await inboxMain(page).getByRole("button", { name: "Mark all read" }).click();
    const markAllError = inboxMain(page).getByRole("alert").filter({ hasText: "The items could not be marked read." });
    await expect(markAllError).toBeVisible();
    await page.unroute(readAll, refuseReadAll);

    // Everything is read elsewhere: on the next refetch the count reaches 0 and the stale error goes.
    const markedElsewhere = await recipientApi.post("/api/v1/inbox/read-all", { headers: { Origin: E2E_ORIGIN } });
    expect(markedElsewhere.status()).toBe(200);
    await signalFocus(page);
    await expect(unreadStatus(page)).toHaveText("All read");
    await expectShellCount(page, 0);
    await expect(markAllError).toHaveCount(0);
    await expect(inboxMain(page).getByRole("alert")).toHaveCount(0);
  } finally {
    await recipientApi.dispose();
  }
  expect(errors).toEqual([]);
});

test("loading, then an error with a user-initiated retry", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const member = await createInvitedMember("staff");

  // Loading: the list request is held; a still skeleton, no fabricated rows.
  await page.setViewportSize(TABS);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), member);
  const held = await holdNextRequest(page, "/api/v1/inbox");
  const countLoaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/inbox/unread-count");
  await page.goto("/app/inbox");
  await held.arrived;
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "loading");
  await expect(listState(page).locator("[aria-busy=true]")).toHaveCount(1);
  await expect(inboxMain(page).getByRole("button", { name: "Mark all read" })).toBeDisabled();
  // The count (0) has arrived, but the status waits for the list: no `All read` above a skeleton.
  const status = inboxMain(page).locator("[data-slot=inbox-unread-status]");
  await countLoaded;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(status).toHaveText("");
  await snapshotInbox(page, testInfo, "loading", [TABS, DESKTOP]);
  await held.release();
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(status).toHaveText("All read");

  // Error: every list request fails (after the client's own retries); Retry recovers.
  const inboxList = (url: URL) => url.pathname === "/api/v1/inbox";
  await page.route(
    inboxList,
    (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}' }),
  );
  await page.setViewportSize(DESKTOP);
  await page.reload();
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "error", { timeout: 20_000 });
  const retry = listState(page).getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await expectShellCount(page, 0);
  await expect(status).toHaveText("");
  await snapshotInbox(page, testInfo, "error", [TABS, DESKTOP]);
  await page.unroute(inboxList);
  await retry.click();
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(status).toHaveText("All read");
  expect(errors).toEqual([]);
});
