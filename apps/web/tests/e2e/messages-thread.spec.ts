import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import type { Message } from "@dotteam/shared/contracts/conversations";
import { E2E_ORIGIN } from "../../playwright.config";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId } from "./member-admin-fixture";
import {
  assignTask,
  capabilitiesAnswer,
  closeProject,
  comeBack,
  createMessagesFixture,
  DESKTOP,
  errorEnvelope,
  forgetChannelLimit,
  forgetSendLimit,
  GATE_VIEWPORTS,
  HISTORY_LENGTH,
  mention,
  mentionOnTask,
  MESSAGES_PAGE,
  openRoom,
  oversightReads,
  post,
  readUntil,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  storedTexts,
  TABS,
  untilListRead,
  WIDE,
  withApi,
  type MessagesFixture,
} from "./messages-fixture";

// TASK-190 (UI-11, `HM-R5`): threads, the way in from a project and from the
// Inbox and the way back, against the real Worker. A mocked answer stands only
// for a lost one. `gate:messages-thread` gates the snapshots.

const GATE_GROUP = "messages-thread";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.MESSAGES_THREAD_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;

let fixture: MessagesFixture;

// In order in one worker; a failed test does not hold back the others.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  fixture = await createMessagesFixture();
});

const roomPath = (id: string, search = "") => `${MESSAGES_PAGE}/${id}${search}`;
const roomPane = (page: Page): Locator => page.locator("section[data-room-state]");
const threadPane = (page: Page): Locator => page.locator("[data-slot=thread-pane]");
const roomStream = (page: Page): Locator => roomPane(page).locator("[data-slot=message-stream]");
const threadStream = (page: Page): Locator => threadPane(page).locator("[data-slot=message-stream]");
const messageIn = (scope: Locator, id: string): Locator => scope.locator(`[data-message-id="${id}"]`);
const repliesLink = (page: Page, id: string): Locator => messageIn(roomPane(page), id).getByRole("link", { name: /repl(y|ies)$/ });
const replyField = (page: Page): Locator => threadPane(page).getByRole("textbox", { name: /^Reply to / });
const roomField = (page: Page): Locator => page.getByRole("textbox", { name: /^Message / });
const alerts = (page: Page): Locator => page.locator("[data-slot=thread-alerts]");
const returnLink = (page: Page): Locator => page.locator("[data-slot=return-link]").getByRole("link");
const listRow = (page: Page, id: string): Locator => page.locator(`[data-room-id="${id}"]`);
const inboxRow = (page: Page, messageId: string, roomId: string): Locator =>
  page.locator(`[data-slot=inbox-item] a[href*="/${roomId}?"][href*="at=${messageId}"]`);
const search = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);
const pageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** Every message of a room, oldest first; with `rootId` the replies of a thread. */
async function messagesOf(persona: Persona, roomId: string, rootId?: string): Promise<Message[]> {
  return withApi(persona, async (api) => {
    const thread = rootId === undefined ? "" : `&rootId=${rootId}`;
    const response = await api.get(`${ROOMS_API}/${roomId}/messages?limit=50${thread}`);
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { items: Message[] }).items;
  });
}

async function chooseAction(page: Page, message: Locator, name: string): Promise<void> {
  await message.hover();
  await message.getByRole("button", { name: /^Actions for the message/ }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Moves inside the app, as a link on the page would. */
const goInApp = (page: Page, appPath: string) => page.evaluate((to) => window.history.pushState({}, "", to), appPath);
const unreadBadge = (page: Page, roomId: string) => listRow(page, roomId).locator("[data-slot=room-unread] .sr-only");
const scrollTo = (stream: Locator, end: "start" | "end") =>
  stream.evaluate((element, to) => element.scrollTo(0, to === "end" ? element.scrollHeight : 0), end);

/** Every read of one room, also of its threads, from now on. */
function readsOf(page: Page, roomId: string): string[] {
  const reads: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname.startsWith(`${ROOMS_API}/${roomId}`)) reads.push(url.pathname + url.search);
  });
  return reads;
}

/** `count` messages of the colleague, each of several lines, so few fit in view. */
async function writeLong(roomId: string, count: number, rootId?: string): Promise<string[]> {
  await forgetSendLimit(fixture.colleagueId);
  return withApi(fixture.colleague, async (api) => {
    const ids: string[] = [];
    for (let index = 1; index <= count; index += 1) ids.push(await post(api, roomId, `Sheet ${index}.\nSize A4.\nMatte.`, rootId));
    return ids;
  });
}

/** A team channel of the Owner, who leaves the team with `leave`. */
async function ownerChannel(messages: number) {
  return withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const team = await addTeamMember(owner, await createTeam(owner, `Board ${shortId()}`), ownerId);
    const room = await openRoom(owner, { kind: "team", teamId: team.id, name: `Board notes ${shortId()}` });
    await forgetSendLimit(ownerId);
    const ids: string[] = [];
    for (let index = 1; index <= messages; index += 1) {
      if (index % 30 === 0) await forgetSendLimit(ownerId);
      ids.push(await post(owner, room.id, `Notes of meeting ${index}.`));
    }
    return { roomId: room.id, ids, leave: () => removeFromTeam(team, ownerId) };
  });
}

/** The page asks again which features are on, and all four attempts fail. It needs an installed clock. */
async function failFeatures(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/capabilities`,
    (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")),
  );
  // They are asked again only after a minute.
  let answer = capabilitiesAnswer(page);
  await page.clock.fastForward(61_000);
  await comeBack(page);
  // The next attempt waits for a timer that starts only when the page has the answer.
  for (const wait of [1_000, 2_000, 4_000]) {
    expect((await shown(page, answer)).status()).toBe(503);
    answer = capabilitiesAnswer(page);
    await page.clock.runFor(wait);
  }
  expect((await shown(page, answer)).status()).toBe(503);
}

/** Reads a thread up to one message, as another device of the person would. */
async function readThread(persona: Persona, rootId: string, messageId: string): Promise<void> {
  await withApi(persona, async (api) => {
    const response = await api.post(`/api/v1/messages/${rootId}/read`, { headers: { Origin: E2E_ORIGIN }, data: { messageId } });
    expect(response.status(), await response.text()).toBe(200);
  });
}

/** A channel of the team with a root message by the Director and `replies` by the colleague; `before` messages of the colleague stand above it. */
async function channelWithThread(replies: number, before = 0): Promise<{ roomId: string; rootId: string; name: string }> {
  // This file opens more channels than one leader may in an hour.
  await forgetChannelLimit(fixture.directorId);
  const room = await withApi(fixture.director, (api) =>
    openRoom(api, { kind: "team", teamId: fixture.team.id, name: `Thread ${shortId()}` }),
  );
  if (before > 0) await writeLong(room.id, before);
  const rootId = await withApi(fixture.director, (api) => post(api, room.id, "Which paper do we use?"));
  await withApi(fixture.colleague, async (api) => {
    for (let index = 1; index <= replies; index += 1) await post(api, room.id, `Reply ${index} about the paper.`, rootId);
  });
  return { roomId: room.id, rootId, name: room.name };
}

test("keyboard at 1366 px: open a thread from its message, reply once, and Escape returns to the message", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { roomId, rootId, name } = await channelWithThread(2);
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(repliesLink(page, rootId)).toHaveText("2 replies");
  await repliesLink(page, rootId).focus();
  await page.keyboard.press("Enter");
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(page.getByRole("heading", { name: "Thread", exact: true })).toBeFocused();
  expect(search(page)).toEqual({ thread: rootId });

  // The root once, then the replies oldest first, beside the room.
  await expect(threadStream(page).getByRole("article")).toHaveCount(3);
  await expect(threadStream(page).getByText("Which paper do we use?")).toHaveCount(1);
  await expect(threadStream(page).getByRole("list", { name: "Replies" })).toContainText(/Reply 1 .*Reply 2 /s);
  await expect(roomStream(page)).toBeVisible();
  await expect(page.getByRole("textbox", { name: `Reply to Dewi Director’s message in ${name}`, exact: true })).toBeVisible();
  await expect(alerts(page)).toHaveAttribute("data-choice", "none");

  // A text for the room stays its own.
  await roomField(page).fill("For everyone");
  await replyField(page).fill("The matte one.");
  await page.keyboard.press("Enter");
  await expect(threadStream(page).getByText("The matte one.")).toHaveCount(1);
  await expect(replyField(page)).toHaveValue("");
  await expect(roomField(page)).toHaveValue("For everyone");
  await expect(page.locator("[data-slot=outbox-entry]")).toHaveCount(0);
  await expect(repliesLink(page, rootId)).toHaveText("3 replies");
  // Replying follows the thread; the reply is no message of the room.
  await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
  await expect(roomStream(page).getByText("The matte one.")).toHaveCount(0);
  expect((await storedTexts(roomId)).filter((text) => text === "The matte one.")).toHaveLength(1);

  // The menu takes its own Escape, the thread the next one.
  const actions = messageIn(threadPane(page), rootId).getByRole("button", { name: /^Actions/ });
  await actions.focus();
  // Twice: closing the thread takes a moment, and the second menu needs it open.
  for (let round = 1; round <= 2; round += 1) {
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Reply in thread" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(actions).toBeFocused();
    await page.evaluate(() => new Promise((resolve) => setTimeout(() => requestAnimationFrame(resolve), 100)));
    expect(search(page)).toEqual({ thread: rootId });
  }
  await page.keyboard.press("Escape");
  await expect(threadPane(page)).toHaveCount(0);
  await expect(repliesLink(page, rootId)).toBeFocused();
  expect(search(page)).toEqual({});
  await expect(roomField(page)).toHaveValue("For everyone");
  await roomField(page).fill("");
  expect(errors).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("390 px: the thread covers the room, clears its replies from the count, and closing keeps the place", async ({ page }) => {
    const { roomId, rootId } = await channelWithThread(1, 8);
    await withApi(fixture.staff, (api) => post(api, roomId, "I would take the matte one.", rootId));
    await withApi(fixture.colleague, async (api) => {
      await post(api, roomId, "Then I order it.", rootId);
      for (let index = 1; index <= 16; index += 1) await post(api, roomId, `Note ${index} for the print.`);
    });
    await openAs(page, fixture.staff, MESSAGES_PAGE, TABS);
    await expect(listRow(page, roomId).locator("[data-slot=room-unread] .sr-only")).toHaveText(/ 2 new replies$/);
    await listRow(page, roomId).getByRole("link").tap();
    // Reading to the end of the room leaves the reply.
    await roomStream(page).evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await expect(listRow(page, roomId).locator("[data-slot=room-unread] .sr-only")).toHaveText("2 new replies");
    const link = repliesLink(page, rootId);
    await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
    for (const control of [link, messageIn(roomPane(page), rootId).getByRole("button", { name: /^Actions/ })]) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    }
    const before = await roomStream(page).evaluate((element) => element.scrollTop);
    expect(before).toBeGreaterThan(0);
    await link.tap();
    await expect(page.getByRole("heading", { level: 1, name: "Thread" })).toBeVisible();
    await expect(roomStream(page)).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(listRow(page, roomId).locator("[data-slot=room-unread]")).toHaveCount(0);
    expect(await pageOverflow(page)).toBe(0);
    await page.getByRole("button", { name: "Close thread" }).tap();
    await expect(roomStream(page)).toBeVisible();
    expect(await roomStream(page).evaluate((element) => element.scrollTop)).toBe(before);
    await expect(link).toBeFocused();
  });
});

test("messages that arrive under an open thread stay unread on a phone until the room is visible again", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`), TABS);
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await withApi(fixture.colleague, (api) => post(api, roomId, "A new one for the room."));
  await untilListRead(page, () => comeBack(page));
  await expect(roomStream(page).getByText("A new one for the room.")).toHaveCount(1);
  await untilListRead(page, () => comeBack(page));
  await expect(listRow(page, roomId).locator("[data-slot=room-unread] .sr-only")).toContainText("new message");
  // Opened by its link, so there is no room in the history: closing puts it in this place.
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(roomStream(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(roomPath(roomId));
  await expect(listRow(page, roomId).locator("[data-slot=room-unread]")).toHaveCount(0);
});

