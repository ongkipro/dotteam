import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { createInvitedMember, OWNER_PERSONA, type Persona } from "./helpers/session-personas";
import { directoryRow, openMemberAction, openMembersPage, shortId } from "./member-admin-fixture";
import {
  createMessagesFixture,
  DESKTOP,
  mention,
  MESSAGES_PAGE,
  openRoom,
  post,
  readUntil,
  ROOMS_API,
  signIn,
  withApi,
  type MessagesFixture,
} from "./messages-fixture";
import { readTodayCheckin } from "./my-work-fixture";

// REPAIR-OFFLINE-COMMANDS: a command without a network fails at once and is
// never sent later by itself; the person sends it again, as the same request.
// Sending a message has its own rule (`messages-shell`, `hybrid-continuity`).

let fixture: MessagesFixture;

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  fixture = await createMessagesFixture();
});

test.afterEach(async ({ page }) => {
  await page.context().setOffline(false);
});

async function openAs(page: Page, persona: Persona, appPath: string): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await signIn(page.context(), persona);
  await page.goto(appPath);
}

interface Sent {
  key: string | undefined;
  body: unknown;
}

/** Every command the page sends to `pathname`. */
function commandsTo(page: Page, method: string, pathname: string): Sent[] {
  const sent: Sent[] = [];
  page.on("request", (request) => {
    if (request.method() !== method || new URL(request.url()).pathname !== pathname) return;
    sent.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() });
  });
  return sent;
}

/**
 * The network is back and the page read something again. TanStack Query sends
 * what had waited before it reads again (`QueryClient.mount`), so a command
 * held back would have been seen. It is no barrier for a read that some other code starts.
 */
async function backOnline(page: Page): Promise<void> {
  const read = page.waitForResponse((response) => response.request().method() === "GET" && response.url().startsWith(`${E2E_ORIGIN}/api/v1/`));
  await page.context().setOffline(false);
  await read;
}

/** Submits without a network, sees why it failed, and sends the same request once the network is back. */
async function failThenRetry(
  page: Page,
  form: { scope: Locator; button: string; field: Locator; failure: string; sent: Sent[]; method: string; pathname: string },
): Promise<void> {
  const { scope, field, sent, method, pathname } = form;
  const button = scope.getByRole("button", { name: form.button, exact: true });
  const typed = await field.inputValue();
  expect(typed).not.toBe("");
  await page.context().setOffline(true);
  await button.click();
  await expect(scope).toContainText(form.failure);
  await expect(field).toHaveValue(typed);
  await expect(field).toBeEnabled();
  await expect(button).toBeEnabled();
  expect(sent).toHaveLength(1);
  await backOnline(page);
  expect(sent).toHaveLength(1);
  const answer = page.waitForResponse(
    (response) => response.request().method() === method && new URL(response.url()).pathname === pathname,
  );
  await button.click();
  expect((await answer).ok()).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[0]!.key).toBeTruthy();
  expect(sent[1]).toEqual(sent[0]);
}

const newTaskButton = (page: Page) =>
  page.locator("main[data-route-id='/app/projects/$projectId/tasks']").getByRole("button", { name: "New task" });

