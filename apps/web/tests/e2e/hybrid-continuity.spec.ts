import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  MESSAGE_FRESHNESS_SECONDS,
  RETAINED_HISTORY_DISCLOSURE,
  type ConversationListItem,
  type MessageHistoryResponse,
  type MessageSearchResponse,
  type TaskAudienceResponse,
  type TaskSourceResponse,
} from "@dotteam/shared/contracts/conversations";
import { expect, test, type APIRequestContext, type APIResponse, type Browser, type Locator, type Page, type Request } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { createLink, openAnonymously, publish } from "./client-sharing-fixture";
import { E2E_STATE_PATH } from "./helpers/e2e-instance";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import { createInvitationUrl, newPersona, OWNER_PERSONA, revokeSessions, useSyntheticClientIp, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId, type FixtureTeam } from "./member-admin-fixture";
import {
  assignTask,
  comeBack,
  DESKTOP,
  GATE_VIEWPORTS,
  invite,
  mention,
  mentionOnTask,
  openRoom,
  post,
  recordApi,
  removeFromTeam,
  ROOMS_API,
  signIn,
  storedSavers,
  storedTasksOf,
  storedTexts,
  TABS,
  untilListRead,
  withApi,
} from "./messages-fixture";
import { changeLifecycle } from "./public-journey-fixture";
import { addUrlEvidence, readTask, transitionTask, wibToday } from "./task-detail-fixture";

// TASK-121 (AC-29): one story over the enabled workspace journeys, with several
// people on the real Worker and no mocked answer except one lost one. The specs
// of each feature prove its states in depth; this one proves that the parts
// carry one record from room to task, Inbox, update, client page and back, and
// that lost access closes all of them. `docs/evidence/task-121/summary.md`
// lists the 18 journeys. The rollback is in `hybrid-continuity-rollback`.
// `gate:hybrid-continuity` gates the snapshots.

const GATE_GROUP = "hybrid-continuity";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.HYBRID_CONTINUITY_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;
/** Half of 1366 x 768 at twice the density: the layout of 200% browser zoom. */
const ZOOMED = { width: 683, height: 384 } as const;
const TABLET = { width: 768, height: 1024 } as const;

// A letter first: the router reads a page address like `?q=11865525` (all digits, or `1e5…`) as a number and the search drops it.
const TOKEN = `t${shortId()}`;
/** In one message each, so a text that shows elsewhere was copied. */
const ROOT_TEXT = `The harbor banner ${TOKEN} loses its last line on small phones.`;
const REPLY_TEXT = `I can take the banner ${TOKEN} today.`;
const DECISION_SOURCE = `Shall we keep the blue cover ${TOKEN} for the launch?`;
const DECISION = `Decision ${TOKEN}: the cover for the launch is settled.`;
const TASK_TITLE = `Repair the header ${TOKEN}`;
const CHANNEL = `Studio ${TOKEN} with a name long enough to need a second line on every small phone`;

interface Story {
  team: FixtureTeam;
  press: FixtureTeam;
  lead: Persona;
  leadId: string;
  sari: Persona;
  sariId: string;
  bima: Persona;
  bimaId: string;
  /** In the other team only. */
  outsider: Persona;
  /** In both teams, and leaves the first. */
  leaver: Persona;
  leaverId: string;
  project: { id: string; name: string };
  roomId: string;
  discussionId: string;
  rootId: string;
  replyId: string;
  taskId: string;
}

let story: Story;

// Each test continues the one before it.
test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  story = await withApi(OWNER_PERSONA, async (owner) => {
    const lead = await invite(owner, "director", "Dewi Director");
    const sari = await invite(owner, "staff", "Sari Staff");
    const bima = await invite(owner, "staff", "Bima Builder");
    const outsider = await invite(owner, "staff", "Oki Outsider");
    const leaver = await invite(owner, "staff", "Lukas Leaver");
    const ids = await Promise.all([lead, sari, bima, outsider, leaver].map((persona) => withApi(persona, userIdOf)));
    const [leadId, sariId, bimaId, outsiderId, leaverId] = ids as [string, string, string, string, string];
    let team = await createTeam(owner, `Harbor ${TOKEN}`);
    for (const id of [leadId, sariId, bimaId, leaverId]) team = await addTeamMember(owner, team, id);
    let press = await createTeam(owner, `Press ${TOKEN}`);
    for (const id of [leadId, outsiderId, leaverId]) press = await addTeamMember(owner, press, id);
    const project = await createProject(owner, { name: `Harbor launch ${TOKEN}`, teamIds: [team.id, press.id], ownerUserId: leadId });
    await changeLifecycle(owner, project.id, "start");
    return withApi(lead, async (leadApi) => {
      const room = await openRoom(leadApi, { kind: "team", teamId: team.id, name: CHANNEL });
      const discussion = await openRoom(leadApi, { kind: "project", projectId: project.id });
      const rootId = await withApi(bima, (api) => post(api, room.id, ROOT_TEXT));
      await post(leadApi, discussion.id, "Welcome to the discussion of this project.");
      const { id, name } = project;
      return {
        team, press, lead, leadId, sari, sariId, bima, bimaId, outsider, leaver, leaverId,
        project: { id, name }, roomId: room.id, discussionId: discussion.id, rootId, replyId: "", taskId: "",
      };
    });
  });
});

// ------------------------------------------------------------------- helpers