test("a thread seen before whose read failed for good marks nothing on that visit; the next visit does", async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, rootId } = await channelWithThread(1);
  await withApi(fixture.staff, (api) => post(api, roomId, "I follow this.", rootId));
  const marks: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === `/api/v1/messages/${rootId}/read`) marks.push(request.postData() ?? "");
  });
  await openAs(page, fixture.staff, roomPath(roomId));
  await repliesLink(page, rootId).click();
  await expect(threadStream(page).getByRole("article")).toHaveCount(3);
  await page.getByRole("button", { name: "Close thread" }).click();
  marks.length = 0;

  const last = await withApi(fixture.colleague, (api) => post(api, roomId, "An unread reply.", rootId));
  const badge = listRow(page, roomId).locator("[data-slot=room-unread] .sr-only");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("1 new reply");
  let failing = true;
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && url.searchParams.get("rootId") === rootId,
    (route) => (failing ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.fallback()),
  );
  await repliesLink(page, rootId).click();
  // Not from the cache while the read still tries.
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "loading");
  await expect(alerts(page)).toHaveCount(0);
  await expect(threadPane(page).locator("[data-slot=thread-stale]")).toBeVisible({ timeout: 30_000 });
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  await expect(threadPane(page)).not.toContainText("An unread reply.");
  await untilListRead(page, () => comeBack(page));
  expect(marks).toEqual([]);
  // A later refresh brings the reply, but this visit still marks nothing.
  failing = false;
  await comeBack(page);
  await expect(threadPane(page)).toContainText("An unread reply.");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("1 new reply");
  expect(marks).toEqual([]);

  await page.getByRole("button", { name: "Close thread" }).click();
  await repliesLink(page, rootId).click();
  await expect(badge).toHaveCount(0);
  expect(marks.map((body) => JSON.parse(body) as unknown)).toEqual([{ messageId: last }]);
});

test("a link past the first unread message leaves the room unread", async ({ page }) => {
  const { roomId } = await channelWithThread(0);
  const badge = unreadBadge(page, roomId);
  const written = await writeLong(roomId, 20);
  await openAs(page, fixture.staff, roomPath(roomId, `?at=${written.at(-1)}`));
  await expect(messageIn(roomPane(page), written.at(-1)!)).toBeFocused();
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("21 new messages");
  // Looking up at them and coming back is reading them.
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
  // So many arrive at once that the end is followed past the first of them.
  await writeLong(roomId, 12);
  await untilListRead(page, () => comeBack(page));
  await expect(roomStream(page).getByRole("article")).toHaveCount(33);
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("12 new messages");
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);

  // The room is held from this visit, and the link leads to a message that it lacks.
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  await expect(roomPane(page)).toHaveCount(0);
  const later = await writeLong(roomId, 12);
  // The answer about the linked message comes before the refresh that brings it.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const isRefresh = (url: URL) => url.pathname === `${ROOMS_API}/${roomId}/messages` && !url.searchParams.has("around");
  await page.route(isRefresh, async (route) => {
    await released;
    return route.fallback();
  });
  const found = page.waitForResponse((response) => new URL(response.url()).searchParams.has("around"));
  await goInApp(page, roomPath(roomId, `?at=${later.at(-1)}`));
  await shown(page, found);
  await expect(page.locator("[data-slot=linked-message]")).toHaveCount(0);
  await expect(roomPane(page).getByRole("article")).toHaveCount(0);
  release();
  await expect(messageIn(roomPane(page), later.at(-1)!)).toBeFocused();
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("12 new messages");

  // The room opens at them, and a link in the open room leads past them.
  await page.goto(roomPath(roomId));
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await goInApp(page, roomPath(roomId, `?at=${later.at(-1)}`));
  await expect(messageIn(roomPane(page), later.at(-1)!)).toBeFocused();
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("12 new messages");
});

test("a burst into a room with room to spare is not read before the person scrolls through it", async ({ page }) => {
  const { roomId } = await channelWithThread(0);
  const badge = unreadBadge(page, roomId);
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(badge).toHaveCount(0);
  await untilListRead(page, () => comeBack(page));
  // More than one screen of them, and the first ones would fit below the only message.
  const burst = await writeLong(roomId, 10);
  await untilListRead(page, () => comeBack(page));
  await expect(messageIn(roomPane(page), burst.at(-1)!)).toBeInViewport({ ratio: 1 });
  await expect(messageIn(roomPane(page), burst[0]!)).not.toBeInViewport();
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("10 new messages");
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
  // The button to the end passes over them too.
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await writeLong(roomId, 10);
  await untilListRead(page, () => comeBack(page));
  await roomPane(page).getByRole("button", { name: "10 new messages" }).click();
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("10 new messages");
});

test("messages that scrolled by under an open thread on a phone stay unread after it closes", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1, 8);
  const badge = unreadBadge(page, roomId);
  await openAs(page, fixture.staff, roomPath(roomId), TABS);
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
  await repliesLink(page, rootId).click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  // A few at a time, each less than a screen, together more than one.
  const written: string[] = [];
  for (let round = 1; round <= 4; round += 1) {
    written.push(...(await writeLong(roomId, 3)));
    await untilListRead(page, () => comeBack(page));
    await expect(messageIn(roomPane(page), written.at(-1)!)).toHaveCount(1);
  }
  await page.getByRole("button", { name: "Close thread" }).click();
  // Focus takes the person back to the message of the thread, above all of them.
  await expect(repliesLink(page, rootId)).toBeFocused();
  await expect(messageIn(roomPane(page), written.at(-1)!)).not.toBeInViewport();
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("12 new messages");
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
});

test("a message taller than the screen that arrived under an open thread stays unread until its start is seen", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  const badge = unreadBadge(page, roomId);
  const tall = Array.from({ length: 60 }, (_, line) => `Line ${line + 1} of the print list.`).join("\n");
  const postTall = () => withApi(fixture.colleague, (api) => post(api, roomId, tall));
  await postTall();
  await openAs(page, fixture.staff, roomPath(roomId), TABS);
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  // Only the end of the last message is on the screen now, and it is read.
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
  await scrollTo(roomStream(page), "start");
  await repliesLink(page, rootId).click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await page.getByRole("button", { name: "Close thread" }).click();
  await scrollTo(roomStream(page), "end");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "true");
  await page.goForward();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  const last = await postTall();
  await untilListRead(page, () => comeBack(page));
  await expect(messageIn(roomPane(page), last)).toHaveCount(1);
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(repliesLink(page, rootId)).toBeFocused();
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("1 new message");
  await scrollTo(roomStream(page), "start");
  await expect(roomStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(roomStream(page), "end");
  await expect(badge).toHaveCount(0);
});

