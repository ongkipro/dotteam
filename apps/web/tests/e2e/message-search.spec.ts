import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { messageSearchResponseSchema, type MessageSearchResponse } from "@dotteam/shared/contracts/conversations";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, createProject, createTeam, shortId, type FixtureTeam } from "./member-admin-fixture";
import {
  comeBack,
  capabilitiesAnswer,
  createMessagesFixture,
  DESKTOP,
  errorEnvelope,
  GATE_VIEWPORTS,
  invite,
  openRoom,
  post,
  reconnect,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  TABS,
  withApi,
  type MessagesFixture,
} from "./messages-fixture";

// TASK-192 (`ui.message-search`, AC-26, `HM-R5`): the Messages type of Search
// against the real Worker. A mocked answer stands only for a failure, a late
// answer or a feature that was turned off. `gate:message-search` gates the
// snapshots; screenshots are written only with `MESSAGE_SEARCH_EVIDENCE_DIR`.

const GATE_GROUP = "message-search";
const EVIDENCE_DIR = process.env.MESSAGE_SEARCH_EVIDENCE_DIR;
const SEARCH_API = "/api/v1/search";
const MIN_TOUCH_PX = 44;
/** In 45 messages of the review channel, so more than one page of 25. */
const PAGED_QUERY = "the";

let fixture: MessagesFixture;

// In order in one worker; a failed test does not hold back the others.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  fixture = await createMessagesFixture();
});

const main = (page: Page): Locator => page.locator("main[data-route-id='/app/search']");
const tab = (page: Page, name: RegExp): Locator => main(page).getByRole("tab", { name });
const messagesTab = (page: Page): Locator => main(page).locator("[data-search-tab=message]");
const messageCount = (page: Page): Locator => main(page).locator("[data-slot=search-messages-count]");
const failedMark = (page: Page): Locator => main(page).locator("[data-slot=search-messages-failed]");
const hits = (page: Page): Locator => main(page).locator("[data-search-result=message]");
const hit = (page: Page, messageId: string): Locator => main(page).locator(`[data-search-result=message][data-result-id="${messageId}"]`);
const field = (page: Page): Locator => main(page).getByLabel("Search", { exact: true });
const isMessageSearch = (url: URL): boolean => url.pathname === SEARCH_API && url.searchParams.get("type") === "message";
const messagesPath = (q: string) => `/app/search?q=${encodeURIComponent(q)}&type=message`;

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
}

/** The answer of the Worker for a person, every page of it. */
async function apiHits(persona: Persona, q: string): Promise<{ items: MessageSearchResponse["items"]; count: number }> {
  return withApi(persona, async (api) => {
    const items: MessageSearchResponse["items"] = [];
    let cursor: string | null = null;
    let count: number;
    do {
      const query = new URLSearchParams({ type: "message", q, ...(cursor !== null && { cursor }) });
      const response = await api.get(`${SEARCH_API}?${query}`);
      expect(response.status(), await response.text()).toBe(200);
      const body: MessageSearchResponse = messageSearchResponseSchema.parse(await response.json());
      items.push(...body.items);
      count = body.count;
      cursor = body.nextCursor;
    } while (cursor !== null);
    return { items, count };
  });
}

/**
 * Message searches of the page: each query sent, each one aborted, and the
 * most that were under way at once since the page was loaded. The last is
 * counted in the page, around `fetch`: the events of the browser tell of an
 * abort only after the request that follows it. Call it before the page opens.
 */
async function recordMessageSearches(page: Page): Promise<{ sent: string[]; aborted: string[]; most: () => Promise<number> }> {
  const sent: string[] = [];
  const aborted: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (isMessageSearch(url)) sent.push(url.searchParams.get("q")!);
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (isMessageSearch(url)) aborted.push(url.searchParams.get("q")!);
  });
  await page.addInitScript(() => {
    const send = window.fetch;
    const counts = { now: 0, most: 0 };
    Object.assign(window, { messageSearchCounts: counts });
    window.fetch = (input, init) => {
      const answer = send(input, init);
      if (typeof input !== "string" || !input.includes("type=message")) return answer;
      counts.now += 1;
      counts.most = Math.max(counts.most, counts.now);
      let over = false;
      const end = () => {
        if (!over) counts.now -= 1;
        over = true;
      };
      init?.signal?.addEventListener("abort", end);
      answer.then((response) => response.clone().text()).then(end, end);
      return answer;
    };
  });
  const most = () => page.evaluate(() => (window as unknown as { messageSearchCounts: { most: number } }).messageSearchCounts.most);
  return { sent, aborted, most };
}