const roomPath = (id: string, search = "") => `/app/messages/${id}${search}`;
const main = (page: Page): Locator => page.locator("main");
const roomPane = (page: Page): Locator => page.locator("section[data-room-state]");
const threadPane = (page: Page): Locator => page.locator("[data-slot=thread-pane]");
const messageIn = (scope: Locator, id: string): Locator => scope.locator(`[data-message-id="${id}"]`);
const roomField = (page: Page): Locator => page.getByRole("textbox", { name: /^Message / });
const replyField = (page: Page): Locator => threadPane(page).getByRole("textbox", { name: /^Reply to / });
const listRow = (page: Page, id: string): Locator => page.locator(`[data-room-id="${id}"]`);
const chipsOf = (message: Locator): Locator => message.locator("[data-slot=message-task]");
const inboxRow = (page: Page, messageId: string): Locator => page.locator(`[data-slot=inbox-item] a[href*="at=${messageId}"]`);
const savedRow = (page: Page, id: string): Locator => page.locator(`[data-saved-message="${id}"]`);
const hit = (page: Page, id: string): Locator => page.locator(`[data-search-result=message][data-result-id="${id}"]`);
const palette = (page: Page): Locator => page.getByRole("dialog", { name: "Shortcuts" });
/** The page's own answer to whether a task comes from a message: wait for it before saying that none shows. */
const sourceAnswer = (page: Page, taskId: string) =>
  page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/tasks/${taskId}/source` && response.request().method() === "GET");
const isRoomList = (request: Request) => request.method() === "GET" && new URL(request.url()).pathname === ROOMS_API;
/** Reads of the room list still on their way, per page; `openAs` starts the count. */
const roomReads = new WeakMap<Page, Set<Request>>();
function countRoomReads(page: Page): void {
  if (roomReads.has(page)) return;
  const open = new Set<Request>();
  roomReads.set(page, open);
  page.on("request", (request) => void (isRoomList(request) && open.add(request)));
  page.on("requestfinished", (request) => void open.delete(request));
  page.on("requestfailed", (request) => void open.delete(request));
}
/**
 * Opens the palette and returns the status of its own read of the rooms for this opening
 * (`useOwnRead`), which its recent items are checked against. No read of the list may be on
 * its way before, so the request sent after Control+k is the palette's and no earlier one.
 */
async function openPalette(page: Page): Promise<number | undefined> {
  await expect.poll(() => roomReads.get(page)?.size, { message: "room list reads on their way" }).toBe(0);
  const request = page.waitForRequest(isRoomList);
  await page.keyboard.press("Control+k");
  await expect(palette(page)).toBeVisible();
  return (await (await request).response())?.status();
}
const detail = (page: Page): Locator => page.locator("[data-task-detail=page]");
const statusOf = (page: Page): Locator =>
  detail(page).locator("[data-task-fields] > div").filter({ has: page.locator('dt:text-is("Status")') }).locator("dd");
const taskAction = (page: Page, name: string): Locator =>
  detail(page).getByRole("group", { name: "Task actions" }).getByRole("button", { name, exact: true });
const search = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  countRoomReads(page);
  await page.context().clearCookies();
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** A second person, or the same one at another device, with a page of their own. */
async function anotherPage(browser: Browser, persona: Persona, appPath: string, options: { viewport?: { width: number; height: number }; hasTouch?: boolean } = {}) {
  const context = await browser.newContext({ hasTouch: options.hasTouch ?? false });
  const page = await context.newPage();
  await openAs(page, persona, appPath, options.viewport);
  return { page, close: () => context.close() };
}

async function chooseAction(page: Page, message: Locator, name: string): Promise<void> {
  await message.hover();
  await message.getByRole("button", { name: /^Actions for the message/ }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function read<T>(api: APIRequestContext, url: string): Promise<T> {
  const response = await api.get(url);
  expect(response.status(), `${url}: ${await response.text()}`).toBe(200);
  return (await response.json()) as T;
}

/** An answer without its request id: what tells two refusals apart. */
async function refusal(response: APIResponse) {
  const { requestId, ...body } = (await response.json()) as { requestId: string };
  expect(requestId).toBeTruthy();
  return { status: response.status(), type: response.headers()["content-type"], cache: response.headers()["cache-control"], body };
}

const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Writes rows that no route can write: a direct message room. Every value is an id of this fixture. */
async function storeDirectRoom(first: string, second: string, text: string): Promise<{ roomId: string; messageId: string }> {
  const [roomId, messageId] = [randomUUID(), randomUUID()];
  const [low, high] = [first, second].sort() as [string, string];
  for (const id of [low, high]) expect(id).toMatch(/^[A-Za-z0-9._-]+$/);
  expect(text).toMatch(/^[\w ]+$/);
  await promisify(execFile)(
    process.execPath,
    [
      path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js"), "d1", "execute", "DB", "--local", "--persist-to",
      path.join(WEB_ROOT, E2E_STATE_PATH), "--command",
      `INSERT INTO conversation (id, kind, dm_first_user_id, dm_second_user_id, created_by_user_id) VALUES ('${roomId}', 'dm', '${low}', '${high}', '${low}');
       INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized) VALUES ('${messageId}', '${roomId}', 1, '${low}', '${text}', '${text.toLowerCase()}')`,
    ],
    { cwd: WEB_ROOT },
  );
  return { roomId, messageId };
}

/** Every row of every table, straight from the file. A session may note its last use, so sessions are left out. */
function storedRows(): Record<string, string[]> {
  const dir = path.join(WEB_ROOT, E2E_STATE_PATH, "v3", "d1", "miniflare-D1DatabaseObject");
  const files = readdirSync(dir).filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  expect(files).toHaveLength(1);
  const db = new DatabaseSync(path.join(dir, files[0]!), { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'session' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all();
    return Object.fromEntries(
      tables.map(({ name }) => [name as string, db.prepare(`SELECT * FROM "${name as string}"`).all().map((row) => JSON.stringify(row)).sort()]),
    );
  } finally {
    db.close();
  }
}

async function expectNoOverflow(page: Page, name: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} scrolls sideways`).toBeLessThanOrEqual(0);
}

// ------------------------------------------------------------------- journeys