test("a thread opens at its unread replies, and a link past them leaves them unread until they were seen", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  await withApi(fixture.staff, (api) => post(api, roomId, "I follow this.", rootId));
  const replies = await writeLong(roomId, 20, rootId);
  const badge = unreadBadge(page, roomId);
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}&at=${replies.at(-1)}&from=inbox`));
  await expect(messageIn(threadPane(page), replies.at(-1)!)).toBeFocused();
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("20 new replies");

  await page.goto(roomPath(roomId, `?thread=${rootId}`));
  await expect(messageIn(threadPane(page), replies[0]!)).toBeInViewport({ ratio: 1 });
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("20 new replies");
  await scrollTo(threadStream(page), "end");
  await expect(badge).toHaveCount(0);
});

test("a first unread reply that opening pushes just out of view stays unread", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  await withApi(fixture.staff, async (api) => {
    for (let index = 1; index <= 8; index += 1) await post(api, roomId, `Note ${index} for this thread.`, rootId);
  });
  const replies = await writeLong(roomId, 14, rootId);
  const badge = unreadBadge(page, roomId);
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`));
  await expect(messageIn(threadPane(page), replies[0]!)).toBeInViewport({ ratio: 1 });
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  // A window in which the end is 40 px further than the place of the first unread reply.
  const below = await threadStream(page).evaluate((region) => region.scrollHeight - region.scrollTop - region.clientHeight);
  // Away from the page first: growing the window around it would show the reply together with the end.
  await page.goto("about:blank");
  await page.setViewportSize({ ...DESKTOP, height: DESKTOP.height + Math.round(below) - 40 });
  await page.goto(roomPath(roomId, `?thread=${rootId}`));
  await expect(messageIn(threadPane(page), replies.at(-1)!)).toBeInViewport({ ratio: 1 });
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  await expect(messageIn(threadPane(page), replies[0]!)).not.toBeInViewport({ ratio: 1 });
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("14 new replies");
  await scrollTo(threadStream(page), "start");
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(threadStream(page), "end");
  await expect(badge).toHaveCount(0);
});

for (const way of ["Follow", "a first reply"]) {
  test(`${way} in a thread that was read to its end makes no old reply unread`, async ({ page }) => {
    const { roomId, rootId } = await channelWithThread(0);
    const replies = await writeLong(roomId, 15, rootId);
    const marked = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname === `/api/v1/messages/${rootId}/read`,
    );
    await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`));
    await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
    await expect(messageIn(threadPane(page), replies[0]!)).not.toBeInViewport();
    // Opening it at its end marks it read, before the person follows it.
    expect((await marked).status()).toBe(200);
    if (way === "Follow") await page.getByRole("button", { name: "Follow this thread" }).click();
    else {
      await replyField(page).fill("I follow this now.");
      await page.keyboard.press("Enter");
    }
    await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
    await untilListRead(page, () => comeBack(page));
    await untilListRead(page, () => comeBack(page));
    await expect(unreadBadge(page, roomId)).toHaveCount(0);
    // From now on a new reply counts.
    await page.getByRole("button", { name: "Close thread" }).click();
    await withApi(fixture.colleague, (api) => post(api, roomId, "One more.", rootId));
    await untilListRead(page, () => comeBack(page));
    await expect(unreadBadge(page, roomId)).toHaveText("1 new reply");
  });
}

test("Follow in a thread whose end was not in view counts its replies as unread", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  const replies = await writeLong(roomId, 15, rootId);
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}&at=${replies[0]}`));
  await expect(messageIn(threadPane(page), replies[0]!)).toBeFocused();
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  await page.getByRole("button", { name: "Follow this thread" }).click();
  await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
  await untilListRead(page, () => comeBack(page));
  await expect(unreadBadge(page, roomId)).toHaveText("15 new replies");
});

test("a long thread with two new replies is read at its end, whatever waits in another thread", async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, rootId: other } = await channelWithThread(0);
  const rootId = await withApi(fixture.director, (api) => post(api, roomId, "And which ink?"));
  await withApi(fixture.staff, async (api) => {
    for (const root of [other, rootId]) await post(api, roomId, "I follow this.", root);
  });
  await writeLong(roomId, 20, other);
  await writeLong(roomId, 15, other);
  await writeLong(roomId, 18, rootId);
  await readThread(fixture.staff, rootId, (await writeLong(roomId, 15, rootId)).at(-1)!);
  await writeLong(roomId, 2, rootId);
  const badge = unreadBadge(page, roomId);
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(badge).toHaveText("2 new messages, 37 new replies");
  await page.goto(roomPath(roomId, `?thread=${rootId}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await scrollTo(threadStream(page), "end");
  await expect(badge).toHaveText("35 new replies");
  await expect(threadPane(page).getByRole("button", { name: "Show earlier replies" })).toHaveCount(1);
});

test("a thread opens and is read by its own count, not by that of the other threads", async ({ page }) => {
  test.setTimeout(60_000);
  const { roomId, rootId: other } = await channelWithThread(0);
  const [rootId, plain] = await withApi(fixture.director, async (api) => [
    await post(api, roomId, "And which ink?"),
    await post(api, roomId, "And which box?"),
  ]);
  await withApi(fixture.staff, async (api) => {
    for (const root of [other, rootId!]) await post(api, roomId, "I follow this.", root);
  });
  await writeLong(roomId, 15, other);
  await readThread(fixture.staff, rootId!, (await writeLong(roomId, 19, rootId)).at(-1)!);
  const [newest] = await writeLong(roomId, 1, rootId);
  await writeLong(roomId, 20, plain);
  const badge = unreadBadge(page, roomId);
  // The link leads to the only unread reply, so nothing was passed over.
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}&at=${newest}`));
  await expect(messageIn(threadPane(page), newest!)).toBeFocused();
  await expect(badge).toHaveText("15 new replies");
  // Nothing is counted in a thread that is not followed, so it opens at its end.
  await page.goto(roomPath(roomId, `?thread=${plain}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  await expect(badge).toHaveText("15 new replies");
});

for (const othersWait of [false, true]) test(`a thread that was read a moment ago opens at its end ${othersWait ? "after its read, while another thread has new replies" : "before it is read again"}`, async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  await withApi(fixture.staff, (api) => post(api, roomId, "I follow this.", rootId));
  if (othersWait) {
    const other = await withApi(fixture.director, (api) => post(api, roomId, "And which ink?"));
    await withApi(fixture.staff, (api) => post(api, roomId, "I follow this too.", other));
    await writeLong(roomId, 1, other);
  }
  await writeLong(roomId, 15, rootId);
  await openAs(page, fixture.staff, roomPath(roomId));
  await repliesLink(page, rootId).click();
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(threadStream(page), "end");
  if (othersWait) await expect(unreadBadge(page, roomId)).toHaveText("1 new reply");
  else await expect(unreadBadge(page, roomId)).toHaveCount(0);
  await page.getByRole("button", { name: "Close thread" }).click();
  // What is held still says 15 unread. A list that says none is enough; one that counts another thread is not.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route((url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && url.searchParams.has("rootId"), async (route) => {
    await released;
    return route.fallback().catch(() => undefined);
  });
  try {
    await repliesLink(page, rootId).click();
    if (othersWait) {
      await expect(threadPane(page)).toHaveAttribute("data-thread-state", "loading");
      release();
    }
    await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
    await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  } finally {
    release();
  }
});

test("offline, a room and a thread that were never read say so, and open once the network is back", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(repliesLink(page, rootId)).toBeVisible();
  await page.context().setOffline(true);
  await repliesLink(page, rootId).click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "error");
  await expect(threadPane(page).getByRole("button", { name: "Retry" })).toBeVisible();
  await page.context().setOffline(false);
  await expect(threadPane(page)).toContainText("Reply 1 about the paper.");
  // The thread stands where the list was.
  await page.getByRole("button", { name: "Close thread" }).click();
  await page.context().setOffline(true);
  await listRow(page, fixture.review.id).getByRole("link").click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error");
  await expect(roomPane(page).getByRole("button", { name: "Retry" })).toBeVisible();
  await page.context().setOffline(false);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
});

/** A team of its own with the person and the colleague, its channel, its project with a discussion, and the way out and back in. */
async function ownRooms(personId: string) {
  return withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    await forgetChannelLimit(ownerId);
    let team = await createTeam(owner, `Back again ${shortId()}`);
    for (const id of [personId, fixture.colleagueId]) team = await addTeamMember(owner, team, id);
    const channel = await openRoom(owner, { kind: "team", teamId: team.id, name: `Return ${shortId()}` });
    const project = await createProject(owner, { name: `Return project ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
    const discussion = await openRoom(owner, { kind: "project", projectId: project.id });
    return {
      team,
      channel,
      project,
      discussion,
      leave: async () => void (team = await removeFromTeam(team, personId)),
      rejoin: () => withApi(OWNER_PERSONA, async (api) => void (team = await addTeamMember(api, team, personId))),
    };
  });
}

/** The person loses the access to the open room and gets it back, in a page that is never loaded again. */
async function loseAndRegain(page: Page, { leave, rejoin }: { leave: () => Promise<void>; rejoin: () => Promise<void> }): Promise<void> {
  await leave();
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.getByText("This conversation is not available.")).toBeVisible();
  await rejoin();
}

