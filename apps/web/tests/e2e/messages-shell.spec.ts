import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { RETAINED_HISTORY_DISCLOSURE } from "@dotteam/shared/contracts/conversations";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createTeam, shortId } from "./member-admin-fixture";
import {
  capabilitiesAnswer,
  comeBack,
  createMessagesFixture,
  DESKTOP,
  errorEnvelope,
  forgetChannelLimit,
  GATE_VIEWPORTS,
  HISTORY_LENGTH,
  MESSAGES_PAGE,
  openRoom,
  oversightReads,
  post,
  readUntil,
  reconnect,
  recordApi,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  storedTexts,
  untilListRead,
  TABS,
  WIDE,
  withApi,
  type MessagesFixture,
} from "./messages-fixture";

// TASK-114 (UI-11, `HM-R5`): the Messages screen against the real Worker. A
// mocked answer stands only for what this Worker cannot be made to say on
// demand: a lost answer, a full rate window, a failed read, a refusal between
// two of its answers. `gate:messages-shell` gates the snapshots.

const GATE_GROUP = "messages-shell";
/** With `MESSAGES_SHELL_EVIDENCE_DIR` set (e.g. `docs/evidence/task-114`), the PNGs are written there. */
const EVIDENCE_DIR = process.env.MESSAGES_SHELL_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;

let fixture: MessagesFixture;

// In order in one worker; a failed test does not hold back the others.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  fixture = await createMessagesFixture();
});

const roomPath = (id: string) => `${MESSAGES_PAGE}/${id}`;
const messagesApi = (id: string) => `${ROOMS_API}/${id}/messages`;
const row = (page: Page, id: string): Locator => page.locator(`[data-room-id="${id}"]`);
const rowLink = (page: Page, id: string): Locator => row(page, id).getByRole("link");
const roomPane = (page: Page): Locator => page.locator("section[data-room-state]");
const stream = (page: Page): Locator => page.locator("[data-slot=message-stream]");
const field = (page: Page): Locator => page.getByRole("textbox", { name: /^Message / });
const sendButton = (page: Page): Locator => page.getByRole("button", { name: "Send", exact: true });
const outbox = (page: Page): Locator => page.locator("[data-slot=outbox-entry]");
const notice = (page: Page): Locator => page.locator("[data-slot=composer-notice]");
const heading = (page: Page, name: string): Locator => page.getByRole("heading", { level: 1, name });

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.locator("main[data-messages-state=ready]")).toBeVisible();
}

/** Holds the next send to a room; once released it fails without an answer about the message. */
async function holdFailingSend(page: Page, roomId: string) {
  let markArrived = () => {};
  let release = () => {};
  const arrived = new Promise<void>((resolve) => (markArrived = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === messagesApi(roomId),
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      markArrived();
      await released;
      return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
    },
  );
  return { arrived, release };
}

/** Holds every read that `matches` names until `release`. */
async function holdReads(page: Page, matches: (url: URL) => boolean) {
  let markArrived = () => {};
  let release = () => {};
  const arrived = new Promise<void>((resolve) => (markArrived = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(matches, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    markArrived();
    await released;
    // A read that was canceled meanwhile has nobody to answer.
    return route.continue().catch(() => undefined);
  });
  return { arrived, release };
}

const toInbox = async (page: Page) => {
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
};

/** Archives a channel from another place. */
async function archive({ id, version }: { id: string; version: number }): Promise<void> {
  await withApi(fixture.director, async (api) => {
    const response = await api.post(`${ROOMS_API}/${id}/archive`, { headers: commandHeaders(), data: { expectedVersion: version } });
    expect(response.status(), await response.text()).toBe(200);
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

/** How often the page asked for the room list, and which features are on. */
const listAndFeatures = (calls: readonly string[]) =>
  [ROOMS_API, `${ROOMS_API}/capabilities`].map((path) => calls.filter((call) => call === `GET ${path}`).length);

async function expectRoomOpen(page: Page): Promise<void> {
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
}

const distanceToEnd = (page: Page) =>
  stream(page).evaluate((element) => Math.round(element.scrollHeight - element.scrollTop - element.clientHeight));

/** The disclosure is on the screen as a whole, not cut off by its header. */
async function expectWholeDisclosure(page: Page): Promise<void> {
  const disclosure = roomPane(page).locator("[data-slot=retained-history]");
  await expect(disclosure).toHaveText(RETAINED_HISTORY_DISCLOSURE);
  await expect(disclosure).toBeInViewport({ ratio: 1 });
  const hidden = await disclosure.evaluate((element) => {
    const text = element.getBoundingClientRect();
    const header = element.closest("[data-slot=room-header]")!.getBoundingClientRect();
    return Math.max(element.scrollHeight - element.clientHeight, text.bottom - header.bottom, header.top - text.top);
  });
  expect(hidden).toBeLessThanOrEqual(0);
}

const pageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("keyboard at 1366 px: open a room from the list, send once, and return to its row", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // No room opens by itself.
  await expect(page.getByText("Choose a conversation to read it here.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Team channels" })).toBeVisible();
  await rowLink(page, fixture.handoff.id).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${roomPath(fixture.handoff.id)}$`));
  await expectRoomOpen(page);
  await expect(heading(page, "Handoff")).toBeVisible();
  await expect(page.getByRole("heading", { level: 3, name: "Team channels" })).toBeVisible();
  await expect(rowLink(page, fixture.handoff.id)).toHaveAttribute("aria-current", "page");

  const sends: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === messagesApi(fixture.handoff.id)) {
      sends.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await field(page).focus();
  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  expect(await field(page).inputValue()).toBe("First line\nsecond line");
  // Enter twice in a row sends once.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();
  await expect(stream(page).getByRole("article").last()).toContainText("second line");
  await expect(outbox(page)).toHaveCount(0);
  await expect(stream(page).getByText("second line")).toHaveCount(1);
  expect(sends).toHaveLength(1);
  expect((await storedTexts(fixture.handoff.id)).filter((text) => text === "First line\nsecond line")).toHaveLength(1);
  await expect(row(page, fixture.handoff.id).locator("[data-slot=room-preview]")).toContainText("First line second line");

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${MESSAGES_PAGE}$`));
  await expect(rowLink(page, fixture.handoff.id)).toBeFocused();
  expect(errors).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: TABS });

  test("390 px: More leads to the list, a room has its own Back, Return adds a line and Send sends", async ({ page }) => {
    await signIn(page.context(), fixture.staff);
    await page.goto("/app/more");
    await page.getByRole("navigation", { name: "More destinations" }).getByRole("link", { name: "Messages" }).tap();
    await expect(page).toHaveURL(new RegExp(`${MESSAGES_PAGE}$`));
    const tabBar = page.getByRole("navigation", { name: "Primary" });
    await expect(tabBar.getByRole("link")).toHaveText(["Home", "Work", "Projects", "Inbox", "More"]);
    await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
    await expect(heading(page, "Messages")).toBeVisible();

    await rowLink(page, fixture.project.roomId).tap();
    await expectRoomOpen(page);
    await expect(heading(page, fixture.project.name)).toBeFocused();
    await expect(heading(page, "Messages")).toBeHidden();
    await expect(tabBar.getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
    // A project discussion has no team history to disclose.
    await expect(page.locator("[data-slot=retained-history]")).toHaveCount(0);

    await field(page).tap();
    await page.keyboard.type("From the phone");
    await page.keyboard.press("Enter");
    await page.keyboard.type("on two lines");
    await expect(field(page)).toHaveValue("From the phone\non two lines");
    expect(await storedTexts(fixture.project.roomId)).toHaveLength(1);
    for (const control of [sendButton(page), field(page), page.getByRole("link", { name: "Back to all conversations" }), page.getByRole("button", { name: /people$/ })]) {
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
      expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    }
    // The composer sits above the tab bar.
    const send = (await sendButton(page).boundingBox())!;
    expect(send.y + send.height).toBeLessThanOrEqual((await tabBar.boundingBox())!.y);
    await sendButton(page).tap();
    await expect(stream(page).getByRole("article").last()).toContainText("on two lines");
    await expect(outbox(page)).toHaveCount(0);

    await page.getByRole("link", { name: "Back to all conversations" }).tap();
    await expect(rowLink(page, fixture.project.roomId)).toBeFocused();
    expect(await pageOverflow(page)).toBe(0);
  });
});

