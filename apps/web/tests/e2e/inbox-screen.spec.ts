import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { inboxListResponseSchema, type InboxItem } from "@dotteam/shared/contracts/inbox";
import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
} from "./helpers/session-personas";
import { withModules } from "./helpers/modules";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import {
  acknowledgeFixtureHandover,
  allInboxItemsOf,
  createCoordinationInboxFixture,
  createInboxFixture,
  createMessageInboxFixture,
  inboxItemsOf,
  readTask,
  removeRecipientFromTeam,
  transitionTask,
  type InboxApiItem,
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
// TASK-093: the Batch 03 kinds (handover offered, changes requested,
// escalated, acknowledged; comment assigned) on a fresh two-team project
// (`createCoordinationInboxFixture`), each compared with the reader's own API
// answer: live handover title, derived Resolved, deep links to the project's
// Handovers tab with the handover open or to the commented task, and the
// seeded stale offer's escalation (badge, actor "System") read by the
// receiving CTO without opening it.
// TASK-113: message items (a followed reply in a channel, a mention in a
// project discussion) with no link, marked read in place by keyboard without
// losing focus, a failure shown at the row, and gone after removal.
// TASK-198: the eight kinds of workflow runs and requests with their labels,
// their place and their links, above the older rows of a real answer. No API
// makes them yet, so they are put into the answer after passing the contract.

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
 * screenshot, and as evidence PNGs the narrowest and widest, or `evidence`.
 */
async function snapshotInbox(
  page: Page,
  testInfo: TestInfo,
  name: string,
  viewports: readonly Viewport[],
  evidence: readonly (Viewport | undefined)[] = [viewports[0], viewports.at(-1)],
): Promise<void> {
  const evidenceWidths = new Set(evidence.map((viewport) => viewport?.width));
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `inbox-${name}-${viewport.width}.png`), { fullPage: true });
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

/** Expected kind label per Batch 03 kind (TASK-093). */
const BATCH_03_KIND_LABELS: Readonly<Record<string, string>> = {
  handover_offered: "Handover offered",
  handover_changes_requested: "Handover changes requested",
  handover_escalated: "Handover escalated",
  comment_assigned: "Comment assigned to you",
  handover_acknowledged: "Handover acknowledged",
};

function rowOf(page: Page, item: InboxApiItem): Locator {
  return rows(page).and(page.locator(`[data-inbox-item-id="${item.id}"]`));
}

function handoverHref(item: InboxApiItem): string {
  return `/app/projects/${item.project.id}/handovers?handover=${item.handover!.id}`;
}

/** The row shows what the API answered for the same reader now. */
async function expectRowMatches(page: Page, item: InboxApiItem): Promise<void> {
  const row = rowOf(page, item);
  await expect(row).toHaveAttribute("data-kind", item.kind);
  await expect(row.locator("[data-slot=inbox-kind]")).toHaveText(BATCH_03_KIND_LABELS[item.kind] ?? "");
  await expect(row.locator("[data-slot=inbox-title]")).toHaveText(item.handover?.title ?? item.task?.title ?? "");
  await expect(row.locator("[data-slot=inbox-project]")).toHaveText(item.project.name);
  await expect(row.locator("[data-slot=inbox-actor]")).toHaveText(item.actor?.name ?? "System");
  await expect(row.locator("[data-slot=inbox-resolved]")).toHaveCount(item.resolved === true ? 1 : 0);
  await expect(row.getByRole("link")).toHaveAttribute(
    "href",
    item.handover !== null ? handoverHref(item) : `/app/tasks/${item.task!.id}`,
  );
}