/** The answer to a search of the other types, which goes out with every return to the page. */
function otherTypesAnswer(page: Page) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === SEARCH_API && !isMessageSearch(url);
  });
}

/** A person of their own in a team of their own, with a project and a channel. */
async function createCorner(texts: readonly string[]): Promise<{ reader: Persona; readerId: string; team: FixtureTeam; roomId: string; ids: string[] }> {
  return withApi(OWNER_PERSONA, async (owner) => {
    const reader = await invite(owner, "staff", "Rani Reader");
    const readerId = await withApi(reader, userIdOf);
    const ownerId = await userIdOf(owner);
    let team = await createTeam(owner, `Corner ${shortId()}`);
    for (const userId of [ownerId, readerId]) team = await addTeamMember(owner, team, userId);
    await createProject(owner, { name: `Quokka launch ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
    const room = await openRoom(owner, { kind: "team", teamId: team.id, name: "Quiet corner" });
    const ids: string[] = [];
    for (const text of texts) ids.push(await post(owner, room.id, text));
    return { reader, readerId, team, roomId: room.id, ids };
  });
}

/** Waits for the fonts and for what the new width sets in motion, such as the sidebar. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const finite = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function snapshot(page: Page, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} ${viewport.width}`).toBeLessThanOrEqual(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

test("Messages is a type of its own with its own count, author, date, room and marked text", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const expected = await apiHits(fixture.staff, PAGED_QUERY);
  expect(expected.count).toBeGreaterThan(25);
  // Small pages of the real answer, so there are three of them.
  const size = 20;
  expect(expected.count).toBeGreaterThan(2 * size);
  await page.route(isMessageSearch, (route) => route.continue({ url: `${route.request().url()}&limit=${size}` }));
  await openAs(page, fixture.staff, `/app/search?q=${PAGED_QUERY}`);
  // Beside All: the count of messages, and none of them in the list of the other types.
  await expect(messageCount(page)).toHaveAttribute("data-count", String(expected.count));
  await expect(messagesTab(page)).toHaveAccessibleName(new RegExp(`^Messages\\s*, ${expected.count}$`));
  await expect(tab(page, /^All/)).toHaveAttribute("aria-selected", "true");
  await expect(hits(page)).toHaveCount(0);

  await messagesTab(page).click();
  await expect(page).toHaveURL(/[?&]type=message(&|$)/);
  await expect(main(page)).toHaveAttribute("data-search-state", "results");
  await expect(hits(page)).toHaveCount(size);
  const first = expected.items[0]!;
  const row = hits(page).first();
  await expect(row).toHaveAttribute("data-result-id", first.messageId);
  await expect(row.locator("[data-slot=hit-room]")).toHaveText(first.conversation.name);
  await expect(row.getByRole("link")).toContainText(`${first.sender.name}: ${first.excerpt}`);
  await expect(row.locator("time")).toHaveAttribute("datetime", first.createdAt);
  for (const text of await row.locator("mark").allTextContents()) expect(text.toLowerCase()).toBe(PAGED_QUERY);
  expect(await row.locator("mark").count()).toBeGreaterThan(0);

  // The button keeps the focus while it is there; then the first message of the last page has it.
  const more = main(page).getByRole("button", { name: "Load more messages" });
  await more.focus();
  let loaded = size;
  while (loaded < expected.count) {
    const before = loaded;
    loaded = Math.min(before + size, expected.count);
    await page.keyboard.press("Enter");
    await expect(hits(page)).toHaveCount(loaded);
    await expect(loaded < expected.count ? more : hits(page).nth(before).getByRole("link")).toBeFocused();
  }
  const ids = await hits(page).evaluateAll((rows) => rows.map((node) => node.getAttribute("data-result-id")));
  expect(ids).toEqual(expected.items.map(({ messageId }) => messageId));
  expect(errors).toEqual([]);
});

for (const [name, viewport] of [["wide", DESKTOP], ["narrow", TABS]] as const) {
  test(`a hit opens its message, and Back restores query, row and scroll (${name})`, async ({ page }) => {
    const errors = collectUnexpectedPageErrors(page);
    const { items } = await apiHits(fixture.staff, PAGED_QUERY);
    await openAs(page, fixture.staff, messagesPath(PAGED_QUERY), viewport);
    await main(page).getByRole("button", { name: "Load more messages" }).click();
    // On the second page, so Back has to load that far again.
    const target = items.slice(30).find(({ rootId, conversation }) => rootId === null && conversation.id === fixture.review.id)!;
    const link = hit(page, target.messageId).getByRole("link");
    await link.scrollIntoViewIfNeeded();
    await link.focus();
    const scrollY = await page.evaluate(() => window.scrollY);
    expect(scrollY).toBeGreaterThan(400);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/app/messages/${fixture.review.id}\\?at=${target.messageId}$`));
    await expect(page.locator(`[data-slot=message-stream] [data-message-id="${target.messageId}"]`)).toBeInViewport();
    await expect(page.locator("[data-slot=linked-message]")).toHaveCount(0);

    await page.goBack();
    await expect(field(page)).toHaveValue(PAGED_QUERY);
    await expect(messagesTab(page)).toHaveAttribute("aria-selected", "true");
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrollY)).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  });
}

test("a reply opens its thread at the reply", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { items } = await apiHits(fixture.staff, "Approved.");
  const reply = items.find(({ rootId }) => rootId !== null)!;
  await openAs(page, fixture.staff, messagesPath("approved."));
  await expect(hit(page, reply.messageId)).toContainText("Reply of");
  await hit(page, reply.messageId).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/app/messages/${fixture.review.id}\\?thread=${reply.rootId}&at=${reply.messageId}$`));
  await expect(page.locator(`[data-slot=thread-pane] [data-message-id="${reply.messageId}"]`)).toBeInViewport();
  await page.goBack();
  await expect(hit(page, reply.messageId).getByRole("link")).toBeFocused();
  expect(errors).toEqual([]);
});

test("typing sends one message search, and a changed query aborts the one before it", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const searches = await recordMessageSearches(page);
  await openAs(page, fixture.staff, "/app/search?type=message");
  await expect(messagesTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(main(page)).toHaveAttribute("data-search-state", "initial");
  // One character is no search, typed or in the address, once the page knows that there are messages.
  await field(page).fill("h");
  await expect(page).toHaveURL(/[?&]q=h(&|$)/);
  await shown(page, Promise.all([capabilitiesAnswer(page), page.reload()]).then(([answer]) => answer));
  await expect(messagesTab(page)).toBeVisible();
  await expect(main(page)).toHaveAttribute("data-search-state", "initial");
  expect(searches.sent).toEqual([]);
  // Letter by letter, faster than the debounce.
  await field(page).fill("");
  await field(page).pressSequentially("header", { delay: 30 });
  await expect(main(page)).toHaveAttribute("data-search-state", "results");
  expect(searches.sent).toEqual(["header"]);

  // Each new query comes before the answer to the one before it.
  const waiting: { q: string; answer: () => Promise<void> }[] = [];
  await page.route(isMessageSearch, (route) => {
    waiting.push({ q: new URL(route.request().url()).searchParams.get("q")!, answer: () => route.continue() });
  });
  const queries = ["export", "phone", "monday"];
  for (const [index, q] of queries.entries()) {
    await field(page).fill(q);
    await expect.poll(() => waiting.length).toBe(index + 1);
    await expect(main(page)).toHaveAttribute("data-search-state", "loading");
    // Nothing of the query before stays.
    await expect(hits(page)).toHaveCount(0);
    await expect(messageCount(page)).toHaveCount(0);
  }
  expect(waiting.map(({ q }) => q)).toEqual(queries);
  expect(searches.aborted).toEqual(["export", "phone"]);
  await waiting[2]!.answer();
  const { count } = await apiHits(fixture.staff, "monday");
  await expect(messageCount(page)).toHaveAttribute("data-count", String(count));
  for (const text of await hits(page).locator("mark").allTextContents()) expect(text).toBe("Monday");

  // The same query in another spelling, a type and a filter of the other types ask nothing new.
  await field(page).fill("  MONDAY ");
  await field(page).press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("  MONDAY ");
  await tab(page, /^Tasks/).click();
  await main(page).getByRole("switch", { name: "Include closed" }).click();
  await expect(page).toHaveURL(/[?&]includeClosed=true(&|$)/);
  await expect(main(page)).toHaveAttribute("data-search-state", "empty");
  expect(searches.sent).toEqual(["header", ...queries]);
  expect(await searches.most()).toBe(1);
  expect(errors).toEqual([]);
});

test("an answer that comes after a newer one changes nothing", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  // A transport that cannot abort: the answer to the older query arrives in the page.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.fetch = (input, init) =>
      send(input, typeof input === "string" && input.includes("type=message") ? { ...init, signal: undefined } : init);
  });
  await openAs(page, fixture.staff, "/app/search?type=message");
  await expect(messagesTab(page)).toHaveAttribute("aria-selected", "true");
  let answerOlder: (() => Promise<void>) | undefined;
  await page.route(isMessageSearch, (route) => {
    if (new URL(route.request().url()).searchParams.get("q") !== "export") return route.continue();
    answerOlder = () => route.continue();
  });
  await field(page).fill("export");
  await expect.poll(() => answerOlder !== undefined).toBe(true);
  await field(page).fill("monday");
  const expected = await apiHits(fixture.staff, "monday");
  const ids = () => hits(page).evaluateAll((rows) => rows.map((node) => node.getAttribute("data-result-id")));
  await expect(messageCount(page)).toHaveAttribute("data-count", String(expected.count));
  expect(await ids()).toEqual(expected.items.map(({ messageId }) => messageId));

  const late = page.waitForResponse((response) => isMessageSearch(new URL(response.url())));
  await answerOlder!();
  const answer = await shown(page, late);
  expect(new URL(answer.url()).searchParams.get("q")).toBe("export");
  expect(((await answer.json()) as MessageSearchResponse).items.length).toBeGreaterThan(0);
  expect(await ids()).toEqual(expected.items.map(({ messageId }) => messageId));
  await expect(messageCount(page)).toHaveAttribute("data-count", String(expected.count));
  expect(errors).toEqual([]);
});