test("two rooms keep two drafts, also over a visit to another page", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.review.id));
  await field(page).fill("Draft for the review");
  await rowLink(page, fixture.handoff.id).click();
  await expect(heading(page, "Handoff")).toBeVisible();
  await expect(field(page)).toHaveValue("");
  await field(page).fill("Draft for the handoff");
  await rowLink(page, fixture.review.id).click();
  await expect(heading(page, "Design review")).toBeVisible();
  await expect(field(page)).toHaveValue("Draft for the review");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  await rowLink(page, fixture.handoff.id).click();
  await expect(field(page)).toHaveValue("Draft for the handoff");
  // An input method confirms a word with Enter; that sends nothing.
  await field(page).evaluate((element) =>
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true })),
  );
  await expect(field(page)).toHaveValue("Draft for the handoff");
  await expect(outbox(page)).toHaveCount(0);
});

test("a lost answer: the retry sends the same key once more, keeps newer text and stores one message", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  const keys: string[] = [];
  // The Worker stores the message; only its first answer never arrives.
  await page.route(
    (url) => url.pathname === messagesApi(fixture.handoff.id),
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]!);
      if (keys.length > 1) return route.continue();
      expect((await route.fetch()).status()).toBe(201);
      return route.abort("connectionreset");
    },
  );
  await field(page).fill("Did this arrive?");
  await page.keyboard.press("Enter");
  await expect(outbox(page)).toHaveAttribute("data-status", "unknown");
  await expect(notice(page)).toContainText("Trying again never sends it twice.");
  await field(page).fill("Newer text");
  await expect(sendButton(page)).toBeDisabled();
  await expect(page.locator("[data-slot=send-blocked]")).toContainText("You can send this after the last message.");
  await expect(outbox(page)).toContainText("Sari Staff (you)");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(outbox(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Newer text");
  await expect(field(page)).toBeFocused();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  expect((await storedTexts(fixture.handoff.id)).filter((text) => text === "Did this arrive?")).toHaveLength(1);
  await expect(stream(page).getByText("Did this arrive?")).toHaveCount(1);
});

test("text typed while a message is under way stays, and an answer for a room that was left lands there", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === messagesApi(fixture.handoff.id),
    async (route) => {
      if (route.request().method() === "POST") await released;
      await route.continue();
    },
  );
  await field(page).fill("Sent slowly");
  await page.keyboard.press("Enter");
  await expect(outbox(page)).toHaveAttribute("data-status", "sending");
  await field(page).fill("Next thought");
  await rowLink(page, fixture.review.id).click();
  await expect(heading(page, "Design review")).toBeVisible();
  // The message under way and the newer text belong to the room that was left.
  await expectRoomOpen(page);
  await expect(stream(page).getByText("Sent slowly")).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  const answered = page.waitForResponse((response) => response.request().method() === "POST" && response.status() === 201);
  release();
  await shown(page, answered);
  await expect(heading(page, "Design review")).toBeVisible();
  await expect(stream(page).getByText("Sent slowly")).toHaveCount(0);
  await expect(outbox(page)).toHaveCount(0);
  await rowLink(page, fixture.handoff.id).click();
  await expect(stream(page).getByText("Sent slowly")).toHaveCount(1);
  await expect(outbox(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Next thought");
});

test("a 429 keeps the draft, names the time, and Send works again after it", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  let refused = 0;
  await page.route(
    (url) => url.pathname === messagesApi(fixture.handoff.id),
    async (route) => {
      if (route.request().method() !== "POST" || refused > 0) return route.continue();
      refused += 1;
      return route.fulfill(errorEnvelope(429, "RATE_LIMITED", {}, { "Retry-After": "3" }));
    },
  );
  await field(page).fill("One too many");
  await page.keyboard.press("Enter");
  await expect(notice(page)).toContainText(/You can send again at \d{2}:\d{2}:\d{2} WIB\./);
  await expect(field(page)).toHaveValue("One too many");
  await expect(sendButton(page)).toBeDisabled();
  await expect(notice(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(field(page)).toHaveValue("One too many");
  await sendButton(page).click();
  await expect(stream(page).getByText("One too many")).toHaveCount(1);
  await expect(outbox(page)).toHaveCount(0);
});

test("a message over the limit is refused beside the field and stays", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  const calls = recordApi(page);
  await field(page).fill("x".repeat(4001));
  await page.keyboard.press("Enter");
  await expect(notice(page)).toHaveText("Use at most 4000 characters.");
  await expect(field(page)).toHaveAttribute("aria-invalid", "true");
  expect((await field(page).inputValue()).length).toBe(4001);
  expect(calls.filter((call) => call.startsWith("POST"))).toEqual([]);
});

test("history: earlier messages load above without moving the row in view, new ones wait behind a button", async ({ page }) => {
  await readUntil(fixture.staff, fixture.staffId, fixture.review.id, 0);
  await openAs(page, fixture.staff, roomPath(fixture.review.id));
  await expectRoomOpen(page);
  const articles = stream(page).getByRole("article");
  await expect(articles).toHaveCount(30);
  expect(await distanceToEnd(page)).toBeLessThanOrEqual(1);
  await expect(articles.last().locator("[data-slot=message-replies]")).toHaveText("2 replies");

  await stream(page).evaluate((element) => (element.scrollTop = 0));
  await expectWholeDisclosure(page);
  const first = articles.first();
  const text = await first.innerText();
  const held = await holdNextRequest(page, messagesApi(fixture.review.id));
  await page.getByRole("button", { name: "Show earlier messages" }).focus();
  await page.keyboard.press("Enter");
  await held.arrived;
  await expect(page.getByRole("button", { name: "Loading…" })).toBeFocused();
  const anchor = stream(page).locator(`[data-message-id="${await first.getAttribute("data-message-id")}"]`);
  const bottom = async () => {
    const box = (await anchor.boundingBox())!;
    return box.y + box.height;
  };
  const before = await bottom();
  await held.release();
  await expect(articles).toHaveCount(HISTORY_LENGTH);
  expect(Math.abs((await bottom()) - before)).toBeLessThanOrEqual(1);
  expect(await anchor.innerText()).toContain(text.split("\n").at(-1)!);
  await expect(page.getByRole("button", { name: "Show earlier messages" })).toHaveCount(0);
  await expect(stream(page)).toBeFocused();

  // Someone writes while the reader is further up: nothing scrolls.
  const top = await stream(page).evaluate((element) => element.scrollTop);
  await withApi(fixture.colleague, (api) => post(api, fixture.review.id, "One more thing from the workshop."));
  await comeBack(page);
  const jump = page.getByRole("button", { name: "1 new message" });
  await expect(jump).toBeVisible();
  await expect(articles).toHaveCount(HISTORY_LENGTH + 1);
  expect(await stream(page).evaluate((element) => element.scrollTop)).toBe(top);
  await jump.click();
  await expect(jump).toHaveCount(0);
  await expect(stream(page)).toBeFocused();
  expect(await distanceToEnd(page)).toBeLessThanOrEqual(1);

  // At the end new messages are followed, also after a refresh of all that is held.
  await withApi(fixture.colleague, (api) => post(api, fixture.review.id, "And the photos are in the folder."));
  await comeBack(page);
  await expect(articles).toHaveCount(HISTORY_LENGTH + 2);
  expect(await distanceToEnd(page)).toBeLessThanOrEqual(1);
});

test("Staff get no Create action and ask for no teams; an empty list says whom to ask", async ({ page }) => {
  const calls = recordApi(page);
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(row(page, fixture.review.id)).toBeVisible();
  await expect(page.getByRole("button", { name: /new channel/i })).toHaveCount(0);
  expect(calls.filter((call) => call.endsWith("/teams"))).toEqual([]);

  await page.route((url) => url.pathname === ROOMS_API, (route) => route.fulfill({ json: { ok: true, items: [], nextCursor: null } }));
  await page.reload();
  await expect(page.getByText("No conversations yet.")).toBeVisible();
  await expect(page.getByText("Ask your team lead for access to a channel.")).toBeVisible();
});