test("a room that was denied opens again from the Inbox and from its project once the person is back", async ({ page }) => {
  test.setTimeout(60_000);
  const rooms = await ownRooms(fixture.staffId);
  const { channel, project, discussion } = rooms;
  const [asked, rootId, reply] = await withApi(fixture.colleague, async (api) => {
    const root = await post(api, channel.id, "Who has the samples?");
    const response = await api.post(`${ROOMS_API}/${channel.id}/messages`, {
      headers: commandHeaders(),
      data: { text: "Perhaps you?", rootId: root, mentionUserIds: [fixture.staffId] },
    });
    expect(response.status(), await response.text()).toBe(201);
    await post(api, discussion.id, "The plan is ready.");
    return [await mention(api, channel.id, "Please bring the samples.", fixture.staffId), root, ((await response.json()) as { messageId: string }).messageId];
  });
  const toInbox = async () => {
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
    await page.getByRole("tab", { name: /^Updates/ }).click();
    await comeBack(page);
  };
  await openAs(page, fixture.staff, roomPath(channel.id));
  await expect(messageIn(roomPane(page), asked!)).toBeVisible();
  await loseAndRegain(page, rooms);
  await toInbox();
  await inboxRow(page, asked!, channel.id).click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await expect(messageIn(roomPane(page), asked!)).toBeFocused();

  // One thread alone was refused, the room is still open.
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/${channel.id}/messages` && url.searchParams.has("rootId"),
    (route) => route.fulfill(errorEnvelope(404, "NOT_FOUND")),
    { times: 1 },
  );
  await repliesLink(page, rootId!).click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "denied");
  await toInbox();
  await inboxRow(page, reply!, channel.id).click();
  await expect(messageIn(threadPane(page), reply!)).toBeFocused();
  // The thread stands where the list was.
  await page.getByRole("button", { name: "Close thread" }).click();

  await listRow(page, discussion.id).getByRole("link").click();
  await expect(roomPane(page)).toContainText("The plan is ready.");
  await loseAndRegain(page, rooms);
  await goInApp(page, `/app/projects/${project.id}`);
  await page.getByRole("navigation", { name: "Project", exact: true }).getByRole("link", { name: "Discussion" }).click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await expect(roomPane(page)).toContainText("The plan is ready.");
});

test("1366 px: a room that was denied with its thread open has its way back to the list, and opens from there", async ({ page }) => {
  const rooms = await ownRooms(fixture.staffId);
  const rootId = await withApi(fixture.colleague, (api) => post(api, rooms.channel.id, "Who has the samples?"));
  await openAs(page, fixture.staff, roomPath(rooms.channel.id, `?thread=${rootId}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(listRow(page, rooms.channel.id)).toBeHidden();
  await loseAndRegain(page, rooms);
  await expect(threadPane(page)).toHaveCount(0);
  await untilListRead(page, () => comeBack(page));
  // The list is still away, so the room itself has the way to it.
  await expect(listRow(page, rooms.channel.id)).toBeHidden();
  await page.getByRole("link", { name: "Back to all conversations" }).click();
  await listRow(page, rooms.channel.id).getByRole("link").click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await expect(messageIn(roomPane(page), rootId)).toBeVisible();
});

test("New channel with the name of a room that was denied opens it once the person is back", async ({ page }) => {
  const rooms = await ownRooms(fixture.directorId);
  await openAs(page, fixture.director, roomPath(rooms.channel.id));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await loseAndRegain(page, rooms);
  await untilListRead(page, () => comeBack(page));
  // The list names the room again; the room itself waits for the person.
  await expect(listRow(page, rooms.channel.id)).toBeVisible();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  await page.getByRole("button", { name: "New channel" }).click();
  await dialog.getByRole("combobox", { name: "Team" }).click();
  await page.getByRole("option", { name: rooms.team.name }).click();
  await dialog.getByRole("textbox", { name: "Channel name" }).fill(rooms.channel.name);
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByText(`“${rooms.channel.name}” exists already, so it was opened.`)).toBeVisible();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
});

test("New channel with the name of a channel that is open under oversight starts no recorded read", async ({ page }) => {
  const { roomId, name } = await channelWithThread(0);
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-access", "oversight");
  const reads = readsOf(page, roomId);
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  await page.getByRole("button", { name: "New channel" }).click();
  await dialog.getByRole("combobox", { name: "Team" }).click();
  await page.getByRole("option", { name: fixture.team.name }).click();
  await dialog.getByRole("textbox", { name: "Channel name" }).fill(name);
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByText(`“${name}” exists already. It is in the list.`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await untilListRead(page, () => comeBack(page));
  expect(reads).toEqual([]);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
});

test("under oversight a far message that is shown with its replies again is read again, once", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  await writeLong(roomId, 30);
  await writeLong(roomId, 5);
  await openAs(page, OWNER_PERSONA, roomPath(roomId, `?at=${rootId}`));
  const link = page.getByRole("link", { name: "Show it with its replies" });
  // A refusal is not kept either: the link asks again.
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && url.searchParams.has("rootId"),
    (route) => route.fulfill(errorEnvelope(404, "NOT_FOUND")),
    { times: 1 },
  );
  await link.click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "denied");
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(threadPane(page)).toHaveCount(0);
  await link.click();
  await expect(threadPane(page)).toContainText("No replies yet");
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(threadPane(page)).toHaveCount(0);
  await withApi(fixture.colleague, (api) => post(api, roomId, "Written later.", rootId));
  const reads = readsOf(page, roomId);
  await link.click();
  await expect(threadPane(page)).toContainText("Written later.");
  expect(reads).toHaveLength(1);
  expect(reads[0]).toContain(`rootId=${rootId}`);
});

test("a copied link opens its message, in the room and in a thread, also far back", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: E2E_ORIGIN });
  const history = await messagesOf(fixture.staff, fixture.review.id);
  expect(history).toHaveLength(HISTORY_LENGTH);
  const oldest = history[2]!;
  const root = history.at(-1)!;
  const [, second] = await messagesOf(fixture.staff, fixture.review.id, root.id);
  await openAs(page, fixture.staff, roomPath(fixture.review.id, "?unread=true"));
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  await messageIn(roomPane(page), oldest.id).scrollIntoViewIfNeeded();
  await chooseAction(page, messageIn(roomPane(page), oldest.id), "Copy link");
  await expect(page.getByText(/^Link copied\./)).toBeVisible();
  const toRoom = await page.evaluate(() => navigator.clipboard.readText());
  expect(toRoom).toBe(`${E2E_ORIGIN}${roomPath(fixture.review.id)}?at=${oldest.id}`);

  // A new page load: the message is further back than the first page.
  await page.goto(toRoom);
  const anchored = messageIn(roomPane(page), oldest.id);
  await expect(anchored).toBeFocused();
  await expect(anchored).toHaveAttribute("aria-current", "true");
  await expect(anchored).toBeInViewport({ ratio: 1 });
  await expect(roomPane(page).locator("[aria-current=true]")).toHaveCount(1);

  await page.goto(roomPath(fixture.review.id, `?thread=${root.id}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await chooseAction(page, messageIn(threadPane(page), second!.id), "Copy link");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`${E2E_ORIGIN}${roomPath(fixture.review.id)}?thread=${root.id}&at=${second!.id}`);
  await page.goto(await page.evaluate(() => navigator.clipboard.readText()));
  await expect(messageIn(threadPane(page), second!.id)).toBeFocused();
});

test("an unavailable message or thread never opens other content", async ({ page }) => {
  const [other] = await messagesOf(fixture.staff, fixture.handoff.id);
  const root = (await messagesOf(fixture.staff, fixture.review.id)).at(-1)!;
  const [reply] = await messagesOf(fixture.staff, fixture.review.id, root.id);
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  // Unknown, of another room, and a reply that is no message of the room itself.
  for (const at of ["no-such-message", other!.id, reply!.id]) {
    await page.goto(roomPath(fixture.review.id, `?at=${at}`));
    const notice = page.locator("[data-slot=linked-message]");
    await expect(notice, at).toHaveText(
      "The linked message is not available. It may not exist, or you may not have access to it.",
    );
    await expect(page.locator("[aria-current=true]"), at).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(roomPath(fixture.review.id));
    await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  }
  for (const thread of ["no-such-message", other!.id, reply!.id]) {
    await page.goto(roomPath(fixture.review.id, `?thread=${thread}`));
    await expect(threadPane(page), thread).toHaveAttribute("data-thread-state", "denied");
    await expect(threadPane(page), thread).toContainText("This thread is not available.");
    await expect(threadPane(page).getByRole("article"), thread).toHaveCount(0);
    await expect(threadPane(page).getByRole("textbox"), thread).toHaveCount(0);
    await expect(alerts(page), thread).toHaveCount(0);
    const reads: string[] = [];
    const record = (request: Request) => void (request.url().includes("rootId=") && reads.push(request.url()));
    page.on("request", record);
    await untilListRead(page, () => comeBack(page));
    await untilListRead(page, () => comeBack(page));
    page.off("request", record);
    expect(reads, thread).toEqual([]);
  }
  // In a thread that exists.
  await page.goto(roomPath(fixture.review.id, `?thread=${root.id}&at=${other!.id}`));
  await expect(threadPane(page).locator("[data-slot=linked-message]")).toHaveAttribute("data-state", "unavailable");
  await expect(threadPane(page)).toContainText("Approved.");
});

test("a return target that is no known screen leaves only the way to the room list", async ({ page }) => {
  await openAs(page, fixture.staff, MESSAGES_PAGE, TABS);
  for (const from of ["https://evil.example/", "//evil.example", "/app/projects", "project-tasks", "elsewhere"]) {
    // A team channel has no project to go back to.
    await page.goto(roomPath(fixture.handoff.id, `?from=${encodeURIComponent(from)}`));
    await expect(roomPane(page), from).toHaveAttribute("data-room-state", "open");
    await expect(returnLink(page), from).toHaveCount(0);
    await expect(page.locator("a[href*=evil]"), from).toHaveCount(0);
  }
  await page.getByRole("link", { name: "Back to all conversations" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}${MESSAGES_PAGE}`);
});