test("01, 03: an invited person starts empty, joins the team, reads its history and answers in the thread", async ({ page, browser }) => {
  const errors = collectUnexpectedPageErrors(page);
  const persona = { ...newPersona("staff"), name: "Nina Newcomer" };
  const acceptUrl = await withApi(OWNER_PERSONA, (owner) => createInvitationUrl(owner, { email: persona.email, role: "staff" }));
  await page.setViewportSize(TABS);
  await useSyntheticClientIp(page.context());
  await page.goto(acceptUrl);
  await page.getByLabel("Name").fill(persona.name);
  await page.getByLabel("Password").fill(persona.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("link", { name: "Continue to sign in" }).click();
  await page.getByLabel("Email").fill(persona.email);
  await page.getByLabel("Password").fill(persona.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/app"));

  // Nothing is assigned yet, and nothing of others shows.
  await page.goto("/app/messages");
  await expect(main(page)).toContainText("Ask your team lead for access to a channel.");
  await expect(page.locator("[data-room-id]")).toHaveCount(0);
  await expect(main(page)).not.toContainText(TOKEN);

  const personId = await withApi(persona, userIdOf);
  story.team = await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, story.team, personId));
  await comeBack(page);
  await listRow(page, story.roomId).getByRole("link").click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  // What was written before is there, and the header says why.
  await expect(messageIn(roomPane(page), story.rootId)).toContainText(ROOT_TEXT);
  await expect(roomPane(page).locator("[data-slot=retained-history]")).toHaveText(RETAINED_HISTORY_DISCLOSURE);

  // Someone else has the room open and does nothing: the reply count reaches them over HTTP in time.
  const other = await anotherPage(browser, story.lead, roomPath(story.roomId));
  await expect(messageIn(roomPane(other.page), story.rootId)).toBeVisible();
  await chooseAction(page, messageIn(roomPane(page), story.rootId), "Reply in thread");
  await expect(replyField(page)).toBeVisible();
  await replyField(page).fill(`Hello, I am new here ${TOKEN}.`);
  await threadPane(page).getByRole("button", { name: /^(Send|Reply)$/ }).click();
  await expect(threadPane(page).getByText(`Hello, I am new here ${TOKEN}.`)).toHaveCount(1);
  await expect(messageIn(roomPane(other.page), story.rootId).getByRole("link", { name: "1 reply" })).toBeVisible({
    timeout: MESSAGE_FRESHNESS_SECONDS * 1000,
  });
  await other.close();
  // Under its root, and in no other room.
  const { items } = await withApi(story.sari, (api) => read<MessageHistoryResponse>(api, `${ROOMS_API}/${story.roomId}/messages?rootId=${story.rootId}`));
  expect(items.map(({ text }) => text)).toEqual([`Hello, I am new here ${TOKEN}.`]);
  expect((await storedTexts(story.discussionId)).filter((text) => text.includes("I am new"))).toEqual([]);
  expect(errors).toEqual([]);
});

test("05, 16: from the alert to the reply and back; the phone of the same person knows what was read", async ({ page, browser }) => {
  const errors = collectUnexpectedPageErrors(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Sari follows the thread and is mentioned in it: still one alert.
  await withApi(story.sari, (api) => post(api, story.roomId, "I follow this one.", story.rootId));
  story.replyId = await withApi(story.bima, async (api) => {
    const response = await api.post(`${ROOMS_API}/${story.roomId}/messages`, {
      headers: commandHeaders(),
      data: { text: REPLY_TEXT, rootId: story.rootId, mentionUserIds: [story.sariId] },
    });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { messageId: string }).messageId;
  });
  // An action that has nothing to do with it stays open.
  const other = await withApi(story.lead, (api) => assignTask(api, story.project.id, `Sort the photos ${TOKEN}`, story.sariId));
  await withApi(story.bima, (api) => mentionOnTask(api, other, story.sariId));

  await openAs(page, story.sari, "/app");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: /^Inbox/ }).click();
  await page.getByRole("tab", { name: /^Updates/ }).click();
  await expect(page.locator("[data-slot=inbox-item]")).toHaveCount(2);
  await page.getByRole("button", { name: "Messages", exact: true }).click();
  await expect(page.locator("[data-slot=inbox-item]")).toHaveCount(1);
  await expect(page.locator("[data-slot=inbox-item]")).toHaveAttribute("data-kind", "message_mentioned");
  await inboxRow(page, story.replyId).focus();
  await page.keyboard.press("Enter");
  await expect(messageIn(threadPane(page), story.replyId)).toBeFocused();
  await expect(messageIn(threadPane(page), story.replyId)).toContainText(REPLY_TEXT);
  await replyField(page).fill("Thank you, please do.");
  await page.keyboard.press("Enter");
  await expect(threadPane(page).getByText("Thank you, please do.")).toHaveCount(1);
  // The main stream is read too.
  await page.locator("[data-slot=return-link]").getByRole("link", { name: "Back to Inbox" }).click();
  expect(search(page)).toEqual({ tab: "updates", filter: "messages" });
  await expect(inboxRow(page, story.replyId)).toBeFocused();
  await withApi(story.sari, async (api) => {
    expect((await readTask(api, other)).status).toBe("backlog");
    const { items } = await read<{ items: { kind: string }[] }>(api, "/api/v1/inbox?tab=action");
    expect(items.filter(({ kind }) => kind === "task_assigned")).toHaveLength(1);
  });

  // An unsent text stays on this device.
  await page.goto(roomPath(story.roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  await roomField(page).fill("Not sent from the desk");
  await expect
    .poll(async () => {
      const { items } = await withApi(story.sari, (api) => read<{ items: ConversationListItem[] }>(api, ROOMS_API));
      return items.find(({ id }) => id === story.roomId)!.unread;
    })
    .toEqual({ messages: 0, replies: 0 });

  const phone = await anotherPage(browser, story.sari, "/app/messages", { viewport: TABS, hasTouch: true });
  const row = listRow(phone.page, story.roomId);
  await expect(row).toBeVisible();
  await expect(row.locator("[data-slot=room-unread]")).toHaveCount(0);
  await expect(listRow(phone.page, story.discussionId).locator("[data-slot=room-unread]")).toHaveCount(1);
  await row.getByRole("link").tap();
  await expect(roomField(phone.page)).toHaveValue("");
  const replies = messageIn(roomPane(phone.page), story.rootId).locator("[data-slot=message-replies]");
  expect((await replies.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
  await replies.tap();
  await expect(messageIn(threadPane(phone.page), story.replyId)).toContainText(REPLY_TEXT);
  await phone.page.reload();
  await expect(messageIn(threadPane(phone.page), story.replyId)).toBeVisible();
  await expectNoOverflow(phone.page, "thread on the phone");
  await phone.close();
  expect(errors).toEqual([]);
});

test("04, 09: the message becomes one task, which goes through evidence and review to Done", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, story.lead, roomPath(story.roomId));
  const message = messageIn(roomPane(page), story.rootId);
  await chooseAction(page, message, "Create task");
  const form = page.locator("[data-slot=create-task-dialog]");
  await form.getByRole("combobox", { name: "Project" }).click();
  await page.getByRole("option", { name: story.project.name, exact: true }).click();
  await expect(form.locator("[data-slot=task-audience]")).toContainText("people who see the project");
  await form.getByRole("textbox", { name: "Title" }).fill(TASK_TITLE);
  await form.getByRole("checkbox", { name: "I checked who will see this task." }).check();
  await form.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(form).toHaveAttribute("data-task-step", "created");
  await form.getByRole("link", { name: "Open task" }).click();
  await expect(detail(page)).toHaveAttribute("data-task-state", "ready");
  const [task, ...more] = await storedTasksOf(story.rootId);
  expect(more).toEqual([]);
  expect(task).toMatchObject({ title: TASK_TITLE, description: "" });
  story.taskId = task!.id;

  await taskAction(page, "Assign").click();
  const assign = page.getByRole("dialog", { name: "Assign task" });
  await assign.getByRole("combobox", { name: "New assignee" }).fill("Sari");
  await page.getByRole("option", { name: /^Sari Staff/ }).click();
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign).toHaveCount(0);
  await withApi(story.lead, (api) => transitionTask(api, story.taskId, "ready"));

  // The assignee finds it among their work, not among messages, and starts it there.
  await openAs(page, story.sari, "/app/work", TABS);
  const item = page.locator(`[data-slot=my-work-item][data-task-id="${story.taskId}"]`);
  await item.getByRole("button", { name: /^Start/ }).click();
  await expect(item.locator("[data-slot=task-status]")).toHaveText("In progress");
  await item.getByRole("link", { name: /^Open/ }).click();
  await expect(statusOf(page)).toHaveText("In progress");
  await expect(taskAction(page, "Submit for review")).toBeDisabled();
  await withApi(story.sari, (api) => addUrlEvidence(api, story.taskId, "Header on three phones"));
  await page.reload();
  await taskAction(page, "Submit for review").click();
  const submit = page.locator("[data-task-dialog='transition-in_review']");
  await submit.getByRole("button", { name: "Submit for review" }).click();
  await expect(statusOf(page)).toHaveText("In review");
  await expect(taskAction(page, "Accept")).toHaveCount(0);

  // The lead comes from the message, reviews, and finds the result at the message.
  await openAs(page, story.lead, roomPath(story.roomId));
  await expect(chipsOf(message)).toContainText("In review");
  await chipsOf(message).click();
  await taskAction(page, "Accept").click();
  await page.locator("[data-task-dialog='transition-done']").getByRole("button", { name: "Accept" }).click();
  await expect(statusOf(page)).toHaveText("Done");
  await detail(page).getByRole("link", { name: "Open source" }).click();
  await expect(message).toBeFocused();
  await expect(chipsOf(message)).toHaveCount(1);
  await expect(chipsOf(message)).toContainText("Done");

  // Someone who sees the project but not the room gets the task and nothing of the message.
  const outsiderSource = sourceAnswer(page, story.taskId);
  await openAs(page, story.outsider, `/app/tasks/${story.taskId}`);
  await expect(detail(page)).toHaveAttribute("data-task-state", "ready");
  await expect(main(page)).toContainText(TASK_TITLE);
  const answered = await outsiderSource;
  expect(answered.status()).toBe(200);
  expect(((await answered.json()) as TaskSourceResponse).source).toBeNull();
  await withApi(story.outsider, async (api) => {
    expect((await read<TaskSourceResponse>(api, `/api/v1/tasks/${story.taskId}/source`)).source).toBeNull();
  });
  await expect(page.locator("[data-task-source=linked]")).toHaveCount(0);
  await expect(main(page)).not.toContainText(ROOT_TEXT);
  await expect(main(page)).not.toContainText(CHANNEL);
  expect(errors).toEqual([]);
});