test("a Director creates a channel: the disclosure stands in the confirmation and in the header", async ({ page }) => {
  const otherTeam = await withApi(OWNER_PERSONA, (owner) => createTeam(owner, `Elsewhere ${shortId()}`));
  await openAs(page, fixture.director, MESSAGES_PAGE);
  const trigger = page.getByRole("button", { name: "New channel" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  await expect(dialog.locator("[data-slot=retained-history]")).toHaveText(RETAINED_HISTORY_DISCLOSURE);
  await expect(dialog.getByText(`3 people in ${fixture.team.name} now.`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Only teams of the Director are offered.
  await trigger.click();
  await dialog.getByRole("combobox", { name: "Team" }).click();
  await expect(page.getByRole("option")).toHaveText([fixture.team.name]);
  await expect(page.getByRole("option", { name: otherTeam.name })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter a channel name.");
  await expect(dialog.getByRole("textbox", { name: "Channel name" })).toBeFocused();

  // The first answer is lost after the channel was stored; the retry opens the same one.
  let lost = false;
  const creations: { key: string | undefined; status: number }[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (request.method() === "POST" && new URL(response.url()).pathname === ROOMS_API) {
      creations.push({ key: request.headers()["idempotency-key"], status: response.status() });
    }
  });
  await page.route(
    (url) => url.pathname === ROOMS_API,
    async (route) => {
      if (route.request().method() !== "POST" || lost) return route.continue();
      lost = true;
      const status = (await route.fetch()).status();
      expect(status).toBe(201);
      creations.push({ key: route.request().headers()["idempotency-key"], status });
      return route.abort("connectionreset");
    },
  );
  await page.keyboard.type("Photo selection");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("this never creates the channel twice");
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(heading(page, "Photo selection")).toBeFocused();
  // The replay of one creation, not the lookup of a room that exists.
  expect(creations.map(({ status }) => status)).toEqual([201, 201]);
  expect(creations[0]!.key).toBeTruthy();
  expect(creations[1]!.key).toBe(creations[0]!.key);
  await expect(dialog).toHaveCount(0);
  await expectRoomOpen(page);
  await expect(roomPane(page).locator("[data-slot=retained-history]")).toHaveText(RETAINED_HISTORY_DISCLOSURE);
  await expect(page.getByText("No messages yet. Write the first one.")).toBeVisible();
  await expect(page.locator("[data-slot=room-name]", { hasText: "Photo selection" })).toHaveCount(1);

  // The same name again opens the channel that exists.
  await trigger.click();
  await dialog.getByRole("textbox", { name: "Channel name" }).fill("handoff");
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(heading(page, "Handoff")).toBeVisible();
  await expect(page.getByText("“Handoff” exists already, so it was opened.")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(heading(page, "Handoff")).toBeFocused();

  // The room that is open already gets the focus too.
  await trigger.click();
  await dialog.getByRole("textbox", { name: "Channel name" }).fill("Handoff");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(heading(page, "Handoff")).toBeFocused();
});

test("an owner outside the team: the list records nothing, an opened channel shows the notice instead of the composer", async ({
  page,
}) => {
  const rooms = [fixture.review.id, fixture.handoff.id, fixture.long.id, fixture.archived.id];
  const calls = recordApi(page);
  await openAs(page, OWNER_PERSONA, MESSAGES_PAGE);
  const reviewRow = row(page, fixture.review.id);
  await expect(reviewRow).toHaveAttribute("data-access", "oversight");
  await expect(reviewRow.locator("[data-slot=room-scope]")).toContainText("Not a member");
  await expect(reviewRow.locator("[data-slot=room-preview]")).toHaveCount(0);
  await expect(reviewRow.locator("[data-slot=room-unread]")).toHaveCount(0);
  // Neither the pointer nor the keyboard on a row reads it.
  await rowLink(page, fixture.review.id).hover();
  await rowLink(page, fixture.review.id).focus();
  await comeBack(page);
  await expect.poll(() => calls.filter((call) => call === `GET ${ROOMS_API}`).length).toBeGreaterThan(1);
  expect(calls.filter((call) => call.startsWith(`GET ${ROOMS_API}/`) && !call.endsWith("/capabilities"))).toEqual([]);
  expect(await oversightReads(rooms)).toBe(0);

  await rowLink(page, fixture.review.id).click();
  await expectRoomOpen(page);
  await expect(page.locator("[data-slot=no-post]")).toHaveText(
    `Only members of ${fixture.team.name} can post here. Your reading of this channel is recorded.`,
  );
  await expect(field(page)).toHaveCount(0);
  await expect(page.locator("[data-slot=read-only-sign]")).toHaveText("Read only, recorded");
  await expectWholeDisclosure(page);
  await expect(stream(page).getByRole("article")).toHaveCount(30);
  expect(calls.filter((call) => call.startsWith("POST"))).toEqual([]);
  expect(await oversightReads(rooms)).toBe(1);

  // A channel created for a team of others appears in the list but is not opened.
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  await page.getByRole("button", { name: "New channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  await dialog.getByRole("combobox", { name: "Team" }).click();
  await page.getByRole("option", { name: fixture.team.name, exact: true }).click();
  await expect(dialog.locator("[data-slot=channel-audience]")).toContainText("You are not in this team");
  await dialog.getByRole("textbox", { name: "Channel name" }).fill("Town hall");
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await expect(dialog).toHaveCount(0);
  const created = page.locator("[data-slot=room-row]", { hasText: "Town hall" });
  await expect(created).toHaveAttribute("data-access", "oversight");
  await expect(page).toHaveURL(new RegExp(`${MESSAGES_PAGE}$`));
  expect(await oversightReads([(await created.getAttribute("data-room-id"))!])).toBe(0);
});

/** A team of the owner with one channel, and the way to take the owner out of it. */
async function ownerRoom() {
  return withApi(OWNER_PERSONA, async (owner) => {
    const ownerId = await userIdOf(owner);
    const team = await addTeamMember(owner, await createTeam(owner, `Board ${shortId()}`), ownerId);
    const name = `Board notes ${shortId()}`;
    const room = await openRoom(owner, { kind: "team", teamId: team.id, name });
    await post(owner, room.id, "Notes of the first meeting.");
    return { roomId: room.id, name, leave: () => removeFromTeam(team, ownerId) };
  });
}

/**
 * Everything that makes a member's room read again: focus, a lost connection,
 * more than two intervals, and leaving the page and coming back to it.
 */
async function disturb(page: Page, roomId: string): Promise<void> {
  // The list does refresh, so the cause arrived; its whole answer, because a read under way absorbs the next cause.
  for (const cause of [() => comeBack(page), () => reconnect(page), () => page.clock.fastForward(60_000)]) {
    await untilListRead(page, cause);
  }
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await untilListRead(page, () => page.goBack());
  await expect(page).toHaveURL(new RegExp(`${roomPath(roomId)}$`));
  await expect(roomPane(page)).toBeVisible();
}

test("an owner who leaves the team while a channel is open: nothing reads it by itself, before and after Open again", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { roomId, leave } = await ownerRoom();
  const calls = recordApi(page);
  const roomCalls = () => calls.filter((call) => call.includes(roomId));
  await page.clock.install();
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(stream(page).getByText("Notes of the first meeting.")).toBeVisible();

  // A send that fails only after the access changed.
  const held = await holdFailingSend(page, roomId);
  await field(page).fill("Half a sentence");
  await page.keyboard.press("Enter");
  await held.arrived;
  await leave();
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.getByText("Your access to this conversation changed.")).toBeVisible();
  await expect(page.getByText("Notes of the first meeting.")).toHaveCount(0);

  calls.length = 0;
  const failed = page.waitForResponse((response) => response.status() === 503);
  held.release();
  await shown(page, failed);
  await disturb(page, roomId);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  expect(roomCalls()).toEqual([]);
  expect(await oversightReads([roomId])).toBe(0);

  await page.getByRole("button", { name: "Open again" }).click();
  await expectRoomOpen(page);
  await expect(page.locator("[data-slot=no-post]")).toContainText("Your reading of this channel is recorded.");
  await expect(page.locator("[data-slot=read-at]")).toContainText("choose the channel in the list again");
  await expect(page.locator("[data-slot=unsent-text]")).toContainText("Half a sentence");
  expect(await oversightReads([roomId])).toBe(1);

  calls.length = 0;
  await disturb(page, roomId);
  await expectRoomOpen(page);
  expect(roomCalls()).toEqual([]);
  expect(await oversightReads([roomId])).toBe(1);

  // Choosing the open channel in the list is a new reading.
  await rowLink(page, roomId).click();
  await expect.poll(() => roomCalls().filter((call) => call === `GET ${messagesApi(roomId)}`).length).toBe(1);
  await expectRoomOpen(page);
});

test("a late 403 for a send from before does not close the room that was opened again under oversight", async ({ page }) => {
  const { roomId, leave } = await ownerRoom();
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expectRoomOpen(page);
  const held = await holdNextRequest(page, messagesApi(roomId));
  await field(page).fill("Sent just before");
  await page.keyboard.press("Enter");
  await held.arrived;
  await leave();
  await comeBack(page);
  await page.getByRole("button", { name: "Open again" }).click();
  await expectRoomOpen(page);
  const refused = page.waitForResponse((response) => response.request().method() === "POST" && response.status() === 403);
  await held.release();
  await shown(page, refused);
  await expectRoomOpen(page);
  await expect(page.locator("[data-slot=unsent-text]")).toContainText("Sent just before");
});

test("a send that the server refuses with 403 clears the room, and only the person opens it again", async ({ page }) => {
  const { roomId, leave } = await ownerRoom();
  const calls = recordApi(page);
  await page.clock.install();
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(stream(page).getByText("Notes of the first meeting.")).toBeVisible();
  await field(page).fill("Too late for the board");
  await leave();
  calls.length = 0;
  const refused = page.waitForResponse((response) => response.request().method() === "POST" && response.status() === 403);
  await page.keyboard.press("Enter");
  await shown(page, refused);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("main")).not.toContainText("Notes of the first meeting.");
  await expect(page.locator("main")).not.toContainText("Too late for the board");
  await disturb(page, roomId);
  expect(calls.filter((call) => call.includes(roomId))).toEqual([`POST ${messagesApi(roomId)}`]);
  expect(await oversightReads([roomId])).toBe(0);
});

test("a room left before the access was lost shows nothing old, and its row opens it under oversight at once", async ({
  page,
}) => {
  const { roomId, leave } = await ownerRoom();
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(stream(page).getByText("Notes of the first meeting.")).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  await expect(page.getByText("Choose a conversation to read it here.")).toBeVisible();
  await leave();
  await comeBack(page);
  await expect(row(page, roomId)).toHaveAttribute("data-access", "oversight");

  const held = await holdNextRequest(page, messagesApi(roomId));
  await rowLink(page, roomId).click();
  await held.arrived;
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
  await expect(page.locator("[data-message-id]")).toHaveCount(0);
  await held.release();
  await expectRoomOpen(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-access", "oversight");
  await expect(page.locator("[data-slot=read-only-sign]")).toBeVisible();
  expect(await oversightReads([roomId])).toBe(1);
});

test("a room that the list does not name any more shows nothing old, also when it cannot be read", async ({ page }) => {
  const { team, room } = await withApi(OWNER_PERSONA, async (owner) => {
    const own = await addTeamMember(owner, await createTeam(owner, `Guests ${shortId()}`), fixture.staffId);
    return { team: own, room: await openRoom(owner, { kind: "team", teamId: own.id, name: `Guest list ${shortId()}` }) };
  });
  await withApi(fixture.staff, (api) => post(api, room.id, "Private to the guests."));
  await openAs(page, fixture.staff, roomPath(room.id));
  await expect(stream(page).getByText("Private to the guests.")).toBeVisible();
  await rowLink(page, fixture.review.id).click();
  await expect(heading(page, "Design review")).toBeVisible();
  await removeFromTeam(team, fixture.staffId);
  await comeBack(page);
  await expect(row(page, room.id)).toHaveCount(0);
  await page.route((url) => url.pathname.includes(room.id), (route) => route.abort("failed"));
  const tried = page.waitForEvent("requestfailed", (request) => request.url().includes(room.id));
  await page.goBack();
  await tried;
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
  await expect(page.locator("main")).not.toContainText("Private to the guests.");
  await expect(page.locator("main")).not.toContainText("Guest list");
});

/** A team of the Staff member alone, with one channel, a message in it and a reply; both texts are nowhere else. */
async function guestRoom() {
  const text = `Private to the guests ${shortId()}.`;
  const name = `Guest list ${shortId()}`;
  const { team, room } = await withApi(OWNER_PERSONA, async (owner) => {
    await forgetChannelLimit(await userIdOf(owner));
    const own = await addTeamMember(owner, await createTeam(owner, `Guests ${shortId()}`), fixture.staffId);
    return { team: own, room: await openRoom(owner, { kind: "team", teamId: own.id, name }) };
  });
  const rootId = await withApi(fixture.staff, async (api) => {
    const root = await post(api, room.id, text);
    await post(api, room.id, `Reply. ${text}`, root);
    return root;
  });
  const expectNothingOfIt = async (page: Page) => {
    await expect(page.locator("main")).not.toContainText(text);
    await expect(page.locator("main")).not.toContainText(name);
  };
  return { roomId: room.id, rootId, text, expectNothingOfIt, leave: () => removeFromTeam(team, fixture.staffId) };
}

for (const withThread of [false, true]) {
  test(`a room of an earlier visit${withThread ? ", with a thread," : ""} shows nothing before this visit confirmed it`, async ({ page }) => {
    const { roomId, rootId, text, expectNothingOfIt, leave } = await guestRoom();
    // Wide enough for the list beside a thread.
    await openAs(page, fixture.staff, roomPath(roomId) + (withThread ? `?thread=${rootId}` : ""), WIDE);
    await expect(stream(page).first()).toContainText(text);
    if (withThread) await expect(page.locator("[data-slot=thread-pane]")).toContainText(`Reply. ${text}`);
    await expect(row(page, fixture.handoff.id)).toBeVisible();
    await toInbox(page);
    await leave();
    const list = await holdReads(page, (url) => url.pathname === ROOMS_API);
    const room = await holdReads(page, (url) => url.pathname.startsWith(`${ROOMS_API}/${roomId}`));
    await page.goBack();
    await list.arrived;
    await room.arrived;
    await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
    await expect(page.locator("[data-room-list-state]")).toHaveAttribute("data-room-list-state", "loading");
    await expect(page.locator("[data-slot=thread-pane]")).toHaveCount(0);
    await expectNothingOfIt(page);
    // The refusal of this room says nothing about the other ones in the list.
    room.release();
    await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
    await expect(page.locator("[data-room-list-state]")).toHaveAttribute("data-room-list-state", "loading");
    await expectNothingOfIt(page);
    list.release();
    await expect(row(page, fixture.handoff.id)).toBeVisible();
    await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
    await expectNothingOfIt(page);
  });
}

test("a thread of an earlier visit shows nothing before its room is confirmed, and goes with its own refusal", async ({ page }) => {
  const { roomId, rootId, text, expectNothingOfIt } = await guestRoom();
  await openAs(page, fixture.staff, `${roomPath(roomId)}?thread=${rootId}`);
  const thread = page.locator("[data-slot=thread-pane]");
  await expect(thread).toContainText(`Reply. ${text}`);
  await toInbox(page);
  const isThread = (url: URL) => url.pathname === messagesApi(roomId) && url.searchParams.has("rootId");
  let markAsked = () => {};
  let refuse = () => {};
  const asked = new Promise<void>((resolve) => (markAsked = resolve));
  const refused = new Promise<void>((resolve) => (refuse = resolve));
  const list = await holdReads(page, (url) => url.pathname === ROOMS_API);
  const room = await holdReads(page, (url) => url.pathname === messagesApi(roomId) && !isThread(url));
  await page.route(isThread, async (route) => {
    markAsked();
    await refused;
    return route.fulfill(errorEnvelope(404, "NOT_FOUND")).catch(() => undefined);
  });
  try {
    await page.goBack();
    await list.arrived;
    await room.arrived;
    await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
    await expect(thread).toHaveCount(0);
    await expectNothingOfIt(page);
    // Who may read the room may read its threads, so the confirmed room confirms what is held of them.
    list.release();
    await asked;
    await expectRoomOpen(page);
    await expect(thread).toContainText(`Reply. ${text}`);
    refuse();
    await expect(thread).toHaveAttribute("data-thread-state", "denied");
    await expect(thread).not.toContainText(text);
  } finally {
    for (const release of [list.release, room.release, refuse]) release();
  }
});

test("offline, the list and a room of an earlier visit say that they cannot be read and show no text", async ({ page }) => {
  const { roomId, text, expectNothingOfIt } = await guestRoom();
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(stream(page)).toContainText(text);
  await toInbox(page);
  await page.context().setOffline(true);
  await page.goBack();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error");
  await expect(roomPane(page).getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.locator("[data-room-list-state]")).toHaveAttribute("data-room-list-state", "error");
  await expect(page.getByRole("navigation", { name: "Conversations" }).getByRole("button", { name: "Retry" })).toBeVisible();
  await expectNothingOfIt(page);
  await page.context().setOffline(false);
  await expect(stream(page)).toContainText(text);
  await expect(row(page, roomId)).toBeVisible();
});

test("a room whose only read failed in an earlier visit keeps its error and Retry in the next one", async ({ page }) => {
  test.setTimeout(60_000);
  const { roomId, text } = await guestRoom();
  let failing = true;
  await failReads(page, `${ROOMS_API}/${roomId}`, () => failing);
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error", { timeout: 20_000 });
  await toInbox(page);
  failing = false;
  const calls = recordApi(page);
  await untilListRead(page, () => page.goBack());
  // Nobody knows yet whether reading it is recorded, so only the person starts it.
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error");
  expect(calls.filter((call) => call.includes(roomId))).toEqual([]);
  await roomPane(page).getByRole("button", { name: "Retry" }).click();
  await expect(stream(page)).toContainText(text);
});

test("a room of an earlier visit that cannot be read now says so and shows no text; Retry opens it, and then rooms change at once", async ({ page }) => {
  test.setTimeout(60_000);
  const { roomId, text, expectNothingOfIt } = await guestRoom();
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(stream(page)).toContainText(text);
  await rowLink(page, fixture.handoff.id).click();
  await expectRoomOpen(page);
  await rowLink(page, roomId).click();
  await expect(stream(page)).toContainText(text);
  await toInbox(page);
  let failing = true;
  await page.route(
    (url) => url.pathname === ROOMS_API || url.pathname.startsWith(`${ROOMS_API}/${roomId}`),
    (route) => (failing ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.fallback()),
  );
  await page.goBack();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error", { timeout: 20_000 });
  await expect(page.locator("[data-room-list-state=error]")).toBeVisible({ timeout: 20_000 });
  await expectNothingOfIt(page);
  failing = false;
  await roomPane(page).getByRole("button", { name: "Retry" }).click();
  await expect(stream(page)).toContainText(text);
  await expect(page.locator("[data-room-list-state]")).toHaveAttribute("data-room-list-state", "error");
  await untilListRead(page, () => page.getByRole("navigation", { name: "Conversations" }).getByRole("button", { name: "Retry" }).click());

  // The other room was read in the earlier visit too. The list confirmed it, so it does not wait for its own read.
  const own = await holdReads(page, (url) => url.pathname.startsWith(`${ROOMS_API}/${fixture.handoff.id}`));
  await rowLink(page, fixture.handoff.id).click();
  await own.arrived;
  await expectRoomOpen(page);
  own.release();
});

test("a channel read under oversight in an earlier visit waits for the list, and Retry starts no recorded read", async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, name, leave } = await ownerRoom();
  await leave();
  const calls = recordApi(page);
  const roomCalls = () => calls.filter((call) => call.includes(roomId));
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-access", "oversight");
  await toInbox(page);
  calls.length = 0;
  let failing = true;
  await failReads(page, ROOMS_API, () => failing);
  await page.goBack();
  const again = roomPane(page).getByRole("button", { name: /^Retry/ });
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error", { timeout: 20_000 });
  await expect(page.locator("main")).not.toContainText("Notes of the first meeting.");
  await expect(page.locator("main")).not.toContainText(name);
  // The try and its three more all fail, so nothing is under way when the list can be read again.
  let failures = 0;
  const lastFailure = page.waitForResponse(
    (response) => new URL(response.url()).pathname === ROOMS_API && response.status() === 503 && ++failures === 4,
    { timeout: 20_000 },
  );
  await again.click();
  await shown(page, lastFailure);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "error");
  expect(roomCalls()).toEqual([]);
  failing = false;
  await again.click();
  await expect(stream(page)).toContainText("Notes of the first meeting.", { timeout: 20_000 });
  expect(roomCalls()).toEqual([]);
  expect(await oversightReads([roomId])).toBe(1);
});

test("a list that failed in an earlier visit does not open the room without its count in this one", async ({ page }) => {
  test.setTimeout(60_000);
  const { id, marks } = await unreadRoom(page, 25);
  let failing = true;
  await failReads(page, ROOMS_API, () => failing);
  await openAs(page, fixture.staff, roomPath(id));
  await expect(page.locator("[data-room-list-state=error]")).toBeVisible({ timeout: 20_000 });
  await expectRoomOpen(page);
  await toInbox(page);
  failing = false;
  const list = await holdReads(page, (url) => url.pathname === ROOMS_API);
  const messages = answerOf(page, messagesApi(id), 200);
  await page.goBack();
  await list.arrived;
  await shown(page, messages);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
  await expect(page.locator("[data-message-id]")).toHaveCount(0);
  list.release();
  await expect(stream(page).locator("[data-slot=unread-divider]")).toBeInViewport();
  await expect(stream(page)).toHaveAttribute("data-at-end", "false");
  expect(marks).toEqual([]);
});

test("a failed question about the features leaves the page, the room and an open form as they are", async ({ page }) => {
  test.setTimeout(60_000);
  await page.clock.install();
  await openAs(page, fixture.director, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  await page.getByRole("button", { name: "New channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  const channelName = dialog.getByRole("textbox", { name: "Channel name" });
  await channelName.fill("Half a name");
  await failFeatures(page);
  await expect(page.locator("main")).toHaveAttribute("data-messages-state", "ready");
  await expect(channelName).toHaveValue("Half a name");
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await page.keyboard.press("Escape");
  // Save and Create task stay as well.
  const message = roomPane(page).getByRole("article").first();
  await message.hover();
  await message.getByRole("button", { name: /^Actions/ }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Reply in thread", "Save", "Create task", "Copy link"]);
  await page.keyboard.press("Escape");
  // The way in keeps its own rule: it goes while the last question failed.
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" })).toHaveCount(0);
});

test("without a first answer about the features Messages shows no room and asks for none", async ({ page }) => {
  await page.route(`**${ROOMS_API}/capabilities`, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  const calls = recordApi(page);
  // Not `openAs`, which waits for the page to be ready.
  await signIn(page.context(), fixture.staff);
  await page.goto(roomPath(fixture.handoff.id));
  await expect(page.locator("main").getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("main")).toHaveAttribute("data-messages-state", "error");
  await expect(page.locator("[data-room-id], [data-room-state]")).toHaveCount(0);
  expect(calls.filter((call) => /\/conversations(?!\/capabilities)/.test(call))).toEqual([]);
});

for (const rooms of [false, true]) test(`a refused room list asks once which features are on${rooms ? ", also when rooms are said to be on" : ", and the way into Messages goes"}`, async ({ page }) => {
  await page.clock.install();
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(row(page, fixture.handoff.id)).toBeVisible();
  const entry = page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" });
  await expect(entry).toBeVisible();
  await page.route((url) => url.pathname === ROOMS_API, (route) => route.fulfill(errorEnvelope(404, "NOT_FOUND")));
  await page.route(`**${ROOMS_API}/capabilities`, (route) => route.fulfill({ json: { ok: true, rooms, dms: false, saves: false, taskLinking: false, messageSearch: false } }));
  const calls = recordApi(page);
  const features = capabilitiesAnswer(page);
  await comeBack(page);
  await shown(page, features);
  await expect(page.getByText("This page is not available.")).toBeVisible();
  await expect(entry).toHaveCount(rooms ? 1 : 0);
  // Longer than two refresh intervals: neither question leads to the other one again.
  await page.clock.runFor(60_000);
  expect(listAndFeatures(calls)).toEqual([1, 1]);
});

for (const newer of ["Newer text", ""]) {
  test(`a message without an answer stands once in a room that was archived, ${newer === "" ? "alone" : "apart from newer text"}`, async ({ page }) => {
    await forgetChannelLimit(fixture.directorId);
    const room = await withApi(fixture.director, (api) =>
      openRoom(api, { kind: "team", teamId: fixture.team.id, name: `Unsettled ${shortId()}` }),
    );
    await openAs(page, fixture.staff, roomPath(room.id));
    await expectRoomOpen(page);
    const held = await holdFailingSend(page, room.id);
    await field(page).fill("Perhaps sent");
    await page.keyboard.press("Enter");
    await held.arrived;
    if (newer !== "") await field(page).fill(newer);
    await archive(room);
    const kept = page.locator("[data-slot=unsent-text]");
    const sentences =
      "No confirmation came back for this text. It may be sent already:Perhaps sent" +
      (newer === "" ? "" : `You did not send this text:${newer}`);
    // First while it is still under way, then after the answer was lost.
    await comeBack(page);
    for (const isLost of [false, true]) {
      if (isLost) {
        const failed = page.waitForResponse((response) => response.request().method() === "POST" && response.status() === 503);
        held.release();
        await shown(page, failed);
      }
      await expect(page.locator("[data-slot=no-post]")).toContainText("This channel is archived.");
      await expect(kept).toHaveText(sentences);
      await expect(roomPane(page).getByText("Perhaps sent", { exact: true })).toHaveCount(1);
      await expect(outbox(page)).toHaveCount(0);
    }
  });
}

test("a room opens at its own end after another one was scrolled up and failed to load more", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  await rowLink(page, fixture.review.id).click();
  await expect(heading(page, "Design review")).toBeVisible();
  await expect(stream(page).getByRole("article")).toHaveCount(30);
  await page.route(
    (url) => url.pathname === messagesApi(fixture.review.id) && url.searchParams.has("before"),
    (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")),
  );
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  await expect(stream(page).getByRole("alert")).toHaveText("Earlier messages could not be loaded. Try again.");
  await stream(page).evaluate((element) => (element.scrollTop = 0));
  await expect(stream(page)).toHaveAttribute("data-at-end", "false");
  // Held in the cache, so it is there without a loading state between.
  await rowLink(page, fixture.handoff.id).click();
  await expect(heading(page, "Handoff")).toBeVisible();
  await expect(stream(page)).toHaveAttribute("data-at-end", "true");
  expect(await distanceToEnd(page)).toBeLessThanOrEqual(1);
  await expect(stream(page).getByRole("alert")).toHaveCount(0);
  await expect(page.locator("[data-slot=new-messages]")).toHaveCount(0);
});

test("a refused channel puts the focus on the field at fault, or on the button", async ({ page }) => {
  await openAs(page, fixture.director, MESSAGES_PAGE);
  await page.getByRole("button", { name: "New channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  const name = dialog.getByRole("textbox", { name: "Channel name" });
  const create = dialog.getByRole("button", { name: "Create channel" });
  await name.fill("Refused");
  const cases = [
    { answer: errorEnvelope(422, "VALIDATION_FAILED", { fieldErrors: { name: ["Use another name."] } }), focus: name },
    { answer: errorEnvelope(404, "NOT_FOUND"), focus: dialog.getByRole("combobox", { name: "Team" }) },
    { answer: errorEnvelope(429, "RATE_LIMITED", {}, { "Retry-After": "60" }), focus: create },
  ];
  let answer = cases[0]!.answer;
  await page.route((url) => url.pathname === ROOMS_API, (route) =>
    route.request().method() === "POST" ? route.fulfill(answer) : route.continue(),
  );
  for (const next of cases) {
    answer = next.answer;
    await create.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(next.focus).toBeFocused();
  }
});

test("archived and closed rooms say why instead of a composer, and keep text that was not sent", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.archived.id));
  await expect(page.locator("[data-slot=no-post]")).toHaveText("This channel is archived. You can read it, but nobody can post in it.");
  await expect(page.locator("[data-slot=read-only-sign]")).toHaveText("Read only");
  await expectWholeDisclosure(page);
  await expect(field(page)).toHaveCount(0);
  await expect(row(page, fixture.archived.id).locator("[data-slot=room-scope]")).toContainText("Archived");
  await rowLink(page, fixture.closedProject.roomId).click();
  await expect(page.locator("[data-slot=no-post]")).toHaveText(
    "This project is closed. You can read its discussion, but nobody can post in it.",
  );

  // Archived while someone writes: the refused text is still there.
  const shortLived = await withApi(fixture.director, (api) =>
    openRoom(api, { kind: "team", teamId: fixture.team.id, name: `Short lived ${shortId()}` }),
  );
  const { id } = shortLived;
  await page.goto(roomPath(id));
  await expectRoomOpen(page);
  await archive(shortLived);
  await field(page).fill("Too late");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-slot=no-post]")).toContainText("This channel is archived.");
  await expect(page.locator("[data-slot=unsent-text]")).toContainText("Too late");
  expect(await storedTexts(id)).toEqual([]);
});

test("removal from the team clears the room and its preview and stops the refresh", async ({ page }) => {
  await openAs(page, fixture.colleague, roomPath(fixture.review.id));
  await expectRoomOpen(page);
  await expect(row(page, fixture.handoff.id).locator("[data-slot=room-preview]")).toBeVisible();
  await stream(page).focus();
  fixture.team = await removeFromTeam(fixture.team, fixture.colleagueId);
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.getByText("This conversation is not available.")).toBeVisible();
  await expect(heading(page, "Conversation")).toBeFocused();
  await expect(page.locator("[data-message-id]")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Design review");
  await expect(page.locator("[data-slot=room-row]")).toHaveCount(0);

  const calls = recordApi(page);
  await untilListRead(page, () => comeBack(page));
  await untilListRead(page, () => reconnect(page));
  expect(calls.filter((call) => call.includes(fixture.review.id))).toEqual([]);

  // A hidden room and one that never was look the same.
  const hidden = await page.locator("main").innerText();
  await page.goto(roomPath("no-such-room"));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect.poll(() => page.locator("main").innerText()).toBe(hidden);
});

test("a send that is refused with 404 clears the room at once", async ({ page }) => {
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  await page.route(
    (url) => url.pathname === messagesApi(fixture.handoff.id),
    (route) => (route.request().method() === "POST" ? route.fulfill(errorEnvelope(404, "NOT_FOUND")) : route.continue()),
  );
  await field(page).fill("Nobody reads this");
  const list = await holdNextRequest(page, ROOMS_API);
  await page.keyboard.press("Enter");
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  // The row with its preview is gone before the list is read again.
  await list.arrived;
  await expect(row(page, fixture.handoff.id)).toHaveCount(0);
  await list.release();
  await expect(row(page, fixture.handoff.id)).toHaveCount(1);
  await expect(page.locator("[data-message-id]")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Nobody reads this");
  await expect(page.getByText("Your unsent text is kept until you sign out or close this page.")).toBeVisible();
  const calls = recordApi(page);
  await untilListRead(page, () => comeBack(page));
  await untilListRead(page, () => reconnect(page));
  expect(calls.filter((call) => call.includes(fixture.handoff.id))).toEqual([]);
  // Access is back: so is the text.
  await rowLink(page, fixture.review.id).click();
  await rowLink(page, fixture.handoff.id).click();
  await expect(field(page)).toHaveValue("Nobody reads this");
  await expect(notice(page)).toHaveCount(0);
});

test("unread, between two people: counted after a send, kept while the end is out of view, read at the end, also after a reload", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { id } = await withApi(fixture.news.lead, (api) =>
    openRoom(api, { kind: "team", teamId: fixture.news.team.id, name: `News ${shortId()}` }),
  );
  const write = (count: number) =>
    withApi(fixture.news.lead, async (api) => {
      let last = "";
      for (let index = 1; index <= count; index += 1) last = await post(api, id, `News item ${index}`);
      return last;
    });
  const marks: { status: number; body: unknown; key: string | undefined }[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (new URL(response.url()).pathname !== `${ROOMS_API}/${id}/read`) return;
    marks.push({ status: response.status(), body: request.postDataJSON(), key: request.headers()["idempotency-key"] });
  });
  const badge = row(page, id).locator("[data-slot=room-unread]");
  const divider = stream(page).locator("[data-slot=unread-divider]");
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  await expect(row(page, id)).toBeVisible();
  await expect(badge).toHaveCount(0);

  const newest = await write(25);
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("25 new");
  await expect(badge).toContainText("25 new messages");
  await rowLink(page, id).click();
  await expect(divider).toBeInViewport();
  await expect(stream(page)).toHaveAttribute("data-at-end", "false");

  // Not read to the end: a refresh and a reload change nothing, and the room opens at the same place.
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("25 new");
  // The list answers after the room, so the room must wait for its count.
  const list = await holdNextRequest(page, ROOMS_API);
  const messages = page.waitForResponse((response) => new URL(response.url()).pathname === messagesApi(id));
  await page.reload();
  await list.arrived;
  await shown(page, messages);
  await expect(page.locator("[data-message-id]")).toHaveCount(0);
  await list.release();
  await expect(divider).toBeInViewport();
  await expect(stream(page)).toHaveAttribute("data-at-end", "false");
  await expect(badge).toContainText("25 new");
  expect(marks).toEqual([]);

  await stream(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
  await expect(badge).toHaveCount(0);
  expect(marks).toEqual([{ status: 200, body: { messageId: newest }, key: undefined }]);
  // The line stays where it was while the room is open.
  await expect(divider).toHaveCount(1);
  await untilListRead(page, () => page.reload());
  await expectRoomOpen(page);
  await expect(badge).toHaveCount(0);
  await expect(divider).toHaveCount(0);
  await expect(stream(page)).toHaveAttribute("data-at-end", "true");

  // One message fits below the line, so opening the room is reading it.
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  const last = await write(1);
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("1 new message");
  await rowLink(page, id).click();
  await expect(divider).toBeInViewport();
  await expect(badge).toHaveCount(0);
  // The line stands before the new message, not before one held from the first visit.
  await expect(stream(page).locator("li", { has: page.locator("[data-slot=unread-divider]") }).getByRole("article")).toHaveAttribute(
    "data-message-id",
    last,
  );
  expect(marks.slice(1)).toEqual([{ status: 200, body: { messageId: last }, key: undefined }]);
  await untilListRead(page, () => page.reload());
  await expect(row(page, id)).toBeVisible();
  await expect(badge).toHaveCount(0);
});

/** A channel of the news team with `count` messages that the Staff member has not read, and the marks the page sends for it. */
async function unreadRoom(page: Page, count: number) {
  const write = (id: string, texts: number) =>
    withApi(fixture.news.lead, async (api) => {
      let last = "";
      for (let index = 1; index <= texts; index += 1) last = await post(api, id, `Item ${index} of ${texts}`);
      return last;
    });
  const { id } = await withApi(fixture.news.lead, (api) =>
    openRoom(api, { kind: "team", teamId: fixture.news.team.id, name: `Counted ${shortId()}` }),
  );
  await write(id, count);
  const marks: unknown[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === `${ROOMS_API}/${id}/read`) marks.push(request.postDataJSON());
  });
  return { id, marks, write: (texts: number) => write(id, texts) };
}

/** Fails the reads of `pathname` while `failing()` says so. */
async function failReads(page: Page, pathname: string, failing: () => boolean): Promise<void> {
  await page.route((url) => url.pathname === pathname, (route) =>
    route.request().method() === "GET" && failing()
      ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"))
      : route.continue(),
  );
}

const answerOf = (page: Page, pathname: string, status: number) =>
  page.waitForResponse((response) => new URL(response.url()).pathname === pathname && response.status() === status, { timeout: 20_000 });

test("one failed read of the list does not open the room without its count", async ({ page }) => {
  const { id, marks } = await unreadRoom(page, 25);
  let failures = 1;
  await failReads(page, ROOMS_API, () => failures-- > 0);
  const failed = answerOf(page, ROOMS_API, 503);
  const messages = answerOf(page, messagesApi(id), 200);
  const list = answerOf(page, ROOMS_API, 200);
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), fixture.staff);
  await page.goto(roomPath(id));
  await shown(page, failed);
  await shown(page, messages);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
  await shown(page, list);
  await expect(stream(page).locator("[data-slot=unread-divider]")).toBeInViewport();
  await expect(stream(page)).toHaveAttribute("data-at-end", "false");
  await expect(row(page, id).locator("[data-slot=room-unread]")).toContainText("25 new");
  expect(marks).toEqual([]);
});

test("one failed read of a room seen before does not show it without the counted messages", async ({ page }) => {
  const { id, marks, write } = await unreadRoom(page, 2);
  await openAs(page, fixture.staff, roomPath(id));
  const badge = row(page, id).locator("[data-slot=room-unread]");
  await expect.poll(() => marks.length).toBe(1);
  await expect(badge).toHaveCount(0);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  const last = await write(1);
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("1 new message");
  let failures = 1;
  await failReads(page, `${ROOMS_API}/${id}`, () => failures-- > 0);
  const failed = answerOf(page, `${ROOMS_API}/${id}`, 503);
  await rowLink(page, id).click();
  await shown(page, failed);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "loading");
  expect(marks).toHaveLength(1);
  await expect(stream(page).getByRole("article")).toHaveCount(3);
  await expect(stream(page).locator("li", { has: page.locator("[data-slot=unread-divider]") }).getByRole("article")).toHaveAttribute(
    "data-message-id",
    last,
  );
  await expect(badge).toHaveCount(0);
  expect(marks.slice(1)).toEqual([{ messageId: last }]);
});