test("project: Discussion opens the room and leads back to the same tab; only a room administrator starts one", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const tabs = page.getByRole("navigation", { name: "Project", exact: true });
  await openAs(page, fixture.staff, `/app/projects/${fixture.project.id}/tasks`);
  await tabs.getByRole("link", { name: "Discussion" }).click();
  await expect(page).toHaveURL(`${E2E_ORIGIN}${roomPath(fixture.project.roomId)}?from=project-tasks`);
  await expect(returnLink(page)).toHaveText("Back to project Tasks");
  await chooseAction(page, roomPane(page).getByRole("article").first(), "Reply in thread");
  await replyField(page).fill("I will check the texts.");
  await page.keyboard.press("Enter");
  await expect(threadStream(page).getByText("I will check the texts.")).toHaveCount(1);
  await expect(returnLink(page)).toHaveText("Back to project Tasks");
  await returnLink(page).click();
  await expect(page).toHaveURL(new RegExp(`/app/projects/${fixture.project.id}/tasks`));
  await expect(tabs.getByRole("link", { name: "Discussion" })).toBeFocused();

  const [fresh, closed] = await withApi(OWNER_PERSONA, async (owner) => {
    const base = { teamIds: [fixture.team.id], ownerUserId: fixture.directorId };
    return [
      await createProject(owner, { name: `Brand book ${shortId()}`, ...base }),
      await createProject(owner, { name: `Stopped work ${shortId()}`, ...base }),
    ];
  });
  await closeProject(closed!.id);
  const start = tabs.getByRole("button", { name: "Start discussion" });
  /** Loads the project and waits until it knows whether there is a discussion. */
  async function openProject(id: string): Promise<void> {
    const known = page.waitForResponse((response) => new URL(response.url()).searchParams.get("projectId") === id);
    await page.goto(`/app/projects/${id}`);
    await (await known).finished();
    await expect(tabs.getByRole("link", { name: "Overview" })).toBeVisible();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await openProject(fresh!.id);
  await expect(start).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Discussion" })).toHaveCount(0);

  await signIn(page.context(), fixture.director);
  await openProject(closed!.id);
  await expect(start).toHaveCount(0);
  // A closed project with a discussion still leads to it.
  await openProject(fixture.closedProject.id);
  await expect(tabs.getByRole("link", { name: "Discussion" })).toBeVisible();

  await openProject(fresh!.id);
  const dialog = page.getByRole("dialog", { name: "Start a discussion" });
  await start.click();
  await expect(dialog).toContainText("Everyone who sees the project");
  await page.keyboard.press("Escape");
  await expect(start).toBeFocused();
  // An answer that is lost after the room was made: the retry opens that room.
  await start.click();
  await page.route((url) => url.pathname === ROOMS_API, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  }, { times: 1 });
  await dialog.getByRole("button", { name: "Start discussion" }).click();
  await expect(dialog.getByRole("alert")).toContainText("this never starts a second discussion");
  await expect(dialog.getByRole("button", { name: "Start discussion" })).toBeFocused();
  await dialog.getByRole("button", { name: "Start discussion" }).click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await expect(returnLink(page)).toHaveText("Back to project Overview");
  await expect(dialog).toHaveCount(0);
  expect(errors.filter((error) => !error.includes("503"))).toEqual([]);
});