test("the focus is left alone once the person moved it", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const searches = await recordMessageSearches(page);
  await openAs(page, fixture.staff, messagesPath("header"));
  await hits(page).first().getByRole("link").focus();
  // Out of the results, then nowhere, while the next results load.
  let answer!: () => void;
  let held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(isMessageSearch, async (route) => {
    await held;
    await route.continue();
  });
  await field(page).fill("phone");
  await expect(main(page)).toHaveAttribute("data-search-state", "loading");
  await field(page).blur();
  answer();
  await expect(main(page)).toHaveAttribute("data-search-state", "results");
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  // Back to a hit of the second page: whoever goes elsewhere gets no more pages.
  await page.goto(messagesPath(PAGED_QUERY));
  await main(page).getByRole("button", { name: "Load more messages" }).click();
  await hits(page).nth(30).getByRole("link").click();
  await expect(page).toHaveURL(/\/app\/messages\//);
  // The address changes before the page does; until then the search is still open.
  await expect(page.locator("[data-slot=message-stream]")).toBeVisible();
  held = new Promise<void>((resolve) => (answer = resolve));
  const before = searches.sent.length;
  await page.goBack();
  await expect(main(page)).toHaveAttribute("data-search-state", "loading");
  await field(page).focus();
  const first = page.waitForResponse((response) => isMessageSearch(new URL(response.url())));
  answer();
  await shown(page, first);
  await expect(hits(page)).toHaveCount(25);
  expect(searches.sent).toHaveLength(before + 1);
  await expect(field(page)).toBeFocused();
  expect(errors).toEqual([]);
});