test("a room seen before whose read failed for good shows no line, and the later messages stay unread", async ({ page }) => {
  test.setTimeout(60_000);
  const { id, marks, write } = await unreadRoom(page, 2);
  await openAs(page, fixture.staff, roomPath(id));
  const badge = row(page, id).locator("[data-slot=room-unread]");
  await expect.poll(() => marks.length).toBe(1);
  await expect(badge).toHaveCount(0);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Messages" }).click();
  await write(25);
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("25 new");
  let failing = true;
  await failReads(page, `${ROOMS_API}/${id}`, () => failing);
  await rowLink(page, id).click();
  await expect(roomPane(page).locator("[data-slot=room-stale]")).toBeVisible({ timeout: 20_000 });
  await expect(stream(page).getByRole("article")).toHaveCount(2);
  await expect(stream(page).locator("[data-slot=unread-divider]")).toHaveCount(0);
  await expect(stream(page)).toHaveAttribute("data-at-end", "true");

  failing = false;
  await untilListRead(page, () => comeBack(page));
  await expect(stream(page).getByRole("article")).toHaveCount(27);
  await untilListRead(page, () => comeBack(page));
  await expect(badge).toContainText("25 new");
  expect(marks).toHaveLength(1);
});

test("a list that failed for good: the room opens, stays mounted over the next read, and marks nothing unseen", async ({ page }) => {
  test.setTimeout(60_000);
  const { id, marks } = await unreadRoom(page, 25);
  let failing = true;
  await failReads(page, ROOMS_API, () => failing);
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), fixture.staff);
  await page.goto(roomPath(id));
  await expect(page.locator("[data-room-list-state=error]")).toBeVisible({ timeout: 20_000 });
  await expectRoomOpen(page);
  await stream(page).evaluate((element) => element.setAttribute("data-same", "yes"));
  await field(page).focus();

  failing = false;
  const held = await holdNextRequest(page, ROOMS_API);
  const room = answerOf(page, messagesApi(id), 200);
  await comeBack(page);
  await held.arrived;
  await shown(page, room);
  await expect(page.locator("[data-same=yes]")).toHaveCount(1);
  const list = answerOf(page, ROOMS_API, 200);
  await held.release();
  await shown(page, list);
  await expect(page.locator("[data-same=yes]")).toHaveCount(1);
  await expect(field(page)).toBeFocused();
  // It opened at the end without a line, so the 25 are still unread.
  await expect(row(page, id).locator("[data-slot=room-unread]")).toContainText("25 new");
  expect(marks).toEqual([]);
});