test("Start discussion: a project that closed meanwhile is named, and closing the dialog always leaves the focus on the page", async ({ page }) => {
  const tabs = page.getByRole("navigation", { name: "Project", exact: true });
  const start = tabs.getByRole("button", { name: "Start discussion" });
  const dialog = page.getByRole("dialog", { name: "Start a discussion" });
  const [closing, started] = await withApi(OWNER_PERSONA, async (owner) => {
    const base = { teamIds: [fixture.team.id], ownerUserId: fixture.directorId };
    return [
      await createProject(owner, { name: `Closing soon ${shortId()}`, ...base }),
      await createProject(owner, { name: `Two leads ${shortId()}`, ...base }),
    ];
  });
  await openAs(page, fixture.director, `/app/projects/${closing!.id}`);
  await start.click();
  await expect(dialog).toBeVisible();
  await closeProject(closing!.id);
  const refused = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === ROOMS_API);
  await dialog.getByRole("button", { name: "Start discussion" }).click();
  expect((await refused).status()).toBe(422);
  await expect(dialog.getByRole("alert")).toHaveText("This project is closed now, so nobody can start a discussion in it.");
  // The project is read again, and its way to start one goes away under the dialog.
  await comeBack(page);
  await expect(page.locator("[data-slot=project-tabs] button")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Overview" })).toBeFocused();

  // Someone else starts the discussion while the dialog is open.
  await page.goto(`/app/projects/${started!.id}`);
  await start.click();
  await expect(dialog).toBeVisible();
  await withApi(OWNER_PERSONA, (owner) => openRoom(owner, { kind: "project", projectId: started!.id }));
  await comeBack(page);
  await expect(page.locator("[data-slot=project-tabs] button")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(tabs.getByRole("link", { name: "Discussion" })).toBeFocused();
});

test("Record decision opens a blank update; Close creates nothing and returns to the message", async ({ page }) => {
  const [message] = await messagesOf(fixture.director, fixture.project.roomId);
  const updates = () =>
    withApi(fixture.director, async (api) => {
      const counts = [];
      for (const status of ["draft", "posted"]) {
        const response = await api.get(`/api/v1/projects/${fixture.project.id}/updates?status=${status}`);
        counts.push(((await response.json()) as { items: unknown[] }).items.length);
      }
      return counts;
    });
  await openAs(page, fixture.director, roomPath(fixture.project.roomId, "?from=project-overview"));
  const source = messageIn(roomPane(page), message!.id);
  const composer = page.locator("[data-slot=update-composer]");
  await chooseAction(page, source, "Record decision");
  await expect(composer).toHaveAttribute("data-composer-mode", "new");
  await expect(composer.getByRole("heading", { name: "New update" })).toBeFocused();
  for (const name of ["Summary", "Active work", "Next steps"]) {
    await expect(composer.getByRole("textbox", { name: new RegExp(`^${name}`) })).toHaveValue("");
  }
  await expect(page.locator("main")).not.toContainText(message!.text);
  expect(decodeURIComponent(page.url())).not.toContain("first draft");
  await composer.getByRole("textbox", { name: /^Summary/ }).fill("Not to be kept");
  await composer.getByRole("button", { name: "Close" }).click();
  await expect(source).toBeFocused();
  expect(search(page)).toEqual({ at: message!.id, from: "project-overview" });
  expect(await updates()).toEqual([0, 0]);

  await chooseAction(page, source, "Record decision");
  await composer.getByRole("textbox", { name: /^Summary/ }).fill("We keep the first draft of the home page.");
  await composer.getByRole("button", { name: "Post update" }).click();
  await expect(page.getByText("Update posted.")).toBeVisible();
  await expect(source).toBeFocused();
  expect(await updates()).toEqual([0, 1]);
  // A team channel has no project to record a decision in.
  await page.goto(roomPath(fixture.handoff.id));
  const plain = roomPane(page).getByRole("article").first();
  await plain.hover();
  await plain.getByRole("button", { name: /^Actions/ }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Reply in thread", "Save", "Create task", "Copy link"]);
});

test("Record decision returns to its message, and Discussion stays, when the features could not be asked again", async ({ page }) => {
  test.setTimeout(60_000);
  const [message] = await messagesOf(fixture.director, fixture.project.roomId);
  await page.clock.install();
  await openAs(page, fixture.director, roomPath(fixture.project.roomId, "?from=project-overview"));
  const source = messageIn(roomPane(page), message!.id);
  const composer = page.locator("[data-slot=update-composer]");
  await chooseAction(page, source, "Record decision");
  await composer.getByRole("textbox", { name: /^Summary/ }).fill("We keep the second draft as well.");
  await failFeatures(page);
  await expect(page.getByRole("navigation", { name: "Project", exact: true }).getByRole("link", { name: "Discussion" })).toBeVisible();
  await composer.getByRole("button", { name: "Post update" }).click();
  await expect(page.getByText("Update posted.")).toBeVisible();
  await expect(source).toBeFocused();
  expect(search(page)).toEqual({ at: message!.id, from: "project-overview" });
});

for (const rooms of [false, true]) test(`a refused question for the discussion of a project asks once which features are on${rooms ? ", also when rooms are said to be on" : ", and is not repeated"}`, async ({ page }) => {
  await page.clock.install();
  await openAs(page, fixture.staff, `/app/projects/${fixture.project.id}`);
  const tab = page.getByRole("navigation", { name: "Project", exact: true }).getByRole("link", { name: "Discussion" });
  await expect(tab).toBeVisible();
  const asked: string[] = [];
  await page.route((url) => url.pathname === ROOMS_API, (route) => {
    asked.push(route.request().url());
    return route.fulfill(errorEnvelope(404, "NOT_FOUND"));
  });
  let featuresAsked = 0;
  await page.route(`**${ROOMS_API}/capabilities`, (route) => {
    featuresAsked += 1;
    return route.fulfill({ json: { ok: true, rooms, dms: false, saves: false, taskLinking: false, messageSearch: false } });
  });
  const features = capabilitiesAnswer(page);
  await comeBack(page);
  await shown(page, features);
  await expect(tab).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" })).toHaveCount(rooms ? 1 : 0);
  // Neither question leads to the other one again.
  await page.clock.runFor(60_000);
  expect(asked).toHaveLength(1);
  expect(featuresAsked).toBe(1);
  // While rooms are said to be on, coming back asks again, as for any question that failed.
  if (rooms) return;
  const project = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/projects/${fixture.project.id}`);
  await comeBack(page);
  await shown(page, project);
  expect(asked).toHaveLength(1);
});

test("under oversight a thread has no composer and no Follow, and nothing reads it by itself", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-access", "oversight");
  await repliesLink(page, rootId).click();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(threadPane(page).locator("[data-slot=no-post]")).toContainText("Your reading of this channel is recorded.");
  await expect(threadPane(page).getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Follow|Mute)/ })).toHaveCount(0);
  await messageIn(threadPane(page), rootId).getByRole("button", { name: /^Actions/ }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy link"]);
  await page.keyboard.press("Escape");
  // The Worker records many reads of one person as one event, so the requests are counted too.
  expect(await oversightReads([roomId])).toBeGreaterThan(0);
  const reads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith(`${ROOMS_API}/${roomId}`)) reads.push(request.url());
  });
  await withApi(fixture.colleague, (api) => post(api, roomId, "Written later.", rootId));
  await untilListRead(page, () => comeBack(page));
  await untilListRead(page, () => comeBack(page));
  expect(reads).toEqual([]);
  await expect(threadPane(page)).not.toContainText("Written later.");
  // Closing and opening it again is the person's own read.
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(threadPane(page)).toHaveCount(0);
  expect(reads).toEqual([]);
  await repliesLink(page, rootId).click();
  await expect(threadPane(page)).toContainText("Written later.");
  expect(reads).toHaveLength(1);
});

test("under oversight a click on the room in the list reads it anew, and Back opens its thread again", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  await openAs(page, OWNER_PERSONA, roomPath(roomId, `?thread=${rootId}`), WIDE);
  await expect(threadPane(page)).toContainText("Reply 1 about the paper.");
  await listRow(page, roomId).getByRole("link").click();
  await expect(threadPane(page)).toHaveCount(0);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await page.goBack();
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(threadPane(page)).toContainText("Reply 1 about the paper.");
});

test("an owner who left the team: Show earlier messages asks for the access first and starts no recorded read", async ({ page }) => {
  const { roomId, ids, leave } = await ownerChannel(35);
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(messageIn(roomPane(page), ids.at(-1)!)).toBeVisible();
  // The list and the room's own refresh cannot tell first: only the click asks.
  await page.route((url) => url.pathname === ROOMS_API, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await leave();
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("main")).not.toContainText("Notes of meeting");
  expect(await oversightReads([roomId])).toBe(0);
});

test("a linked message that is far back is shown and focused once the person has loaded it", async ({ page }) => {
  const [oldest] = await messagesOf(fixture.staff, fixture.review.id);
  // Under oversight nothing loads by itself.
  await openAs(page, OWNER_PERSONA, roomPath(fixture.review.id, `?at=${oldest!.id}`));
  await expect(page.locator("[data-slot=linked-message]")).toHaveAttribute("data-state", "far");
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  await expect(messageIn(roomPane(page), oldest!.id)).toBeFocused();
  await expect(messageIn(roomPane(page), oldest!.id)).toBeInViewport({ ratio: 1 });
  await expect(page.locator("[data-slot=linked-message]")).toHaveCount(0);
});

test("a linked message whose earlier page fails can be tried again, and does not hold back the next link", async ({ page }) => {
  const history = await messagesOf(fixture.staff, fixture.review.id);
  let failing = true;
  await page.route((url) => url.pathname === `${ROOMS_API}/${fixture.review.id}/messages` && url.searchParams.has("before"), (route) =>
    failing ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.fallback(),
  );
  const notice = page.locator("[data-slot=linked-message]");
  await openAs(page, fixture.staff, roomPath(fixture.review.id, `?at=${history[3]!.id}`));
  await expect(notice).toHaveAttribute("data-state", "failed");
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  // The next link starts by itself and fails for itself; then the retry brings it.
  const asked = page.waitForRequest((request) => request.url().includes("before="));
  await goInApp(page, roomPath(fixture.review.id, `?at=${history[1]!.id}`));
  await asked;
  await expect(notice).toHaveAttribute("data-state", "failed");
  failing = false;
  await notice.getByRole("button", { name: "Try again" }).click();
  await expect(messageIn(roomPane(page), history[1]!.id)).toBeFocused();
  await expect(notice).toHaveCount(0);
});

test("an owner who leaves the team while a thread is open: no recorded read starts by itself", async ({ page }) => {
  const { roomId, rootId, leave } = await withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const team = await addTeamMember(owner, await createTeam(owner, `Board ${shortId()}`), ownerId);
    const room = await openRoom(owner, { kind: "team", teamId: team.id, name: `Board notes ${shortId()}` });
    const root = await post(owner, room.id, "Notes of the first meeting.");
    await post(owner, room.id, "Notes of the second meeting.", root);
    return { roomId: room.id, rootId: root, leave: () => removeFromTeam(team, ownerId) };
  });
  await openAs(page, OWNER_PERSONA, roomPath(roomId, `?thread=${rootId}`));
  await expect(threadPane(page)).toContainText("Notes of the second meeting.");
  // The room itself cannot tell, so only the thread's own question can.
  await page.route((url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && !url.searchParams.has("rootId"), (route) =>
    route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")),
  );
  await page.route((url) => url.pathname === ROOMS_API, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await leave();
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(threadPane(page)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("meeting");
  expect(await oversightReads([roomId])).toBe(0);
});

test("a thread with more unread replies than were loaded is read only after the earlier ones were shown", async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, rootId } = await channelWithThread(0);
  await withApi(fixture.staff, (api) => post(api, roomId, "I follow this.", rootId));
  for (const persona of [fixture.director, fixture.colleague]) {
    await withApi(persona, async (api) => {
      for (let index = 1; index <= 27; index += 1) await post(api, roomId, `Sample ${index}.`, rootId);
    });
  }
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`));
  await expect(threadStream(page).getByRole("article")).toHaveCount(31);
  const badge = unreadBadge(page, roomId);
  await scrollTo(threadStream(page), "end");
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toHaveText("54 new replies");
  await threadPane(page).getByRole("button", { name: "Show earlier replies" }).click();
  await expect(threadStream(page).getByRole("article")).toHaveCount(56);
  await scrollTo(threadStream(page), "start");
  await expect(threadStream(page)).toHaveAttribute("data-at-end", "false");
  await scrollTo(threadStream(page), "end");
  await expect(badge).toHaveCount(0);
});

test("a thread in an archived channel or a closed project has no reply composer", async ({ page }) => {
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  for (const [room, reason] of [
    [fixture.archived.id, "This channel is archived."],
    [fixture.closedProject.roomId, "This project is closed."],
  ] as const) {
    const [root] = await messagesOf(fixture.staff, room);
    await page.goto(roomPath(room, `?thread=${root!.id}`));
    await expect(threadPane(page).locator("[data-slot=no-post]")).toContainText(reason);
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await messageIn(threadPane(page), root!.id).getByRole("button", { name: /^Actions/ }).click();
    await expect(page.getByRole("menuitem")).toHaveText(["Save", "Create task", "Copy link"]);
    await page.keyboard.press("Escape");
  }
});

test("Follow and Mute: the choice is stored, also over a change from another window and a lost answer", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  const subscription = `/api/v1/messages/${rootId}/subscription`;
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`));
  await page.getByRole("button", { name: "Follow this thread" }).click();
  await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
  await expect(alerts(page)).toContainText("You get an Inbox alert for each reply.");
  // Another window muted it and followed it again: this one still sends the old version.
  await withApi(fixture.staff, async (api) => {
    for (const [choice, expectedVersion] of [["mute", 1], ["follow", 2]] as const) {
      const response = await api.post(subscription, { headers: commandHeaders(), data: { choice, expectedVersion } });
      expect(response.status(), await response.text()).toBe(200);
    }
  });
  await page.getByRole("button", { name: "Mute this thread" }).click();
  await expect(alerts(page).getByRole("alert")).toHaveText("Your choice was not saved. Try again.");
  await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
  // Stored, but the answer is lost: the screen shows what is stored and no error.
  await page.route((url) => url.pathname === subscription, async (route) => {
    await route.fetch();
    return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  }, { times: 1 });
  await page.getByRole("button", { name: "Mute this thread" }).click();
  await expect(alerts(page)).toHaveAttribute("data-choice", "mute");
  await expect(alerts(page).getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Follow this thread" })).toBeFocused();
});

test("an answer from before a new choice does not bring the old choice back", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  await withApi(fixture.staff, (api) => post(api, roomId, "I follow this.", rootId));
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${rootId}`));
  await expect(alerts(page)).toHaveAttribute("data-choice", "follow");
  const choice = await holdNextRequest(page, `/api/v1/messages/${rootId}/subscription`);
  await page.getByRole("button", { name: "Mute this thread" }).click();
  await choice.arrived;
  // The refresh reads before the choice is stored and answers after it.
  let markRead = () => {};
  let release = () => {};
  const read = new Promise<void>((resolve) => (markRead = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const ofThread = (url: URL) => url.pathname === `${ROOMS_API}/${roomId}/messages` && url.searchParams.has("rootId");
  // Without `times`: Playwright lets a held request go on when its last route ends.
  let held = false;
  await page.route(ofThread, async (route) => {
    if (held) return route.fallback();
    held = true;
    const response = await route.fetch();
    markRead();
    await released;
    return route.fulfill({ response });
  });
  await comeBack(page);
  await read;
  await choice.release();
  await expect(alerts(page)).toHaveAttribute("data-choice", "mute");
  const late = page.waitForResponse((response) => ofThread(new URL(response.url())));
  release();
  await shown(page, late);
  await expect(alerts(page)).toHaveAttribute("data-choice", "mute");
});