test("Batch 03 kinds: handover offers with the live title, derived Resolved and deep links; comment assigned; changes requested and acknowledged for the sender", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createCoordinationInboxFixture();
  const receiverApi = await openPersonaApi(fixture.receiverLead);
  try {
    const action = await allInboxItemsOf(receiverApi, "action");
    // Same-second rows tie-break by id, so the API order is matched, not assumed.
    expect(action.map((item) => item.kind).sort()).toEqual(["comment_assigned", "handover_offered", "handover_offered"]);
    const offers = action.filter((item) => item.kind === "handover_offered");
    // The first offer resolved when changes were requested; both show the renamed title.
    const offer1 = offers.find((item) => item.resolved === true);
    const offer2 = offers.find((item) => item.resolved === false);
    const assigned = action.find((item) => item.kind === "comment_assigned");
    if (offer1 === undefined || offer2 === undefined || assigned === undefined) {
      throw new Error(`unexpected action items: ${JSON.stringify(action)}`);
    }
    expect(assigned.resolved).toBe(false);
    expect(offer2.handover).toEqual(offer1.handover);
    expect(offer1.handover).toEqual({ id: fixture.handover.id, title: fixture.handover.title, escalatedAt: null });
    expect(assigned.handover).toBeNull();
    expect(assigned.task?.id).toBe(fixture.task.id);
    expect(assigned.commentId).toBe(fixture.commentId);

    await openInboxAs(page, fixture.receiverLead, DESKTOP);
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    expect(await rows(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-inbox-item-id")))).toEqual(
      action.map((item) => item.id),
    );
    for (const item of action) await expectRowMatches(page, item);
    await expect(rowOf(page, offer2).locator("[data-slot=handover-escalation]")).toHaveCount(0);
    await snapshotInbox(page, testInfo, "handover-action", GATE_VIEWPORTS);
    await page.setViewportSize(DESKTOP);

    // Opening the open offer marks it read and opens the handover on the project's Handovers tab.
    const markedRead = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname === `/api/v1/inbox/${offer2.id}/read`,
    );
    await rowOf(page, offer2).getByRole("link").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}${handoverHref(offer2)}`);
    expect((await markedRead).status()).toBe(200);
    await expect(page.locator("[data-handover-sheet]")).toBeVisible();
    await expect(page.locator("[data-handover-sheet]")).toContainText(fixture.handover.title);
    // Read is not acknowledged: the offer still waits for Acknowledge.
    const reread = (await allInboxItemsOf(receiverApi, "action")).find((item) => item.id === offer2.id);
    expect(reread?.readAt).not.toBeNull();
    expect(reread?.resolved).toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox`);
    await expect(rowOf(page, offer2)).toHaveAttribute("data-read", "true");

    // The assigned comment opens its task.
    await rowOf(page, assigned).getByRole("link").click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/tasks/${encodeURIComponent(fixture.task.id)}`);
    await page.goBack();
    await expect(rowOf(page, assigned)).toHaveAttribute("data-read", "true");

    // Acknowledge: the open offer resolves on the next refetch.
    await acknowledgeFixtureHandover(fixture);
    await signalFocus(page);
    await expect(rowOf(page, offer2).locator("[data-slot=inbox-resolved]")).toHaveText("Resolved");
  } finally {
    await receiverApi.dispose();
  }

  // The sender: changes requested (resolved by the re-offer) and, under Updates, the acknowledgment.
  const senderApi = await openPersonaApi(fixture.senderLead);
  try {
    const senderAction = await allInboxItemsOf(senderApi, "action");
    expect(senderAction.map((item) => item.kind)).toEqual(["handover_changes_requested"]);
    expect(senderAction[0]?.resolved).toBe(true);
    const senderUpdates = await allInboxItemsOf(senderApi, "updates");
    expect(senderUpdates.map((item) => item.kind)).toEqual(["handover_acknowledged"]);
    expect(senderUpdates[0]?.resolved).toBeNull();

    await page.context().clearCookies();
    await openInboxAs(page, fixture.senderLead, DESKTOP);
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    await expectRowMatches(page, senderAction[0]!);
    await tab(page, "Updates").click();
    await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
    await expectRowMatches(page, senderUpdates[0]!);
    await snapshotInbox(page, testInfo, "handover-updates", GATE_VIEWPORTS);
  } finally {
    await senderApi.dispose();
  }
  expect(errors).toEqual([]);
});

test("Batch 03 escalation: the seeded stale offer reaches the receiving CTO as an escalated item by System with the badge and a handover deep link", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  // Idempotent: stamps the seeded stale offer once (the Handovers suite runs it too).
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const run = await owner.post("/api/v1/jobs/handover_escalation/run", { headers: { Origin: E2E_ORIGIN } });
    expect(run.status(), "escalation job").toBe(200);
  } finally {
    await owner.dispose();
  }
  const cto = SEED_E2E_PERSONAS.ctoDesign;
  const ctoApi = await openPersonaApi(cto);
  let escalated: InboxApiItem[];
  try {
    escalated = (await allInboxItemsOf(ctoApi, "action")).filter((item) => item.kind === "handover_escalated");
  } finally {
    await ctoApi.dispose();
  }
  expect(escalated.length).toBeGreaterThanOrEqual(1);
  const item = escalated[0]!;
  expect(item.actor).toBeNull();
  expect(item.handover?.escalatedAt).not.toBeNull();

  await openInboxAs(page, cto, DESKTOP);
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
  // Other suites add rows: follow Load more until the item is listed.
  const loadMore = inboxMain(page).getByRole("button", { name: "Load more" });
  while ((await rowOf(page, item).count()) === 0 && (await loadMore.count()) > 0) {
    await loadMore.click();
    await expect(loadMore.or(rowOf(page, item)).first()).toBeVisible();
  }
  await expectRowMatches(page, item);
  const badge = rowOf(page, item).locator("[data-slot=handover-escalation]");
  await expect(badge).toContainText("Escalated");
  await expect(badge.locator("time")).toHaveAttribute("datetime", item.handover!.escalatedAt!);
  await snapshotInbox(page, testInfo, "handover-escalated", GATE_VIEWPORTS);
  expect(errors).toEqual([]);
});

test("message items: a followed reply and a mention name their conversation, are marked read in place, and go with the access", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createMessageInboxFixture();
  await openInboxAs(page, fixture.recipient, DESKTOP, "/app/inbox?tab=updates");
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "ready");
  // Two comment mentions, the reply and the mention in a message; the review request is on the other tab.
  await expect(rows(page)).toHaveCount(4);
  await expectShellCount(page, 5);

  const reply = rows(page).and(page.locator("[data-kind=message_replied]"));
  const mention = rows(page).and(page.locator("[data-kind=message_mentioned]"));
  for (const [row, kind, title, conversation] of [
    [reply, "Replied in a thread", fixture.channel.name, "Team channel"],
    [mention, "Mentioned you in a message", fixture.project.name, "Project discussion"],
  ] as const) {
    await expect(row).toHaveCount(1);
    await expect(row.locator("[data-slot=inbox-kind]")).toHaveText(kind);
    await expect(row.locator("[data-slot=inbox-title]")).toHaveText(title);
    await expect(row.locator("[data-slot=inbox-conversation-kind]")).toHaveText(conversation);
    await expect(row.locator("[data-slot=inbox-actor]")).toHaveText(fixture.assignee.name);
    await expect(row.locator("[data-slot=inbox-unread]")).toHaveText("Unread");
    // Since TASK-190 the row leads to its message; the button marks it read in place.
    await expect(row.getByRole("link")).toHaveAttribute("href", /^\/app\/messages\/[^/?]+\?.*at=[^&]+&from=inbox$/);
    await expect(row.getByRole("button", { name: `Mark read ${kind}, ${title}` })).toBeVisible();
  }
  for (const text of ["The matte one.", "The proof is ready.", "Which paper do we use?"]) {
    await expect(inboxMain(page)).not.toContainText(text);
  }
  await snapshotInbox(page, testInfo, "messages-unread", GATE_VIEWPORTS, GATE_VIEWPORTS);

  // Touch size at 390 px, and no horizontal scroll.
  await page.setViewportSize(TABS);
  await settle(page);
  const touch = await reply.getByRole("button").boundingBox();
  expect(touch?.height).toBeGreaterThanOrEqual(44);
  expect(touch?.width).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // A failure stays visible at the row, and the item stays unread.
  const itemRead = (url: URL) => /^\/api\/v1\/inbox\/[^/]+\/read$/.test(url.pathname);
  await page.route(itemRead, (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}' }),
  );
  await reply.getByRole("button").click();
  await expect(reply.getByRole("alert")).toHaveText("This item could not be marked read. Try again.");
  await expect(mention.getByRole("alert")).toHaveCount(0);
  await expect(reply).toHaveAttribute("data-read", "false");
  await snapshotInbox(page, testInfo, "messages-error", GATE_VIEWPORTS, GATE_VIEWPORTS);
  await page.unroute(itemRead);

  // By keyboard: the button goes away and its row keeps the focus.
  await page.setViewportSize(DESKTOP);
  await reply.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(reply).toHaveAttribute("data-read", "true");
  await expect(reply.getByRole("button")).toHaveCount(0);
  await expect(reply.getByRole("alert")).toHaveCount(0);
  await expect(reply).toBeFocused();
  await expect(page).toHaveURL(`${E2E_ORIGIN}/app/inbox?tab=updates`);
  await expectShellCount(page, 4);
  await expect(mention).toHaveAttribute("data-read", "false");
  await snapshotInbox(page, testInfo, "messages-read", GATE_VIEWPORTS, GATE_VIEWPORTS);

  // Access lost while the row is still on screen: Mark read answers 404, and
  // the row, both room names and the count go without a focus or a poll.
  await page.setViewportSize(DESKTOP);
  await removeRecipientFromTeam(fixture);
  await expect(mention).toHaveAttribute("data-read", "false");
  const refused = page.waitForResponse((response) => itemRead(new URL(response.url())));
  await mention.getByRole("button").click();
  expect((await refused).status()).toBe(404);
  await expect(listState(page)).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(inboxMain(page)).not.toContainText(fixture.channel.name);
  await expect(inboxMain(page)).not.toContainText(fixture.project.name);
  await expectShellCount(page, 0);
  expect(errors).toEqual([]);
});

test("items of workflow runs and requests: labels, the project, team or company they belong to, Resolved, and links to the run and the request", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createInboxFixture();
  const shared = {
    readAt: null,
    createdAt: "2026-12-28T03:15:00Z",
    actor: { id: "e2e-actor", name: "Synthetic Studio Lead" },
    ...{ task: null, update: null, handover: null, blockerId: null, commentId: null },
  };
  const project = { id: "e2e-project", name: "Synthetic Studio Launch" };
  const inProject = { scope: { scopeType: "project", project }, project } as const;
  const inTeam = { scope: { scopeType: "team", team: { id: "e2e-team", name: "Studio" } }, project: null } as const;
  const inCompany = { scope: { scopeType: "organization" }, project: null } as const;
  const step = { id: "e2e step/1", title: "Check the final files" };
  const longName = "Onboarding of a new print partner with contracts, sample sheets, delivery slots and the first two production weeks";
  const action: InboxItem[] = [
    { ...shared, ...inProject, id: "e2e-assigned", kind: "workflow_step_assigned", actionRequired: true, run: { id: "e2e run/1", name: "Launch checklist", step }, resolved: false },
    { ...shared, ...inTeam, id: "e2e-review", kind: "workflow_step_review_requested", actionRequired: true, run: { id: "e2e-run-2", name: longName, step }, resolved: false },
    { ...shared, ...inCompany, id: "e2e-returned", kind: "workflow_step_returned", actionRequired: true, run: { id: "e2e-run-3", name: "Yearly safety round", step }, resolved: true },
    { ...shared, ...inTeam, id: "e2e-failed", kind: "workflow_run_failed", actionRequired: true, run: { id: "e2e-run-4", name: "Weekly backup check", step: null }, resolved: false },
    { ...shared, ...inCompany, id: "e2e-triage", kind: "request_triage_requested", actionRequired: true, request: { id: "e2e request/1", title: "Add a page for partners" }, projectHidden: false, resolved: false },
    { ...shared, ...inProject, id: "e2e-change", kind: "scope_change_decision_requested", actionRequired: true, request: { id: "e2e-request-2", title: "Print a second language" }, projectHidden: false, resolved: false },
  ];
  const updates: InboxItem[] = [
    { ...shared, id: "e2e-answered", kind: "request_decided", actionRequired: false, request: { id: "e2e-request-3", title: "Move the opening date" }, projectHidden: true, scope: null, project: null, resolved: null },
    { ...shared, ...inProject, id: "e2e-decided", kind: "scope_change_decided", actionRequired: false, request: { id: "e2e-request-2", title: "Print a second language" }, projectHidden: false, resolved: null },
  ];
  const read = new Set<string>();
  await page.route(
    (url) => url.pathname === "/api/v1/inbox",
    async (route) => {
      const response = await route.fetch();
      const real = inboxListResponseSchema.parse(await response.json());
      const added = new URL(route.request().url()).searchParams.get("tab") === "action" ? action : updates;
      const items = [...added.map((item) => (read.has(item.id) ? { ...item, readAt: "2026-12-28T04:00:00Z" } : item)), ...real.items];
      await route.fulfill({ response, json: inboxListResponseSchema.parse({ ...real, items }) });
    },
  );
  await page.route(
    (url) => /^\/api\/v1\/inbox\/e2e-[^/]+\/read$/.test(url.pathname),
    async (route) => {
      const id = new URL(route.request().url()).pathname.split("/")[4]!;
      read.add(id);
      await route.fulfill({ json: { ok: true, id, readAt: "2026-12-28T04:00:00Z" } });
    },
  );

  const rowById = (id: string) => rows(page).and(page.locator(`[data-inbox-item-id="${id}"]`));
  async function expectRow(id: string, label: string, title: string, place: string | null, href: string): Promise<void> {
    const row = rowById(id);
    await expect(row.locator("[data-slot=inbox-kind]")).toHaveText(label);
    await expect(row.locator("[data-slot=inbox-title]")).toHaveText(title);
    if (place === null) await expect(row.locator("[data-slot=inbox-scope]")).toHaveCount(0);
    // The whole line, so a hidden project leaves no separator behind.
    await expect(row.locator("p").last()).toHaveText(`${place === null ? "" : `${place} · `}Synthetic Studio Lead · Dec 28, 2026, 10:15 WIB`);
    await expect(row.getByRole("link")).toHaveAttribute("href", href);
    await expect(row.getByRole("button")).toHaveCount(0);
  }

  await withModules(["workflows", "requests"], async () => {
    await openInboxAs(page, fixture.recipient, DESKTOP);
    await expect(rows(page)).toHaveCount(action.length + 1);
    const stepQuery = "?step=e2e+step%2F1";
    await expectRow("e2e-assigned", "Step assigned", `Launch checklist: ${step.title}`, project.name, `/app/workflows/runs/e2e%20run%2F1${stepQuery}`);
    await expectRow("e2e-review", "Approval requested", `${longName}: ${step.title}`, "Team Studio", `/app/workflows/runs/e2e-run-2${stepQuery}`);
    await expectRow("e2e-returned", "Step returned", `Yearly safety round: ${step.title}`, "Whole company", `/app/workflows/runs/e2e-run-3${stepQuery}`);
    await expectRow("e2e-failed", "Run failed", "Weekly backup check", "Team Studio", "/app/workflows/runs/e2e-run-4");
    await expectRow("e2e-triage", "New request", "Add a page for partners", "Whole company", "/app/requests?request=e2e+request%2F1");
    await expectRow("e2e-change", "Scope change to decide", "Print a second language", project.name, "/app/requests?request=e2e-request-2");
    await expect(rows(page).locator("[data-slot=inbox-resolved]")).toHaveCount(1);
    await expect(rowById("e2e-returned").locator("[data-slot=inbox-resolved]")).toHaveText("Resolved");
    // The older row beside them is what it was.
    const older = rowTitled(page, fixture.task.title);
    await expect(older.locator("[data-slot=inbox-kind]")).toHaveText("Review requested");
    await expect(older.locator("[data-slot=inbox-project]")).toHaveText(fixture.project.name);
    await expect(older.getByRole("link")).toHaveAttribute("href", `/app/tasks/${fixture.task.id}`);
    const every = [TABS, RAIL, DESKTOP, WIDE];
    await snapshotInbox(page, testInfo, "process-action", every, every);
    await page.setViewportSize(TABS);
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize(DESKTOP);

    // Opening the run marks the item read and reaches its route with the step; Back finds the row.
    await rowById("e2e-assigned").getByRole("link").click();
    await expect(page.locator("main[data-route-id='/app/workflows/runs/$runId']")).toBeVisible();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/workflows/runs/e2e%20run%2F1${stepQuery}`);
    await page.goBack();
    await expect(rowById("e2e-assigned")).toHaveAttribute("data-read", "true");
    await expect(rowById("e2e-assigned").getByRole("link")).toBeFocused();
    await expect(rowById("e2e-review")).toHaveAttribute("data-read", "false");

    // By keyboard, to the request.
    await rowById("e2e-triage").getByRole("link").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("main[data-route-id='/app/requests']")).toBeVisible();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/requests?request=e2e+request%2F1`);
    await page.goBack();
    await expect(rowById("e2e-triage").getByRole("link")).toBeFocused();

    await tab(page, "Updates").click();
    await expectRow("e2e-answered", "Request answered", "Move the opening date", null, "/app/requests?request=e2e-request-3");
    await expectRow("e2e-decided", "Scope change decided", "Print a second language", project.name, "/app/requests?request=e2e-request-2");
    await expect(rowTitled(page, fixture.task.title).locator("[data-slot=inbox-kind]")).toHaveText("Mentioned you");
    await snapshotInbox(page, testInfo, "process-updates", every, every);
  });
  expect(errors).toEqual([]);
});