async function tasksNamed(title: string): Promise<number> {
  return withApi(fixture.director, async (api) => {
    const response = await api.get(`/api/v1/projects/${fixture.project.id}/tasks?q=${encodeURIComponent(title)}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: unknown[] }).items.length;
  });
}

test("a new task fails at once, keeps its text and is stored once by the retry", async ({ page }) => {
  await openAs(page, fixture.staff, `/app/projects/${fixture.project.id}/tasks`);
  await newTaskButton(page).click();
  const dialog = page.locator("[data-create-task]");
  const title = `Offline task ${shortId()}`;
  await dialog.getByLabel("Title").fill(title);
  const pathname = `/api/v1/projects/${fixture.project.id}/tasks`;
  await failThenRetry(page, {
    scope: dialog,
    button: "Create task",
    field: dialog.getByLabel("Title"),
    failure: "Your entries are kept.",
    sent: commandsTo(page, "POST", pathname),
    method: "POST",
    pathname,
  });
  await expect(dialog).toBeHidden();
  expect(await tasksNamed(title)).toBe(1);
});

test("a new task that failed can be closed, keeps its text and is not sent when the network is back", async ({ page }) => {
  await openAs(page, fixture.staff, `/app/projects/${fixture.project.id}/tasks`);
  await newTaskButton(page).click();
  const dialog = page.locator("[data-create-task]");
  const title = `Left offline ${shortId()}`;
  await dialog.getByLabel("Title").fill(title);
  const sent = commandsTo(page, "POST", `/api/v1/projects/${fixture.project.id}/tasks`);
  await page.context().setOffline(true);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(dialog).toContainText("Your entries are kept.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await backOnline(page);
  expect(sent).toHaveLength(1);
  expect(await tasksNamed(title)).toBe(0);
  await newTaskButton(page).click();
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
});

test("a new project fails at once and is created by the retry", async ({ page }) => {
  await openAs(page, fixture.director, "/app/projects");
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "Name" });
  await expect(dialog.getByRole("checkbox", { name: fixture.team.name })).toBeChecked();
  await name.fill(`Offline project ${shortId()}`);
  await failThenRetry(page, {
    scope: dialog,
    button: "Create project",
    field: name,
    failure: "Your entries are kept.",
    sent: commandsTo(page, "POST", "/api/v1/projects"),
    method: "POST",
    pathname: "/api/v1/projects",
  });
  await page.waitForURL(/\/app\/projects\/[^/?]+$/);
});

test("a new team in the settings fails at once and is created by the retry", async ({ page }) => {
  await openAs(page, OWNER_PERSONA, "/app/settings/teams");
  await page.getByRole("button", { name: "Create team" }).click();
  const dialog = page.getByRole("dialog", { name: "Create team" });
  const name = dialog.getByRole("textbox", { name: "Team name" });
  await name.fill(`Offline team ${shortId()}`);
  await failThenRetry(page, {
    scope: dialog,
    button: "Create team",
    field: name,
    failure: "The change was not saved. Check your connection, then try again.",
    sent: commandsTo(page, "POST", "/api/v1/teams"),
    method: "POST",
    pathname: "/api/v1/teams",
  });
  await expect(dialog).toHaveCount(0);
});

test("a suspension that was canceled without a network never happens", async ({ page }) => {
  const member = await createInvitedMember("staff");
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  await openMemberAction(page, member.name, "Suspend");
  const dialog = page.getByRole("dialog", { name: `Suspend ${member.name}` });
  const reason = dialog.getByRole("textbox", { name: "Reason" });
  await reason.fill("Synthetic reason.");
  const { id } = await withApi(OWNER_PERSONA, (owner) => directoryRow(owner, member.email));
  const sent = commandsTo(page, "POST", `/api/v1/members/${id}/suspend`);
  await page.context().setOffline(true);
  await dialog.getByRole("button", { name: "Suspend member" }).click();
  await expect(dialog).toContainText("The change was not saved. Check your connection, then try again.");
  await expect(reason).toHaveValue("Synthetic reason.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await backOnline(page);
  expect(sent).toHaveLength(1);
  expect((await withApi(OWNER_PERSONA, (owner) => directoryRow(owner, member.email))).status).toBe("active");
});

test("a daily check-in fails at once, keeps its note and is stored once by the retry", async ({ page }) => {
  await openAs(page, fixture.staff, "/app/work");
  const card = page.locator("[data-slot=daily-checkin]");
  await expect(card).toHaveAttribute("data-checkin-state", "open");
  const toggle = card.locator("[data-slot=checkin-toggle]");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  const note = card.getByLabel("Note (optional)");
  await note.fill("Written without a network.");
  await failThenRetry(page, {
    scope: card,
    button: "Submit check-in",
    field: note,
    failure: "Your note is kept: choose Submit check-in to try again.",
    sent: commandsTo(page, "PUT", "/api/v1/checkins/today"),
    method: "PUT",
    pathname: "/api/v1/checkins/today",
  });
  await expect(card).toHaveAttribute("data-checkin-state", "submitted");
  const { checkin } = await withApi(fixture.staff, readTodayCheckin);
  expect(checkin).toMatchObject({ version: 1, note: "Written without a network." });
});

test("Mark read fails at once; an item opened without a network is marked when it is back", async ({ page }) => {
  await withApi(fixture.director, (api) => mention(api, fixture.handoff.id, "Please read this.", fixture.staffId));
  // The room first, so its code is there without a network.
  await openAs(page, fixture.staff, `${MESSAGES_PAGE}/${fixture.review.id}`);
  await expect(page.locator("section[data-room-state]")).toHaveAttribute("data-room-state", "open");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await page.getByRole("tab", { name: /^Updates/ }).click();
  const item = page.locator("[data-inbox-item-id][data-kind=message_mentioned]").first();
  const pathname = `/api/v1/inbox/${await item.getAttribute("data-inbox-item-id")}/read`;
  const sent = commandsTo(page, "POST", pathname);
  await page.context().setOffline(true);
  await item.getByRole("button", { name: /^Mark read/ }).click();
  await expect(item.getByRole("alert")).toHaveText("This item could not be marked read. Try again.");
  expect(sent).toHaveLength(1);
  await item.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`${MESSAGES_PAGE}/${fixture.handoff.id}`));
  expect(sent).toHaveLength(1);
  const marked = page.waitForResponse((response) => new URL(response.url()).pathname === pathname);
  await page.context().setOffline(false);
  expect((await marked).status()).toBe(200);
  expect(sent).toHaveLength(2);
});

test("messages read without a network count as read once it is back, also after the room was left", async ({ page }) => {
  await readUntil(fixture.colleague, fixture.colleagueId, fixture.review.id, 20);
  await openAs(page, fixture.colleague, `${MESSAGES_PAGE}/${fixture.review.id}`);
  const stream = page.locator("[data-slot=message-stream]");
  await expect(stream.locator("[data-slot=unread-divider]")).toBeInViewport();
  await expect(stream).toHaveAttribute("data-at-end", "false");
  // The code of the Inbox is loaded before the network goes.
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await page.goBack();
  await expect(stream.locator("[data-slot=unread-divider]")).toBeInViewport();
  const pathname = `${ROOMS_API}/${fixture.review.id}/read`;
  const sent = commandsTo(page, "POST", pathname);
  await page.context().setOffline(true);
  await stream.evaluate((region) => region.scrollTo({ top: region.scrollHeight }));
  await expect(stream).toHaveAttribute("data-at-end", "true");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  expect(sent).toEqual([]);
  const marked = page.waitForResponse((response) => new URL(response.url()).pathname === pathname);
  await page.context().setOffline(false);
  expect((await marked).status()).toBe(200);
  expect(sent).toHaveLength(1);
});

test("Show earlier messages fails at once without a network and is asked again only by the person", async ({ page }) => {
  await openAs(page, fixture.colleague, `${MESSAGES_PAGE}/${fixture.review.id}`);
  const stream = page.locator("[data-slot=message-stream]");
  const button = stream.getByRole("button", { name: "Show earlier messages" });
  await expect(button).toBeVisible();
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("before=")) loads.push(request.url());
  });
  await page.context().setOffline(true);
  await button.click();
  await expect(stream.getByRole("alert")).toHaveText("Earlier messages could not be loaded. Try again.");
  await expect(button).toHaveAttribute("aria-disabled", "false");
  await backOnline(page);
  expect(loads).toEqual([]);
  await button.click();
  await expect(button).toHaveCount(0);
  await expect(stream.getByRole("alert")).toHaveCount(0);
  expect(loads).toHaveLength(1);
});

/**
 * Holds the read `isRead` matches until the page believes that the network is
 * gone, then lets its answer through: what follows from it starts offline. Only
 * the event is sent, a real cut would lose the answer as well.
 */
async function answeredOffline(page: Page, isRead: (url: URL) => boolean, open: () => Promise<void>): Promise<void> {
  let arrived!: () => void;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (arrived = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    isRead,
    async (route) => {
      arrived();
      await released;
      await route.continue();
    },
    { times: 1 },
  );
  await open();
  await held;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  release();
}

test("a linked message that needs earlier messages goes on by itself when the network is back", async ({ page }) => {
  const pathname = `${ROOMS_API}/${fixture.review.id}/messages`;
  const oldest = await withApi(fixture.colleague, async (api) => {
    const response = await api.get(`${pathname}?limit=50`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: { id: string }[] }).items[0]!.id;
  });
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("before=")) loads.push(request.url());
  });
  await answeredOffline(
    page,
    (url) => url.pathname === pathname && url.searchParams.has("around"),
    () => openAs(page, fixture.colleague, `${MESSAGES_PAGE}/${fixture.review.id}?at=${oldest}`),
  );
  await expect(page.locator("[data-slot=linked-message]")).toHaveAttribute("data-state", "failed");
  expect(loads).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(`[data-message-id="${oldest}"]`)).toBeVisible();
  await expect(page.locator("[data-slot=linked-message]")).toHaveCount(0);
});

test("a thread read without a network counts as read once it is back, also after it was left", async ({ page }) => {
  const { roomId, rootId } = await withApi(fixture.news.lead, async (lead) => {
    const room = await openRoom(lead, { kind: "team", teamId: fixture.news.team.id, name: `Offline ${shortId()}` });
    const root = await withApi(fixture.staff, (staff) => post(staff, room.id, "Which paper do we use?"));
    await post(lead, room.id, "The matte one.", root);
    return { roomId: room.id, rootId: root };
  });
  const pathname = `/api/v1/messages/${rootId}/read`;
  const sent = commandsTo(page, "POST", pathname);
  await answeredOffline(
    page,
    (url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && url.searchParams.get("rootId") === rootId,
    () => openAs(page, fixture.staff, `${MESSAGES_PAGE}/${roomId}?thread=${rootId}`),
  );
  const thread = page.locator("[data-slot=thread-pane]");
  await expect(thread).toContainText("The matte one.");
  await expect(thread.locator("[data-slot=message-stream]")).toHaveAttribute("data-at-end", "true");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  expect(sent).toEqual([]);
  const marked = page.waitForResponse((response) => new URL(response.url()).pathname === pathname);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect((await marked).status()).toBe(200);
  expect(sent).toHaveLength(1);
});