test("a reply in a followed thread is named as a reply, and reading the room leaves it", async ({ page }) => {
  const { id } = await withApi(fixture.news.lead, (api) =>
    openRoom(api, { kind: "team", teamId: fixture.news.team.id, name: `Questions ${shortId()}` }),
  );
  const root = await withApi(fixture.staff, (api) => post(api, id, "Who has the logo?"));
  await withApi(fixture.news.lead, (api) => post(api, id, "It is in the files.", root));
  await openAs(page, fixture.staff, roomPath(id));
  await expectRoomOpen(page);
  await expect(stream(page)).toHaveAttribute("data-at-end", "true");
  await untilListRead(page, () => comeBack(page));
  await expect(row(page, id).locator("[data-slot=room-unread] [aria-hidden]")).toHaveText("1 new reply");
});

test("a refused read mark clears the room", async ({ page }) => {
  const { roomId, leave } = await ownerRoom();
  await withApi(OWNER_PERSONA, (api) => post(api, roomId, "Second note."));
  await openAs(page, OWNER_PERSONA, MESSAGES_PAGE);
  await rowLink(page, roomId).click();
  await expectRoomOpen(page);
  // The Worker cannot lose the access between its own two answers, so this refusal is made here.
  await page.route((url) => url.pathname === ROOMS_API, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { id: string; unread: unknown }[] };
    for (const item of body.items) if (item.id === roomId) item.unread = { messages: 1, replies: 0 };
    await leave();
    return route.fulfill({ response, json: body });
  }, { times: 1 });
  const refused = page.waitForResponse((response) => new URL(response.url()).pathname === `${ROOMS_API}/${roomId}/read`);
  // The refresh of the room itself fails, so only the mark can tell.
  await page.route((url) => url.pathname === `${ROOMS_API}/${roomId}`, (route) =>
    route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")),
  );
  await comeBack(page);
  expect((await shown(page, refused)).status()).toBe(403);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("main")).not.toContainText("Second note.");
  expect(await oversightReads([roomId])).toBe(0);
});