test("06: the discussion opens the same room from both sides, and only the posted decision becomes an update", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const sourceId = await withApi(story.bima, (api) => post(api, story.discussionId, DECISION_SOURCE));
  await openAs(page, story.lead, `/app/projects/${story.project.id}`);
  await page.getByRole("navigation", { name: "Project", exact: true }).getByRole("link", { name: "Discussion" }).click();
  await expect(page).toHaveURL((url) => url.pathname === roomPath(story.discussionId));
  const source = messageIn(roomPane(page), sourceId);
  await expect(source).toContainText(DECISION_SOURCE);
  const composer = page.locator("[data-slot=update-composer]");
  await chooseAction(page, source, "Record decision");
  await expect(composer.getByRole("textbox", { name: /^Summary/ })).toHaveValue("");
  await composer.getByRole("button", { name: "Close" }).click();
  await expect(source).toBeFocused();
  const updatesUrl = `/api/v1/projects/${story.project.id}/updates?status=posted`;
  const posted = () => withApi(story.lead, async (api) => (await read<{ items: { id: string; summary: string }[] }>(api, updatesUrl)).items);
  expect(await posted()).toEqual([]);
  await chooseAction(page, source, "Record decision");
  await composer.getByRole("textbox", { name: /^Summary/ }).fill(DECISION);
  await composer.getByRole("button", { name: "Post update" }).click();
  await expect(source).toBeFocused();
  const [update, ...more] = await posted();
  expect(more).toEqual([]);
  expect(update!.summary).toBe(DECISION);
  // The link of the room list leads to the same room.
  await page.goto("/app/messages");
  await listRow(page, story.discussionId).getByRole("link").click();
  await expect(source).toBeVisible();

  // The same update in both feeds, for a reader who is in the other team, without the words of the talk.
  for (const feed of [`/app/projects/${story.project.id}/updates`, "/app/updates"]) {
    await openAs(page, story.outsider, feed);
    await expect(page.locator(`[data-update-id="${update!.id}"]`), feed).toContainText(DECISION);
    await expect(main(page), feed).not.toContainText(DECISION_SOURCE);
  }
  expect(errors).toEqual([]);
});