for (const [status, error] of [[403, "FORBIDDEN"], [404, "NOT_FOUND"]] as const) {
  test(`a ${status} for any page clears every hit and is not asked again`, async ({ page }) => {
    const errors = collectUnexpectedPageErrors(page);
    const searches = await recordMessageSearches(page);
    let refuses: "nothing" | "next page" | "all" = "nothing";
    let held: Promise<void> | undefined;
    await page.route(isMessageSearch, async (route) => {
      await held;
      const isNext = new URL(route.request().url()).searchParams.has("cursor");
      return refuses === "all" || (refuses === "next page" && isNext)
        ? route.fulfill(errorEnvelope(status, error))
        : route.continue();
    });
    await openAs(page, fixture.staff, messagesPath(PAGED_QUERY));
    // The features go on saying that message search is there.
    for (const refused of ["next page", "all"] as const) {
      await expect(hits(page)).toHaveCount(25);
      refuses = refused;
      if (refused === "next page") {
        await main(page).getByRole("button", { name: "Load more messages" }).focus();
        await page.keyboard.press("Enter");
      } else {
        await hits(page).first().getByRole("link").focus();
        await comeBack(page);
      }
      await expect(main(page)).toHaveAttribute("data-search-state", "error");
      await expect(hits(page)).toHaveCount(0);
      await expect(messageCount(page)).toHaveCount(0);
      await expect(failedMark(page)).toBeVisible();
      await expect(messagesTab(page)).toBeFocused();
      // Each return asks for the other types, which is how the test knows that it was noticed.
      const sent = searches.sent.length;
      for (const cause of [comeBack, comeBack, reconnect]) {
        const others = otherTypesAnswer(page);
        await cause(page);
        await shown(page, others);
      }
      expect(searches.sent).toHaveLength(sent);
      await expect(main(page)).toHaveAttribute("data-search-state", "error");
      // Only the person asks again.
      refuses = "nothing";
      let answer!: () => void;
      held = new Promise<void>((resolve) => (answer = resolve));
      await main(page).getByRole("button", { name: "Retry" }).click();
      // Under way the count is unknown, never a `0`.
      await expect(main(page)).toHaveAttribute("data-search-state", "loading");
      await expect(messageCount(page)).toHaveCount(0);
      answer();
      await expect(hits(page)).toHaveCount(25);
      await expect(failedMark(page)).toHaveCount(0);
      expect(searches.sent).toHaveLength(sent + 1);
    }
    expect(errors).toEqual([]);
  });
}