test("a failed refresh and a lost connection are said, and the room is read again before Send works", async ({ page }) => {
  test.setTimeout(60_000);
  await openAs(page, fixture.staff, roomPath(fixture.handoff.id));
  await expectRoomOpen(page);
  await field(page).fill("Written on the train");
  let failing = true;
  await page.route(
    (url) => url.pathname.startsWith(ROOMS_API) && !url.pathname.endsWith("/capabilities"),
    (route) => (failing ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.continue()),
  );
  await comeBack(page);
  await expect(page.locator("[data-slot=room-stale]")).toContainText("Could not refresh.", { timeout: 20_000 });
  await expect(page.locator("[data-slot=list-stale]")).toContainText("Could not refresh.");
  await expect(stream(page).getByRole("article").first()).toBeVisible();
  failing = false;

  await page.context().setOffline(true);
  await expect(page.locator("[data-slot=connection]")).toContainText("You are offline.");
  await expect(sendButton(page)).toBeDisabled();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("Written on the train");
  const held = await holdNextRequest(page, `${ROOMS_API}/${fixture.handoff.id}`);
  await page.context().setOffline(false);
  await held.arrived;
  await expect(page.locator("[data-slot=connection]")).toContainText("Loading new messages…");
  await expect(sendButton(page)).toBeDisabled();
  await held.release();
  await expect(page.locator("[data-slot=connection]")).toHaveCount(0);
  await expect(page.locator("[data-slot=room-stale]")).toHaveCount(0);
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();
  await expect(stream(page).getByText("Written on the train")).toHaveCount(1);
});