test("02, 07, 08, 17, 18: work of a room is one obligation on every screen while it is blocked, handed over and reassigned", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const title = `Print the signs ${TOKEN}`;
  const sourceId = await withApi(story.bima, (api) => post(api, story.roomId, `The signs ${TOKEN} are not printed yet.`));
  const taskId = await withApi(story.lead, async (api) => {
    const { audienceRevision } = await read<TaskAudienceResponse>(api, `/api/v1/projects/${story.project.id}/task-audience?sourceMessageId=${sourceId}`);
    const response = await api.post(`/api/v1/projects/${story.project.id}/tasks`, {
      headers: commandHeaders(),
      data: { title, assigneeUserId: story.sariId, dueDate: wibToday(), sourceMessageId: sourceId, audienceRevision },
    });
    expect(response.status(), await response.text()).toBe(201);
    const { task } = (await response.json()) as { task: { id: string } };
    await transitionTask(api, task.id, "ready");
    return task.id;
  });
  await withApi(story.bima, (api) => mentionOnTask(api, taskId, story.sariId));
  await withApi(story.sari, (api) => transitionTask(api, taskId, "in_progress"));
  const blocker = await withApi(story.sari, async (api) => {
    const response = await api.post(`/api/v1/tasks/${taskId}/blockers`, {
      headers: commandHeaders(),
      data: { impact: "The printer has no paper.", nextAction: "Order paper.", followUpDate: wibToday(), ownerUserId: story.leadId },
    });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { blocker: { id: string; version: number } }).blocker;
  });

  // One row, although the assignment, the mention and the message all point at it.
  await openAs(page, story.sari, "/app");
  const next = page.locator("[data-overview-section=my-next-work]");
  await expect(next.locator(`[data-row-id="${taskId}"]`)).toHaveCount(1);
  await expect(page.locator("[data-overview-section=conversations] [data-row-id]")).toHaveCount(2);
  await next.locator(`[data-row-id="${taskId}"] [data-peek-trigger]`).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/tasks/${taskId}$`));
  await expect(page.locator("[data-task-source=linked]")).toContainText(CHANNEL);
  await page.goBack();
  await expect(next.locator(`[data-row-id="${taskId}"] [data-peek-trigger]`)).toBeFocused();

  // The named person has the blocker; reading the alert does not solve it, and solving it leaves the status.
  await withApi(story.lead, async (api) => {
    const inbox = await read<{ items: { id: string; task: { id: string } | null }[] }>(api, "/api/v1/inbox?tab=action");
    const alert = inbox.items.find((item) => item.task?.id === taskId)!;
    expect((await api.post(`/api/v1/inbox/${alert.id}/read`, { headers: commandHeaders() })).status()).toBe(200);
    const blocked = async () => (await read<{ task: { blocked: boolean; status: string } }>(api, `/api/v1/tasks/${taskId}`)).task;
    expect(await blocked()).toMatchObject({ blocked: true, status: "in_progress" });
    const resolved = await api.post(`/api/v1/blockers/${blocker.id}/resolve`, {
      headers: commandHeaders(),
      data: { expectedVersion: blocker.version, resolutionReason: "Paper arrived." },
    });
    expect(resolved.status(), await resolved.text()).toBe(200);
    expect(await blocked()).toMatchObject({ blocked: false, status: "in_progress" });
  });

  // The handover of the project moves custody only with the acknowledgment, and gives nobody the room.
  await withApi(story.lead, async (api) => {
    const command = async (url: string, data: unknown, status: number) => {
      const response = await api.post(url, { headers: commandHeaders(), data });
      expect(response.status(), await response.text()).toBe(status);
      return ((await response.json()) as { handover: { id: string; version: number; custodyTeam: { id: string } } }).handover;
    };
    const draft = await command(`/api/v1/projects/${story.project.id}/handovers`, {
      title: `Signs ${TOKEN}`, sendingTeamId: story.team.id, receivingTeamId: story.press.id, deliverables: "The print files.", acceptanceCriteria: "They print.", taskIds: [taskId],
    }, 201);
    const offered = await command(`/api/v1/handovers/${draft.id}/offer`, { expectedVersion: draft.version }, 200);
    expect(offered.custodyTeam.id).toBe(story.team.id);
    const refused = await withApi(story.outsider, (outsider) =>
      outsider.post(`/api/v1/handovers/${draft.id}/acknowledge`, { headers: commandHeaders(), data: { expectedVersion: offered.version } }),
    );
    expect(refused.status()).toBe(403);
    const taken = await command(`/api/v1/handovers/${draft.id}/acknowledge`, { expectedVersion: offered.version }, 200);
    expect(taken.custodyTeam.id).toBe(story.press.id);
    const again = await api.post(`/api/v1/handovers/${draft.id}/acknowledge`, { headers: commandHeaders(), data: { expectedVersion: offered.version } });
    expect(again.status()).toBe(409);
  });
  await withApi(story.outsider, async (api) => {
    expect((await read<TaskSourceResponse>(api, `/api/v1/tasks/${taskId}/source`)).source).toBeNull();
    expect((await api.get(`${ROOMS_API}/${story.roomId}`)).status()).toBe(404);
  });

  // The lead reassigns behind the count of the team; the queues follow and the source stays.
  await openAs(page, story.lead, `/app/teams/${story.team.id}`);
  const member = (id: string) => page.locator(`[data-slot=workload-member][data-user-id="${id}"]`);
  const open = (id: string) => member(id).locator("[data-count=openTaskCount]");
  await expect(open(story.bimaId)).toHaveText("0");
  const before = Number(await open(story.sariId).innerText());
  await member(story.sariId).getByRole("button").click();
  await page.locator(`[data-slot=workload-tasks] [data-task-id="${taskId}"]`).getByRole("link", { name: title }).click();
  await taskAction(page, "Reassign").click();
  const dialog = page.locator("[data-task-dialog=assign]");
  await dialog.getByRole("combobox", { name: "New assignee" }).fill("Bima");
  await dialog.getByRole("option", { name: "Bima Builder" }).click();
  await dialog.getByRole("button", { name: /^(Assign|Reassign)$/ }).click();
  await expect(dialog).toBeHidden();
  await page.goBack();
  await expect(open(story.bimaId)).toHaveText("1");
  await expect(open(story.sariId)).toHaveText(String(before - 1));
  await openAs(page, story.bima, "/app/work");
  await expect(page.locator(`[data-slot=my-work-item][data-task-id="${taskId}"]`)).toHaveCount(1);
  await page.goto(`/app/tasks/${taskId}`);
  await detail(page).getByRole("link", { name: "Open source" }).click();
  await expect(messageIn(roomPane(page), sourceId)).toBeFocused();
  expect(errors).toEqual([]);
});

test("10: the client page of the project says nothing of its rooms, and a revoked link is closed", async ({ browser }) => {
  await withApi(OWNER_PERSONA, async (owner) => {
    await publish(owner, story.project.id);
    const link = await createLink(owner, story.project.id, `Client ${TOKEN}`);
    const url = new URL(link.path, E2E_ORIGIN).href;
    const answer = await openAnonymously(browser, url);
    expect(answer.status).toBe(200);
    expect(answer.text).toContain("Synthetic launch");
    const context = await browser.newContext();
    const sent = await context.request.get(url);
    expect(sent.status()).toBe(200);
    const raw = await sent.text();
    expect(raw).toContain("Synthetic launch");
    for (const secret of [ROOT_TEXT, REPLY_TEXT, DECISION_SOURCE, DECISION, CHANNEL, TASK_TITLE, story.roomId, story.discussionId, story.rootId]) {
      expect(answer.text.includes(secret), `the rendered client page shows ${secret}`).toBe(false);
      expect(raw.includes(secret), `the client page was sent with ${secret}`).toBe(false);
    }
    const revoked = await owner.post(`/api/v1/projects/${story.project.id}/share-links/${link.id}/revoke`, {
      headers: commandHeaders(),
      data: { expectedVersion: 1 },
    });
    expect(revoked.status(), await revoked.text()).toBe(200);
    expect((await context.request.get(url)).status()).toBe(404);
    await context.close();
  });
});

test("11, 12: palette, search, room and Saved lead to one message and back", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, story.sari, "/app/updates");
  const calls = recordApi(page);
  await page.keyboard.press("Control+k");
  await expect(palette(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.type(`banner ${TOKEN}`);
  await palette(page).getByRole("option", { name: /^Search everything/ }).click();
  await page.locator("[data-search-tab=message]").click();
  await expect(page.locator("[data-search-result=message]")).toHaveCount(2);
  const address = page.url();
  await hit(page, story.rootId).getByRole("link").click();
  const message = messageIn(roomPane(page), story.rootId);
  await expect(message).toBeInViewport();
  await chooseAction(page, message, "Save");
  await expect(message.locator("[data-slot=message-saved]")).toBeVisible();
  await page.goBack();
  expect(page.url()).toBe(address);
  await expect(hit(page, story.rootId).getByRole("link")).toBeFocused();

  // The room is a recent item, the save is beside the work, and both lead to the same place.
  await page.keyboard.press("Control+k");
  await expect(palette(page).locator(`[data-shortcut="recent-room-${story.roomId}"]`)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/app/work");
  await savedRow(page, story.rootId).getByRole("link").click();
  await expect(message).toBeFocused();
  await page.goto("/app/messages/saved");
  await savedRow(page, story.rootId).getByRole("button", { name: /^Remove/ }).click();
  await expect(savedRow(page, story.rootId)).toHaveCount(0);
  expect(await storedSavers(story.rootId)).toEqual([]);
  expect(await storedTexts(story.roomId)).toContain(ROOT_TEXT);
  // Looking for things wrote the save, its removal and what was read, and nothing else.
  expect(calls.filter((call) => !call.startsWith("GET ") && !call.endsWith("/read"))).toEqual([
    `PUT /api/v1/messages/${story.rootId}/save`,
    `DELETE /api/v1/messages/${story.rootId}/save`,
  ]);

  await withApi(story.outsider, async (api) => {
    const found = await read<MessageSearchResponse>(api, `/api/v1/search?type=message&q=${TOKEN}`);
    // Only the discussion of the project they see.
    expect(new Set(found.items.map(({ conversation }) => conversation.id))).toEqual(new Set([story.discussionId]));
    expect(found.count).toBe(found.items.length);
  });
  expect(errors).toEqual([]);
});

test("14: after a cut and a lost answer both sides show the same messages once, and newer text stays", async ({ page, browser }) => {
  await openAs(page, story.sari, roomPath(story.roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
  const other = await anotherPage(browser, story.bima, roomPath(story.roomId));
  await expect(roomPane(other.page)).toHaveAttribute("data-room-state", "open");
  const [mine, theirs] = [`From the train ${TOKEN}.`, `From the office ${TOKEN}.`];
  const keys: (string | undefined)[] = [];
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/${story.roomId}/messages`,
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length > 1) return route.continue();
      // The Worker stores it; the answer is lost with the connection.
      expect((await route.fetch()).status()).toBe(201);
      await page.context().setOffline(true);
      return route.abort("internetdisconnected");
    },
  );
  await roomField(page).fill(mine);
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-slot=outbox-entry]")).toHaveAttribute("data-status", "unknown");
  await roomField(page).fill("Newer text");
  await roomField(other.page).fill(theirs);
  await other.page.keyboard.press("Enter");
  await expect(roomPane(other.page).getByText(theirs)).toHaveCount(1);

  await page.context().setOffline(false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("[data-slot=outbox-entry]")).toHaveCount(0);
  await expect(roomField(page)).toHaveValue("Newer text");
  await expect(roomPane(page).getByText(theirs)).toHaveCount(1);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect((await storedTexts(story.roomId)).filter((text) => text === mine || text === theirs)).toEqual([mine, theirs]);
  const texts = (scope: Page) => roomPane(scope).getByRole("article").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id")));
  await comeBack(other.page);
  await expect(roomPane(other.page).getByText(mine)).toHaveCount(1);
  await expect.poll(() => texts(page)).toEqual(await texts(other.page));
  await other.close();
});