test("a failed message search shows on Messages only, and is not an empty result", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const corner = await createCorner(["The quokka is on the poster."]);
  const searches = await recordMessageSearches(page);
  let fails = true;
  await page.route(isMessageSearch, (route) =>
    fails ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.continue(),
  );
  await openAs(page, corner.reader, "/app/search?q=quokka");
  await expect(failedMark(page)).toBeVisible();
  await expect(messagesTab(page)).toHaveAccessibleName(/^Messages\s*, could not be searched$/);
  await expect(messageCount(page)).toHaveCount(0);
  // The other types work and say nothing of it.
  await expect(main(page)).toHaveAttribute("data-search-state", "results");
  await expect(main(page).locator("[data-search-result=project]")).toHaveCount(1);
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await tab(page, /^Projects/).click();
  await expect(main(page).locator("[data-search-result=project]")).toHaveCount(1);

  await messagesTab(page).click();
  await expect(main(page)).toHaveAttribute("data-search-state", "error");
  await expect(main(page).getByRole("alert")).toContainText("Messages could not be searched.");
  await expect(main(page).getByText("No messages match")).toHaveCount(0);
  // Repeated only by the person.
  expect(searches.sent).toEqual(["quokka"]);
  await snapshot(page, "failed");
  // Failed again, then answered: the focus stays in the tab.
  const retry = main(page).getByRole("button", { name: "Retry" });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(messagesTab(page)).toBeFocused();
  await expect(retry).toBeVisible();
  fails = false;
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(hit(page, corner.ids[0]!).getByRole("link")).toBeFocused();
  await expect(messageCount(page)).toHaveAttribute("data-count", "1");
  await expect(failedMark(page)).toHaveCount(0);
  expect(searches.sent).toHaveLength(3);

  // A refresh that fails keeps the hits and says so.
  fails = true;
  await comeBack(page);
  await expect(main(page).locator("[data-slot=message-results-stale]")).toContainText("Could not refresh.");
  await expect(hits(page)).toHaveCount(1);
  expect(await searches.most()).toBe(1);
  expect(errors).toEqual([]);
});