test("UI gate and evidence at 390, 1366 and 1536 px", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  await readUntil(fixture.director, fixture.directorId, fixture.review.id, 3);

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

  await openAs(page, fixture.director, MESSAGES_PAGE);
  await expect(row(page, fixture.long.id)).toBeVisible();
  await snapshot("list", [TABS.width, DESKTOP.width]);

  await rowLink(page, fixture.review.id).click();
  await expectRoomOpen(page);
  await expect(field(page)).toBeVisible();
  for (const viewport of GATE_VIEWPORTS) {
    // The disclosure is whole on every width, and the messages keep most of the pane.
    await page.setViewportSize(viewport);
    await expectWholeDisclosure(page);
    // Header, dividers and composer end at one line.
    const rightEdges = [];
    for (const part of [roomPane(page).getByRole("button", { name: /people$/ }), page.locator("[data-slot=unread-divider]"), sendButton(page)]) {
      const box = (await part.boundingBox())!;
      rightEdges.push(box.x + box.width);
    }
    expect(Math.max(...rightEdges) - Math.min(...rightEdges), `${viewport.width}`).toBeLessThanOrEqual(1);
    expect((await stream(page).boundingBox())!.height, `${viewport.width}`).toBeGreaterThan(viewport.height * 0.35);
  }
  await snapshot("room", [TABS.width, WIDE.width]);

  await rowLink(page, fixture.long.id).click();
  await expect(roomPane(page)).toContainText("A link without a break");
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await expectWholeDisclosure(page);
  }
  await snapshot("long-names", [TABS.width]);

  await rowLink(page, fixture.archived.id).click();
  await expect(page.locator("[data-slot=no-post]")).toBeVisible();
  await snapshot("archived");

  await rowLink(page, fixture.handoff.id).click();
  await expectRoomOpen(page);
  await page.route(
    (url) => url.pathname === messagesApi(fixture.handoff.id),
    (route) => (route.request().method() === "POST" ? route.abort("connectionreset") : route.continue()),
  );
  await field(page).fill("The files are in the shared folder.");
  await page.keyboard.press("Enter");
  await field(page).fill("One more note for tomorrow");
  await expect(outbox(page)).toHaveAttribute("data-status", "unknown");
  await snapshot("not-confirmed", [TABS.width]);

  await page.getByRole("button", { name: "New channel" }).click();
  const dialog = page.getByRole("dialog", { name: "New team channel" });
  await dialog.getByRole("textbox", { name: "Channel name" }).fill("Brand photos");
  await snapshot("new-channel", [TABS.width]);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Edit" }).click();
  await expect(field(page)).toHaveValue("The files are in the shared folder.\n\nOne more note for tomorrow");
  await field(page).fill("");

  await signIn(page.context(), OWNER_PERSONA);
  await page.goto(roomPath(fixture.review.id));
  await expect(page.locator("[data-slot=no-post]")).toBeVisible();
  await expect(row(page, fixture.review.id)).toBeVisible();
  await snapshot("oversight", [DESKTOP.width]);

  await page.goto(roomPath("no-such-room"));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await snapshot("not-available");
  // Chrome logs the aborted sends.
  expect(errors.filter((error) => !error.includes("ERR_CONNECTION_RESET"))).toEqual([]);
});