test("15: lost access to the team closes room, thread, Saved, alerts, search and source, and leaves the task", async ({ page }) => {
  const words = `Only for the harbor team ${TOKEN}`;
  const messageId = await withApi(story.bima, (api) => mention(api, story.roomId, words, story.leaverId));
  await openAs(page, story.leaver, roomPath(story.roomId, `?thread=${story.rootId}`));
  await expect(messageIn(threadPane(page), story.replyId)).toContainText(REPLY_TEXT);
  await expect(messageIn(roomPane(page), messageId)).toBeVisible();
  const actions = messageIn(roomPane(page), messageId).getByRole("button", { name: /^Actions for the message/ });
  await chooseAction(page, messageIn(roomPane(page), messageId), "Save");
  await expect(messageIn(roomPane(page), messageId).locator("[data-slot=message-saved]")).toBeVisible();
  // The menu has given the focus back to its button before the palette opens over it.
  await expect(actions).toBeFocused();
  // The room is one of this person's recent items before the loss, checked against the palette's first read.
  expect(await openPalette(page)).toBe(200);
  await expect(palette(page).locator(`[data-shortcut="recent-room-${story.roomId}"]`)).toContainText(CHANNEL);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  // The palette gives the focus back to where it was; only then is the text typed, so Enter below sends it.
  await expect(actions).toBeFocused();
  await roomField(page).fill("A text that must not go out");
  const before = await storedTexts(story.roomId);
  await withApi(story.leaver, async (api) => {
    expect((await read<TaskSourceResponse>(api, `/api/v1/tasks/${story.taskId}/source`)).source).not.toBeNull();
  });

  story.team = await removeFromTeam(story.team, story.leaverId);
  await expect(roomField(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.getByRole("heading", { level: 1, name: "Conversation" })).toBeFocused();
  await expect(threadPane(page)).toHaveCount(0);
  for (const text of [CHANNEL, words, ROOT_TEXT, REPLY_TEXT]) await expect(main(page)).not.toContainText(text);
  expect(await storedTexts(story.roomId)).toEqual(before);
  // Coming back reads the list, and neither the room nor its thread again (`HM-R5`).
  const calls = recordApi(page);
  await untilListRead(page, () => comeBack(page));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  expect(calls.filter((call) => call.includes(story.roomId) || call.includes(story.rootId))).toEqual([]);

  // The project is shared with the other team, so its discussion and its tasks stay.
  expect(await openPalette(page)).toBe(200);
  // Checked against this answer, the only recent item is gone, and the palette says that nothing is left.
  await expect(palette(page).locator("[data-slot=shortcuts-note]")).toHaveText("What you open in this session shows here.");
  await expect(palette(page).locator(`[data-shortcut="recent-room-${story.roomId}"]`)).toHaveCount(0);
  await expect(palette(page)).not.toContainText(CHANNEL);
  await page.keyboard.press("Escape");
  // Each screen with what says that its answer has arrived.
  const places: readonly [path: string, ready: string][] = [
    ["/app/messages", `[data-room-id="${story.discussionId}"]`],
    ["/app/messages/saved", "[data-saved-state=empty]"],
    ["/app/inbox?tab=updates&filter=messages", "[data-inbox-list-state=empty]"],
    ["/app/work", "[data-saved-section=empty]"],
    ["/app", `[data-row-id="${story.discussionId}"]`],
    [`/app/search?q=${encodeURIComponent(words)}&type=message`, "main[data-search-state=empty]"],
  ];
  for (const [place, ready] of places) {
    await page.goto(place);
    await expect(page.locator(ready), place).toBeVisible();
    // Overview reads each section on its own: none may still load when nothing is said to show.
    await expect(page.locator("[data-section-state=loading]"), place).toHaveCount(0);
    await expect(page.locator(`[data-room-id="${story.roomId}"], [data-row-id="${story.roomId}"], [data-saved-message], a[href*="${messageId}"]`), place).toHaveCount(0);
    await expect(main(page), place).not.toContainText(CHANNEL);
    // The search names what was searched for.
    if (!place.startsWith("/app/search")) await expect(main(page), place).not.toContainText(words);
  }
  const leaverSource = sourceAnswer(page, story.taskId);
  await page.goto(`/app/tasks/${story.taskId}`);
  await expect(detail(page)).toHaveAttribute("data-task-state", "ready");
  await expect(main(page)).toContainText(TASK_TITLE);
  const answeredLeaver = await leaverSource;
  expect(answeredLeaver.status()).toBe(200);
  expect(((await answeredLeaver.json()) as TaskSourceResponse).source).toBeNull();
  await expect(page.locator("[data-task-source=linked]")).toHaveCount(0);
  for (const text of [ROOT_TEXT, CHANNEL]) await expect(main(page)).not.toContainText(text);
  await withApi(story.leaver, async (api) => {
    const absent = await refusal(await api.get(`${ROOMS_API}/${randomUUID()}`));
    expect(absent.status).toBe(404);
    expect(await refusal(await api.get(`${ROOMS_API}/${story.roomId}`))).toEqual(absent);
    expect(await refusal(await api.get(`${ROOMS_API}/${story.roomId}/messages`))).toEqual(absent);
    expect(await refusal(await api.get(`${ROOMS_API}/${story.roomId}/messages?rootId=${story.rootId}`))).toEqual(absent);
    expect((await read<TaskSourceResponse>(api, `/api/v1/tasks/${story.taskId}/source`)).source).toBeNull();
    expect((await read<{ items: unknown[]; count: number }>(api, "/api/v1/messages/saved")).count).toBe(0);
    expect((await read<MessageSearchResponse>(api, `/api/v1/search?type=message&q=${encodeURIComponent(words)}`)).count).toBe(0);
    const { items } = await read<{ items: { kind: string }[] }>(api, "/api/v1/inbox?tab=updates&filter=messages");
    expect(items).toEqual([]);
  });
});

test("13 deferred: no entry and no command for a direct message, and a stored one is as absent as an unknown room", async ({ page }) => {
  const words = `private words ${TOKEN}`;
  const { roomId, messageId } = await storeDirectRoom(story.leadId, story.sariId, words);
  /** Every request that names a message room or a message. */
  const requests = (api: APIRequestContext, room: string, message: string) => {
    const change = (method: "PATCH" | "POST" | "PUT", url: string, data?: unknown) => () => api.fetch(url, { method, headers: commandHeaders(), data });
    const look = (url: string) => () => api.get(url);
    return {
      room: look(`${ROOMS_API}/${room}`),
      history: look(`${ROOMS_API}/${room}/messages`),
      thread: look(`${ROOMS_API}/${room}/messages?rootId=${message}`),
      rename: change("PATCH", `${ROOMS_API}/${room}`, { name: "Ours", expectedVersion: 1 }),
      archive: change("POST", `${ROOMS_API}/${room}/archive`, { expectedVersion: 1 }),
      send: change("POST", `${ROOMS_API}/${room}/messages`, { text: "Hello" }),
      readRoom: change("POST", `${ROOMS_API}/${room}/read`, { messageId: message }),
      readThread: change("POST", `/api/v1/messages/${message}/read`, { messageId: message }),
      follow: change("POST", `/api/v1/messages/${message}/subscription`, { choice: "follow", expectedVersion: 0 }),
      save: change("PUT", `/api/v1/messages/${message}/save`),
      audience: look(`/api/v1/projects/${story.project.id}/task-audience?sourceMessageId=${message}`),
      createTask: change("POST", `/api/v1/projects/${story.project.id}/tasks`, {
        title: `From a direct message ${TOKEN}`,
        sourceMessageId: message,
        audienceRevision: "0".repeat(64),
      }),
    };
  };
  // One of the two people of the room, and the Owner, whose oversight does not reach it (`HM-R3`).
  await withApi(story.lead, (participant) =>
    withApi(OWNER_PERSONA, async (owner) => {
      const before = storedRows();
      expect(before.message!.join()).toContain(words);
      for (const [who, api] of Object.entries({ participant, owner })) {
        const capabilities = await read<Record<string, unknown>>(api, `${ROOMS_API}/capabilities`);
        expect(capabilities).toEqual({ ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: true });
        // The kind has no request (`HM-R2` step 3), so nothing is opened.
        const opened = await api.post(ROOMS_API, { headers: commandHeaders(), data: { kind: "dm", userId: story.sariId } });
        expect(opened.status()).toBe(422);
        const unknownRoute = await refusal(await api.get("/api/v1/direct-messages"));
        expect(unknownRoute.status).toBe(404);
        for (const [name, ask] of Object.entries(requests(api, roomId, messageId))) {
          expect(await refusal(await ask()), `${who}: ${name}`).toEqual(unknownRoute);
        }
        for (const [name, ask] of Object.entries(requests(api, randomUUID(), randomUUID()))) {
          expect(await refusal(await ask()), `${who}: ${name} of nothing`).toEqual(unknownRoute);
        }
        const { items } = await read<{ items: { id: string }[] }>(api, `${ROOMS_API}?limit=100`);
        expect(items.map(({ id }) => id)).not.toContain(roomId);
        expect((await read<MessageSearchResponse>(api, `/api/v1/search?type=message&q=${encodeURIComponent(words)}`)).count).toBe(0);
      }
      // No message, save, progress, follow, task or record of a read.
      expect(storedRows()).toEqual(before);
    }),
  );

  const direct = /direct message|\bDMs?\b|message (a |one )?person|new message$/i;
  /** The whole page: navigation, header and content. */
  const expectNoDirectEntry = async () => {
    for (const role of ["button", "link"] as const) await expect(page.getByRole(role, { name: direct })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(direct);
  };
  await openAs(page, story.lead, "/app/messages");
  await expect(listRow(page, story.roomId)).toBeVisible();
  await expectNoDirectEntry();
  // Messages came beside the other places and replaced none.
  const nav = page.getByRole("navigation", { name: "Primary" });
  for (const place of ["Overview", "My Work", "Inbox", "Messages", "Projects", "Updates", "Calendar", "Teams", "Search", "Settings"]) {
    await expect(nav.getByRole("link", { name: new RegExp(`^${place}`) }), place).toBeVisible();
  }
  await page.goto(roomPath(roomId));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(main(page)).not.toContainText(words);
  await page.goto(`/app/teams/${story.team.id}`);
  await expect(page.locator(`[data-slot=workload-member][data-user-id="${story.sariId}"]`)).toBeVisible();
  await expectNoDirectEntry();
  await page.keyboard.press("Control+k");
  for (const text of ["direct", "Sari"]) {
    await palette(page).getByRole("combobox").fill(text);
    await expect(palette(page).getByRole("option")).toHaveText([`Search everything for “${text}”`, `Search messages for “${text}”`]);
  }
});

// --------------------------------------------------------- AC-29 and evidence

test("an ended session leaves nothing of the room, and signing in returns to it", async ({ page }) => {
  await openAs(page, story.bima, roomPath(story.roomId), TABS);
  await expect(messageIn(roomPane(page), story.rootId)).toBeVisible();
  await revokeSessions(story.bima);
  await comeBack(page);
  await page.waitForURL((url) => url.pathname === "/sign-in" && url.searchParams.get("next") === roomPath(story.roomId));
  await expect(page.locator("body")).not.toContainText(TOKEN);
  await page.getByLabel("Email").fill(story.bima.email);
  await page.getByLabel("Password").fill(story.bima.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(messageIn(roomPane(page), story.rootId)).toBeVisible();
});

type Screen = readonly [name: string, path: string, ready: string, fullPage: boolean];

function storyScreens(): readonly Screen[] {
  return [
    ["room-list", "/app/messages", `[data-room-id="${story.roomId}"]`, false],
    ["overview", "/app", "[data-overview-section=conversations][data-section-state=ready]", true],
    ["my-work", "/app/work", "[data-saved-section=ready]", true],
    ["inbox-messages", "/app/inbox?tab=updates&filter=messages", "[data-inbox-list-state=ready]", true],
    ["room", roomPath(story.roomId), "section[data-room-state=open]", false],
    ["thread", roomPath(story.roomId, `?thread=${story.rootId}`), `[data-slot=thread-pane] [data-message-id="${story.replyId}"]`, false],
    ["saved", "/app/messages/saved", `[data-saved-message="${story.rootId}"]`, false],
    ["search-messages", `/app/search?q=${TOKEN}&type=message`, "[data-search-result=message]", true],
    ["task-from-message", `/app/tasks/${story.taskId}`, "[data-task-source=linked]", true],
    ["team", `/app/teams/${story.team.id}`, "[data-team-section=channels]", true],
  ];
}

/** Nothing lies over the way to send. Without a text the button is disabled and takes no pointer. */
async function expectSendFree(page: Page, name: string, width: number): Promise<void> {
  const field = name === "room" ? roomField(page) : replyField(page);
  await field.fill("Ready to go");
  const send = page.locator("[data-slot=message-composer]:visible").last().getByRole("button").last();
  await send.scrollIntoViewIfNeeded();
  await expect(send).toBeInViewport({ ratio: 1 });
  const cover = await send.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (top !== null && element.contains(top)) return null;
    return top === null ? "nothing" : `${top.tagName.toLowerCase()} ${top.closest("[data-slot]")?.getAttribute("data-slot") ?? ""}`;
  });
  expect(cover, `Send in ${name} at ${width} px lies under`).toBeNull();
  await field.fill("");
}

/** Each screen of the story at each size: no sideways scroll, a free Send, and the snapshots of the gate sizes. */
async function walkScreens(page: Page, viewports: readonly { width: number; height: number }[]): Promise<void> {
  await openAs(page, story.sari, "/app");
  for (const [name, appPath, ready, fullPage] of storyScreens()) {
    await page.goto(appPath);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.mouse.move(0, 0);
      await expect(page.locator(ready).first(), name).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expectNoOverflow(page, `${name} at ${viewport.width} px`);
      if (name === "room" || name === "thread") await expectSendFree(page, name, viewport.width);
      if (!(GATE_VIEWPORTS as readonly { width: number }[]).includes(viewport)) continue;
      await saveUiGateSnapshot(page, GATE_GROUP, name);
      if (EVIDENCE_DIR) await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage });
    }
    await page.setViewportSize(DESKTOP);
  }
}

test("the screens of the story at 390, 1366 and 1536 px and on a tablet", async ({ page }) => {
  test.setTimeout(240_000);
  await withApi(story.sari, async (api) => {
    for (const id of [story.rootId, story.replyId]) {
      expect((await api.put(`/api/v1/messages/${id}/save`, { headers: commandHeaders() })).status()).toBe(200);
    }
  });
  await walkScreens(page, [TABLET, ...GATE_VIEWPORTS]);
});

test("the screens of the story at 200% zoom", async ({ page }) => {
  test.setTimeout(240_000);
  await walkScreens(page, [ZOOMED]);
});