test("a hit is gone after the access is lost: on the open screen, and on Back", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const phrase = "The walrus poster is private.";
  const open = await createCorner([phrase]);
  await openAs(page, open.reader, messagesPath("walrus"));
  await hit(page, open.ids[0]!).getByRole("link").focus();
  await removeFromTeam(open.team, open.readerId);
  await comeBack(page);
  await expect(main(page)).toHaveAttribute("data-search-state", "empty");
  await expect(messageCount(page)).toHaveAttribute("data-count", "0");
  await expect(page.getByText(phrase)).toHaveCount(0);
  await expect(messagesTab(page)).toBeFocused();

  const left = await createCorner([phrase]);
  await openAs(page, left.reader, messagesPath("walrus"));
  await hit(page, left.ids[0]!).getByRole("link").click();
  await expect(page.locator(`[data-slot=message-stream] [data-message-id="${left.ids[0]!}"]`)).toBeVisible();
  await removeFromTeam(left.team, left.readerId);
  // Held, so whatever the page would show before the answer is seen.
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(isMessageSearch, async (route) => {
    await held;
    await route.continue();
  });
  await page.goBack();
  await expect(main(page)).toHaveAttribute("data-search-state", "loading");
  await expect(page.getByText(phrase)).toHaveCount(0);
  await expect(messageCount(page)).toHaveCount(0);
  answer();
  await expect(main(page)).toHaveAttribute("data-search-state", "empty");
  await expect(messagesTab(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test("a feature turned off meanwhile takes hits, type and requests away", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const searches = await recordMessageSearches(page);
  await openAs(page, fixture.staff, messagesPath("header"));
  await hits(page).first().getByRole("link").focus();
  await page.route(isMessageSearch, (route) => route.fulfill(errorEnvelope(404, "NOT_FOUND")));
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/capabilities`,
    (route) => route.fulfill({ json: { ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: false } }),
  );
  await comeBack(page);
  await expect(messagesTab(page)).toHaveCount(0);
  await expect(hits(page)).toHaveCount(0);
  await expect(tab(page, /^All/)).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, /^All/)).toBeFocused();
  expect(searches.sent).toHaveLength(2);
  await field(page).fill("phone");
  await expect(page).toHaveURL(/[?&]q=phone(&|$)/);
  await comeBack(page);
  await expect(main(page)).toHaveAttribute("data-search-state", "empty");
  expect(searches.sent).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("the states at every width, with targets for a finger", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  // Long names and a text without a break.
  await openAs(page, fixture.staff, messagesPath("segment"));
  await expect(hits(page)).toHaveCount(1);
  await snapshot(page, "long-text");
  await page.goto(messagesPath("review"));
  await expect(main(page)).toHaveAttribute("data-search-state", "results");
  await snapshot(page, "results");
  // The seven types fit between the phone and the wide layout too.
  for (const width of [640, 768, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await settle(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}`).toBeLessThanOrEqual(0);
    // Read at once, so nothing moves between the two boxes.
    const outside = await main(page)
      .getByRole("tablist")
      .evaluate((list) => {
        const box = list.getBoundingClientRect();
        return [...list.querySelectorAll("[role=tab]")].filter((node) => {
          const { right, bottom } = node.getBoundingClientRect();
          return right > box.right || bottom > box.bottom;
        }).length;
      });
    expect(outside, `${width}`).toBe(0);
  }
  await page.setViewportSize(TABS);
  for (const target of [messagesTab(page), hits(page).first().getByRole("link")]) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  }
  await page.goto(messagesPath(`nothing${shortId()}`));
  await expect(main(page)).toHaveAttribute("data-search-state", "empty");
  await expect(messageCount(page)).toHaveAttribute("data-count", "0");
  await expect(main(page).getByText("No messages match", { exact: true })).toBeVisible();
  await snapshot(page, "empty");
  await page.route(isMessageSearch, () => undefined);
  await page.goto(messagesPath("review"));
  await expect(main(page)).toHaveAttribute("data-search-state", "loading");
  await snapshot(page, "loading");
  expect(errors).toEqual([]);
});