test("Unread leaves rooms with something new, stays while rooms are opened, and can be cleared when nothing matches", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(0);
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(listRow(page, roomId)).toBeVisible();
  const filter = page.getByRole("navigation", { name: "Conversations" }).getByRole("button", { name: "Unread", exact: true });
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  const listed = page.locator("[data-slot=room-row]");
  await expect(listed.filter({ hasNot: page.locator("[data-slot=room-unread]") })).toHaveCount(0);
  // The open room stays in the list after it was read.
  await listRow(page, roomId).getByRole("link").click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  expect(search(page)).toEqual({ unread: "true" });
  await expect(listRow(page, roomId).locator("[data-slot=room-unread]")).toHaveCount(0);
  await expect(listRow(page, roomId)).toBeVisible();

  // Beside an open room and thread the filter changes the list and nothing else.
  await page.setViewportSize(WIDE);
  await page.goto(roomPath(roomId, `?thread=${rootId}&from=inbox`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  for (const pressed of ["true", "false"]) {
    await filter.click();
    await expect(filter).toHaveAttribute("aria-pressed", pressed);
    await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
    expect(new URL(page.url()).pathname).toBe(roomPath(roomId));
    expect(search(page)).toEqual({ thread: rootId, from: "inbox", ...(pressed === "true" && { unread: "true" }) });
  }

  // Everything read.
  await withApi(fixture.staff, async (api) => {
    const read = async (target: string, newest: Message | undefined) => {
      if (newest === undefined) return;
      const response = await api.post(`${target}/read`, { headers: { Origin: E2E_ORIGIN }, data: { messageId: newest.id } });
      expect(response.status(), await response.text()).toBe(200);
    };
    const { items } = (await (await api.get(`${ROOMS_API}?limit=100`)).json()) as { items: { id: string }[] };
    for (const { id } of items) {
      const messages = await messagesOf(fixture.staff, id);
      await read(`${ROOMS_API}/${id}`, messages.at(-1));
      for (const root of messages.filter(({ replyCount }) => replyCount)) {
        await read(`/api/v1/messages/${root.id}`, (await messagesOf(fixture.staff, id, root.id)).at(-1));
      }
    }
  });
  await page.goto(`${MESSAGES_PAGE}?unread=true`);
  await expect(page.getByText("No unread conversations.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(filter).toBeFocused();
  await expect(listRow(page, roomId)).toBeVisible();
  expect(search(page)).toEqual({});
});

test("Inbox: the Messages filter pages, a message opens at its place, and the way back finds tab, filter and row", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectUnexpectedPageErrors(page);
  const { roomId, rootId } = await channelWithThread(0);
  const sent: string[] = [];
  const taskId = await withApi(OWNER_PERSONA, (owner) => assignTask(owner, fixture.project.id, "Check the sheets", fixture.staffId));
  // More than one page of 25, by two people because of the send limit. Other updates come before, between and after them.
  for (const persona of [fixture.director, fixture.colleague]) {
    await withApi(persona, async (api) => {
      await mentionOnTask(api, taskId, fixture.staffId);
      for (let index = 1; index <= 15; index += 1) {
        sent.push(await mention(api, roomId, `Please look at sheet ${index}.`, fixture.staffId));
      }
    });
  }
  await withApi(fixture.staff, (api) => post(api, roomId, "The matte one.", rootId));
  const reply = await withApi(fixture.colleague, (api) => post(api, roomId, "Ordered.", rootId));
  await withApi(fixture.colleague, (api) => mentionOnTask(api, taskId, fixture.staffId));
  const unreadItems = (tab: string) =>
    withApi(fixture.staff, async (api) => {
      let count = 0;
      let after = "";
      do {
        const response = await api.get(`/api/v1/inbox?tab=${tab}&limit=100${after}`);
        const { items, nextCursor } = (await response.json()) as { items: { readAt: string | null }[]; nextCursor: string | null };
        count += items.filter(({ readAt }) => readAt === null).length;
        after = nextCursor === null ? "" : `&cursor=${encodeURIComponent(nextCursor)}`;
      } while (after !== "");
      return count;
    });
  const unread = { action: await unreadItems("action"), updates: await unreadItems("updates") };
  expect(unread.action).toBeGreaterThan(0);
  expect(unread.updates).toBeGreaterThan(unread.action);
  await openAs(page, fixture.staff, "/app/inbox");
  const updatesTab = page.getByRole("tab", { name: /^Updates/ });
  await expect(updatesTab).toHaveAccessibleName(`Updates ${unread.updates} unread`);
  await expect(page.getByRole("tab", { name: /^Action needed/ })).toHaveAccessibleName(`Action needed ${unread.action} unread`);
  const filter = page.getByRole("button", { name: "Messages", exact: true });
  await expect(filter).toHaveCount(0);
  await updatesTab.click();
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  expect(search(page)).toEqual({ tab: "updates", filter: "messages" });
  const rows = page.locator("[data-slot=inbox-item]");
  await expect(rows).toHaveCount(25);
  // Many were sent within one second, so look which ones the first page leaves out.
  const firstPage = await rows.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
  const later = sent.find((id) => !firstPage.some((href) => href.includes(id)))!;
  const oldest = inboxRow(page, later, roomId);
  await expect(oldest).toHaveCount(0);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(oldest).toHaveCount(1);
  const others = page.locator("[data-slot=inbox-item]:not([data-kind^=message_])");
  await expect(others).toHaveCount(0);
  await expect(oldest.locator("[data-slot=inbox-unread]")).toHaveCount(1);

  // From the second page into the room, a reply there, and back with the link.
  await oldest.click();
  await expect(messageIn(roomPane(page), later)).toBeFocused();
  await expect(returnLink(page)).toHaveText("Back to Inbox");
  await chooseAction(page, messageIn(roomPane(page), later), "Reply in thread");
  await replyField(page).fill("I looked at it.");
  await page.keyboard.press("Enter");
  await expect(threadStream(page).getByText("I looked at it.")).toHaveCount(1);
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(threadPane(page)).toHaveCount(0);
  await returnLink(page).click();
  expect(search(page)).toEqual({ tab: "updates", filter: "messages" });
  await expect(oldest).toBeFocused();
  await expect(oldest.locator("[data-slot=inbox-unread]")).toHaveCount(0);

  // A reply opens in its thread; the browser's own Back returns as well, after a reload too.
  const replyRow = inboxRow(page, reply, roomId);
  await replyRow.click();
  await expect(messageIn(threadPane(page), reply)).toBeFocused();
  await replyField(page).fill("Thank you.");
  await page.keyboard.press("Enter");
  await expect(threadStream(page).getByText("Thank you.")).toHaveCount(1);
  expect(search(page)).toEqual({ thread: rootId, at: reply, from: "inbox-messages" });
  await page.reload();
  await expect(messageIn(threadPane(page), reply)).toBeFocused();
  await page.goBack();
  await expect(replyRow).toBeFocused();
  expect(search(page)).toEqual({ tab: "updates", filter: "messages" });

  // Without the filter the way back has none.
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(others.first()).toBeVisible();
  // Rows that other tests left for this person may stand before it.
  await expect(async () => {
    if ((await replyRow.count()) === 0) await page.getByRole("button", { name: "Load more" }).click({ timeout: 1000 });
    await expect(replyRow).toBeVisible({ timeout: 1000 });
  }).toPass();
  await replyRow.click();
  await expect(messageIn(threadPane(page), reply)).toBeFocused();
  await returnLink(page).click();
  await expect(replyRow).toBeFocused();
  expect(search(page)).toEqual({ tab: "updates" });
  expect(errors).toEqual([]);
});

test("Inbox: rows of teams the person left answer Mark read with 404 and hand the focus to the next one, the last one to the list", async ({ page }) => {
  const { lead } = fixture.news;
  const leadId = await withApi(lead, userIdOf);
  await forgetChannelLimit(fixture.directorId);
  /** A channel of its own team with one mention of the lead, who then can leave that team alone. */
  async function mentionInOwnTeam(text: string) {
    const team = await withApi(OWNER_PERSONA, async (owner) =>
      addTeamMember(owner, await addTeamMember(owner, await createTeam(owner, `Print ${shortId()}`), fixture.directorId), leadId),
    );
    const room = await withApi(fixture.director, (api) => openRoom(api, { kind: "team", teamId: team.id, name: `Print ${shortId()}` }));
    const messageId = await withApi(fixture.director, (api) => mention(api, room.id, text, leadId));
    return { link: inboxRow(page, messageId, room.id), leave: () => removeFromTeam(team, leadId) };
  }
  const first = await mentionInOwnTeam("Look here.");
  const second = await mentionInOwnTeam("And here.");
  await openAs(page, lead, "/app/inbox?tab=updates&filter=messages");
  const rows = page.locator("[data-slot=inbox-item]");
  await expect(rows).toHaveCount(2);
  // Both may have been sent in one second, so the order is looked up.
  const [upper, lower] = (await rows.first().locator("a").getAttribute("href")) === (await first.link.getAttribute("href")) ? [first, second] : [second, first];
  const markRead = async (row: Locator) => {
    const answer = page.waitForResponse((response) => /^\/api\/v1\/inbox\/[^/]+\/read$/.test(new URL(response.url()).pathname));
    await row.getByRole("button").click();
    expect((await answer).status()).toBe(404);
  };
  await upper.leave();
  await markRead(rows.first());
  await expect(rows).toHaveCount(1);
  await expect(lower.link).toBeFocused();
  await lower.leave();
  await markRead(rows.first());
  await expect(rows).toHaveCount(0);
  await expect(page.locator("[data-inbox-list-state=empty]")).toBeFocused();
});

test("Inbox: a link with the filter asks for the list once, after it is known that rooms are on", async ({ page }) => {
  const lists: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/inbox") lists.push(url.search);
  });
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), fixture.staff);
  const held = await holdNextRequest(page, `${ROOMS_API}/capabilities`);
  const known = capabilitiesAnswer(page);
  await page.goto("/app/inbox?tab=updates&filter=messages");
  await held.arrived;
  await expect(page.locator("[data-inbox-list-state=loading]")).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(lists).toEqual([]);
  await held.release();
  await shown(page, known);
  await expect(page.locator("[data-inbox-list-state=ready], [data-inbox-list-state=empty]")).toBeVisible();
  await expect(page.getByRole("button", { name: "Messages", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(lists).toEqual(["?tab=updates&filter=messages"]);
});

test("the open room, its thread and a linked message are marked where the person looks for them", async ({ page }) => {
  // The review room has old messages only, so its row stands below the newer channels.
  await withApi(fixture.director, async (api) => {
    for (let index = 0; index < 9; index += 1) {
      if (index % 5 === 0) await forgetChannelLimit(fixture.directorId);
      const room = await openRoom(api, { kind: "team", teamId: fixture.team.id, name: `Archive ${index} ${shortId()}` });
      await post(api, room.id, "A first line.");
    }
  });
  const root = (await messagesOf(fixture.staff, fixture.review.id)).at(-1)!;
  await openAs(page, fixture.staff, roomPath(fixture.review.id, `?thread=${root.id}`), WIDE);
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  const row = listRow(page, fixture.review.id);
  await expect(row.locator("a[aria-current=page]")).toBeInViewport({ ratio: 1 });
  expect(await row.evaluate((element) => {
    let region = element.parentElement!;
    while (region.scrollTop === 0 && region.parentElement) region = region.parentElement;
    return region.scrollTop;
  })).toBeGreaterThan(0);
  // Beside its thread the root is marked in the room, and the mark goes with the thread.
  await expect(roomPane(page).locator("[aria-current=true]")).toHaveAttribute("data-message-id", root.id);
  // The glyph of the close button ends where Mute, Follow and Send end.
  const right = async (locator: Locator) => (await locator.boundingBox())!.x + (await locator.boundingBox())!.width;
  for (const viewport of [WIDE, TABS]) {
    await page.setViewportSize(viewport);
    const edge = await right(alerts(page).getByRole("button"));
    const glyph = await right(page.getByRole("button", { name: "Close thread" }).locator("svg path").first());
    expect(Math.abs(edge - glyph), `${viewport.width}`).toBeLessThanOrEqual(3);
  }
  await page.setViewportSize(WIDE);
  await page.getByRole("button", { name: "Close thread" }).click();
  await expect(roomPane(page).locator("[aria-current=true]")).toHaveCount(0);

  const anchor = (await messagesOf(fixture.staff, fixture.review.id))[20]!;
  await page.setViewportSize(TABS);
  await page.goto(roomPath(fixture.review.id, `?at=${anchor.id}`));
  const box = (await messageIn(roomPane(page), anchor.id).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(TABS.width - 8);
});

test("UI gate and evidence at 390, 1366 and 1536 px", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  async function snapshot(name: string, evidence: readonly number[] = []): Promise<void> {
    for (const viewport of GATE_VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      });
      expect(await pageOverflow(page), `${name} ${viewport.width}`).toBe(0);
      await saveUiGateSnapshot(page, GATE_GROUP, name);
      if (EVIDENCE_DIR && evidence.includes(viewport.width)) {
        await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: false });
      }
    }
    await page.setViewportSize(DESKTOP);
  }
  await readUntil(fixture.staff, fixture.staffId, fixture.review.id, 0);
  const root = (await messagesOf(fixture.staff, fixture.review.id)).at(-1)!;
  const [reply] = await messagesOf(fixture.staff, fixture.review.id, root.id);
  await openAs(page, fixture.staff, roomPath(fixture.review.id, `?thread=${root.id}&at=${reply!.id}&from=inbox-messages`));
  await expect(messageIn(threadPane(page), reply!.id)).toBeFocused();
  // What the spec reserves: 440 px for the stream and 320 px for the thread.
  for (const viewport of [DESKTOP, WIDE]) {
    await page.setViewportSize(viewport);
    expect((await roomStream(page).boundingBox())!.width, `${viewport.width}`).toBeGreaterThanOrEqual(440);
    expect((await threadPane(page).boundingBox())!.width, `${viewport.width}`).toBeGreaterThanOrEqual(320);
  }
  await snapshot("thread", [TABS.width, DESKTOP.width, WIDE.width]);

  const anchor = (await messagesOf(fixture.staff, fixture.review.id))[20]!;
  await page.goto(roomPath(fixture.review.id, `?at=${anchor.id}`));
  await expect(messageIn(roomPane(page), anchor.id)).toBeFocused();
  await snapshot("anchor", [TABS.width]);
  await page.goto(roomPath(fixture.review.id, "?at=no-such-message"));
  await expect(page.locator("[data-slot=linked-message]")).toBeVisible();
  await snapshot("anchor-not-available");
  await page.goto(roomPath(fixture.review.id, "?thread=no-such-message"));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "denied");
  await snapshot("thread-not-available");

  await page.goto(`/app/inbox?tab=updates&filter=messages`);
  await expect(page.locator("[data-slot=inbox-item]").first()).toBeVisible();
  await snapshot("inbox-filter", [TABS.width, DESKTOP.width]);

  await page.goto(`/app/projects/${fixture.project.id}`);
  await expect(page.getByRole("link", { name: "Discussion" })).toBeVisible();
  await snapshot("project-tab", [TABS.width]);

  await signIn(page.context(), fixture.director);
  const fresh = await withApi(OWNER_PERSONA, (owner) =>
    createProject(owner, { name: `Shop signs ${shortId()}`, teamIds: [fixture.team.id], ownerUserId: fixture.directorId }),
  );
  await page.goto(`/app/projects/${fresh.id}`);
  await page.getByRole("button", { name: "Start discussion" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await snapshot("start-discussion", [TABS.width]);

  const [message] = await messagesOf(fixture.director, fixture.project.roomId);
  await page.goto(`/app/projects/${fixture.project.id}/updates?discussion=${fixture.project.roomId}&message=${message!.id}`);
  await expect(page.locator("[data-slot=decision-source]")).toBeVisible();
  await expect(page.locator("[data-slot=update-no-suggestions]")).toBeVisible();
  await snapshot("record-decision");

  await signIn(page.context(), OWNER_PERSONA);
  await page.goto(roomPath(fixture.review.id, `?thread=${root.id}`));
  await expect(threadPane(page).locator("[data-slot=no-post]")).toBeVisible();
  await snapshot("oversight-thread");
  expect(errors).toEqual([]);
});

// Last: it takes the access of the colleague away.
test("a lost access clears the room and its thread, and keeps nothing of them", async ({ page }) => {
  const { roomId, rootId } = await channelWithThread(1);
  const colleagueId = await withApi(fixture.colleague, userIdOf);
  await openAs(page, fixture.colleague, roomPath(roomId, `?thread=${rootId}`));
  await expect(threadPane(page)).toContainText("Reply 1 about the paper.");
  await replyField(page).focus();
  await removeFromTeam(fixture.team, colleagueId);
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(threadPane(page)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("about the paper");
  await expect(page.locator("main")).not.toContainText("Which paper");
  await expect(page.locator(":focus")).toHaveCount(1);
  // Nothing of it is asked for again.
  const reads = readsOf(page, roomId);
  await untilListRead(page, () => comeBack(page));
  await untilListRead(page, () => comeBack(page));
  expect(reads).toEqual([]);
  // Back to where it was open, by the browser.
  await goInApp(page, MESSAGES_PAGE);
  await expect(page.getByRole("heading", { level: 1, name: "Messages" })).toBeVisible();
  await page.goBack();
  expect(search(page)).toEqual({ thread: rootId });
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("main")).not.toContainText("about the paper");
});
