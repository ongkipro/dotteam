import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import { MESSAGE_MENTIONS_MAX, type ConversationDetail, type Message } from "@dotteam/shared/contracts/conversations";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, changeRoleThroughApi, commandHeaders, createProject, createTeam, shortId, type FixtureTeam } from "./member-admin-fixture";
import {
  comeBack,
  DESKTOP,
  errorEnvelope,
  forgetChannelLimit,
  GATE_VIEWPORTS,
  invite,
  LONG_CHANNEL_NAME,
  openRoom,
  oversightReads,
  post,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  storedTexts,
  TABS,
  withApi,
} from "./messages-fixture";

// TASK-193 (UI-11): rename and archive a channel, and mention people, against
// the real Worker. A mocked answer stands only for a lost one. Every test has
// its own channel, and its own team where it changes who is in it.
// `gate:messages-admin` gates the snapshots.

const GATE_GROUP = "messages-admin";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.MESSAGES_ADMIN_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;

interface Member {
  persona: Persona;
  id: string;
}

let director: Member;
let staff: Member;
let builder: Member;
let anaCto: Member;
let anaStaff: Member;
let team: FixtureTeam;

// In order in one worker; a failed test does not hold back the others.
test.describe.configure({ mode: "default" });

async function member(role: "director" | "cto" | "staff", name: string): Promise<Member> {
  const persona = await withApi(OWNER_PERSONA, (owner) => invite(owner, role, name));
  return { persona, id: await withApi(persona, userIdOf) };
}

async function teamOf(name: string, members: readonly Member[]): Promise<FixtureTeam> {
  return withApi(OWNER_PERSONA, async (owner) => {
    let created = await createTeam(owner, `${name} ${shortId()}`);
    for (const { id } of members) created = await addTeamMember(owner, created, id);
    return created;
  });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  director = await member("director", "Dewi Director");
  staff = await member("staff", "Sari Staff");
  builder = await member("staff", "Bima Builder");
  anaCto = await member("cto", "Ana Putri");
  anaStaff = await member("staff", "Ana Putri");
  // In no team of these tests, so never offered.
  await member("staff", "Nadia News");
  team = await teamOf("Print", [director, staff, builder, anaCto, anaStaff]);
});

const roomPath = (id: string, search = "") => `/app/messages/${id}${search}`;
const roomApi = (id: string) => `${ROOMS_API}/${id}`;
const messagesApi = (id: string) => `${roomApi(id)}/messages`;
const roomPane = (page: Page): Locator => page.locator("section[data-room-state]");
const threadPane = (page: Page): Locator => page.locator("[data-slot=thread-pane]");
const field = (page: Page): Locator => page.getByRole("textbox", { name: /^Message / });
const replyField = (page: Page): Locator => page.getByRole("textbox", { name: /^Reply to / });
const list = (page: Page): Locator => page.getByRole("listbox", { name: "People to mention" });
const option = (page: Page, name: string | RegExp): Locator => list(page).getByRole("option", { name });
const activeOption = (page: Page): Locator => list(page).locator("[aria-selected=true]");
const mentioned = (page: Page): Locator => page.locator("[data-slot=mentioned]");
const notice = (page: Page): Locator => page.locator("[data-slot=composer-notice]");
const hint = (page: Page): Locator => page.locator("[data-slot=key-hint] p:visible");
const manage = (page: Page): Locator => page.getByRole("button", { name: "Manage channel" });
const heading = (page: Page): Locator => page.locator("#messages-room-heading");
const noPost = (page: Page): Locator => page.locator("[data-slot=no-post]");
const listRow = (page: Page, id: string): Locator => page.locator(`[data-room-id="${id}"]`);
const step = (page: Page): Locator => page.locator("[data-slot=room-change-step]");
const renameDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Rename channel" });
const archiveDialog = (page: Page): Locator => page.getByRole("alertdialog", { name: /^Archive “/ });
const nameField = (page: Page): Locator => page.getByRole("textbox", { name: "Channel name" });
const pageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function openAs(page: Page, persona: Persona, id: string, viewport: { width: number; height: number } = DESKTOP, search = "") {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(roomPath(id, search));
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
}

/** A channel with one message by the Director. */
async function channel(name = `Plan ${shortId()}`, of: FixtureTeam = team): Promise<ConversationDetail & { rootId: string }> {
  await forgetChannelLimit(director.id);
  return withApi(director.persona, async (api) => {
    const room = await openRoom(api, { kind: "team", teamId: of.id, name });
    return { ...room, rootId: await post(api, room.id, "Which paper do we use?") };
  });
}

async function readRoom(id: string, persona: Persona = OWNER_PERSONA): Promise<ConversationDetail> {
  return withApi(persona, async (api) => {
    const response = await api.get(roomApi(id));
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { conversation: ConversationDetail }).conversation;
  });
}

async function changeRoom(persona: Persona, id: string, change: { name?: string; expectedVersion: number }): Promise<void> {
  await withApi(persona, async (api) => {
    const response =
      change.name === undefined
        ? await api.post(`${roomApi(id)}/archive`, { headers: commandHeaders(), data: change })
        : await api.patch(roomApi(id), { headers: commandHeaders(), data: change });
    expect(response.status(), await response.text()).toBe(200);
  });
}

async function messagesOf(id: string, rootId?: string): Promise<Message[]> {
  return withApi(director.persona, async (api) => {
    const response = await api.get(`${messagesApi(id)}?limit=50${rootId === undefined ? "" : `&rootId=${rootId}`}`);
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { items: Message[] }).items;
  });
}

/** Rename and archive requests of the page, with their keys and bodies. */
function recordChanges(page: Page): { key: string; body: unknown }[] {
  const changes: { key: string; body: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH" || request.url().endsWith("/archive")) changes.push(sentBy(request));
  });
  return changes;
}

function recordSends(page: Page): { key: string; body: unknown }[] {
  const sends: { key: string; body: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/messages")) sends.push(sentBy(request));
  });
  return sends;
}

function sentBy(request: Request) {
  return { key: request.headers()["idempotency-key"]!, body: request.postDataJSON() as unknown };
}

/** The next request of `method` reaches the Worker, but its answer gets lost. */
async function loseNextAnswer(page: Page, method: string, pathname: string): Promise<void> {
  let lost = false;
  await page.route(
    (url) => url.pathname === pathname,
    async (route) => {
      if (lost || route.request().method() !== method) return route.fallback();
      lost = true;
      expect((await route.fetch()).ok()).toBe(true);
      return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
    },
  );
}

async function choose(page: Page, item: "Rename" | "Archive"): Promise<void> {
  await manage(page).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Types `@` and a part of a name, and picks the option of that name. */
async function mentionIn(page: Page, target: Locator, typed: string, name: string | RegExp): Promise<void> {
  await target.pressSequentially(`@${typed}`);
  await option(page, name).click();
  await expect(list(page)).toHaveCount(0);
}

test("a Director renames a channel by keyboard: the names at fault are refused, one request changes it everywhere", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const taken = await channel();
  const { id, name, version } = await channel();
  await openAs(page, director.persona, id);
  const changes = recordChanges(page);
  await manage(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toBeVisible();
  await expect(nameField(page)).toBeFocused();
  await expect(nameField(page)).toHaveValue(name);
  await page.keyboard.press("Escape");
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(manage(page)).toBeFocused();

  await choose(page, "Rename");
  await page.keyboard.press("Enter");
  await expect(renameDialog(page).getByRole("alert")).toHaveText("The channel has this name already.");
  await nameField(page).fill("  ");
  await page.keyboard.press("Enter");
  await expect(renameDialog(page).getByRole("alert")).toHaveText("Enter a channel name.");
  expect(changes).toEqual([]);
  await nameField(page).fill(taken.name.toUpperCase());
  await page.keyboard.press("Enter");
  await expect(renameDialog(page).getByRole("alert")).toHaveText("This team already has a channel with this name.");
  await expect(nameField(page)).toBeFocused();
  await expect(nameField(page)).toHaveValue(taken.name.toUpperCase());

  const next = `Paper ${shortId()}`;
  await nameField(page).fill(` ${next} `);
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText(next);
  await expect(field(page)).toHaveAccessibleName(`Message ${next}`);
  await expect(listRow(page, id).locator("[data-slot=room-name]")).toHaveText(next);
  await expect(manage(page)).toBeFocused();
  expect(changes.map(({ body }) => body)).toEqual([
    { name: taken.name.toUpperCase(), expectedVersion: version },
    { name: next, expectedVersion: version },
  ]);
  expect(changes[0]!.key).not.toBe(changes[1]!.key);
  expect(await readRoom(id)).toMatchObject({ name: next, version: version + 1 });

  // The answer brought the new version: the next change needs no reload.
  const last = `Card ${shortId()}`;
  await choose(page, "Rename");
  await nameField(page).fill(last);
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText(last);
  await choose(page, "Archive");
  await page.getByRole("button", { name: "Archive channel" }).click();
  await expect(noPost(page)).toBeVisible();
  expect(changes.slice(2).map(({ body }) => body)).toEqual([{ name: last, expectedVersion: version + 1 }, { expectedVersion: version + 2 }]);
  expect(new Set(changes.map(({ key }) => key)).size).toBe(4);
  expect(errors).toEqual([]);
});

test("a Director archives a channel: the dialog says what is final, and everyone gets a read-only channel without a reload", async ({ page, browser }) => {
  const { id, name, version } = await channel();
  const other = await browser.newContext();
  try {
    const reader = await other.newPage();
    await openAs(reader, staff.persona, id);
    await field(reader).fill("Half a thou");

    await openAs(page, director.persona, id);
    const changes = recordChanges(page);
    await field(page).fill("Not sent yet");
    await choose(page, "Archive");
    const dialog = archiveDialog(page);
    await expect(dialog).toHaveAccessibleName(`Archive “${name}”?`);
    await expect(dialog).toContainText("Its members can still read it.");
    await expect(dialog).toContainText("You cannot undo this.");
    await expect(dialog).toContainText(`The name stays taken. No other channel in ${team.name} can use it.`);
    // The safe choice has the focus.
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(manage(page)).toBeFocused();
    expect(changes).toEqual([]);

    await choose(page, "Archive");
    await dialog.getByRole("button", { name: "Archive channel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(noPost(page)).toHaveText("This channel is archived. You can read it, but nobody can post in it.");
    await expect(page.locator("[data-slot=unsent-text]")).toContainText("Not sent yet");
    await expect(field(page)).toHaveCount(0);
    await expect(manage(page)).toHaveCount(0);
    await expect(heading(page)).toBeFocused();
    await expect(page.locator("[data-slot=read-only-sign]")).toHaveText("Read only");
    await expect(listRow(page, id).locator("[data-slot=room-scope]")).toContainText("Archived");
    await expect(roomPane(page)).toContainText("Which paper do we use?");
    expect(changes.map(({ body }) => body)).toEqual([{ expectedVersion: version }]);

    // The member who was writing gets it with the next refresh, and keeps a place for the focus.
    await expect(field(reader)).toBeFocused();
    await comeBack(reader);
    await expect(noPost(reader)).toBeVisible();
    await expect(reader.locator("[data-slot=unsent-text]")).toContainText("Half a thou");
    await expect(heading(reader)).toBeFocused();
  } finally {
    await other.close();
  }
  // What the dialog said of the name is so.
  await withApi(director.persona, async (api) => {
    const response = await api.post(ROOMS_API, { headers: commandHeaders(), data: { kind: "team", teamId: team.id, name } });
    expect(response.status()).toBe(200);
    expect(((await response.json()) as { conversation: ConversationDetail }).conversation).toMatchObject({
      id,
      readOnlyReason: "CONVERSATION_ARCHIVED",
    });
  });
});

test("an archive while a thread is open: the focus of the reply goes to the thread", async ({ page }) => {
  const { id, rootId, version } = await channel();
  await openAs(page, staff.persona, id, TABS, `?thread=${rootId}`);
  await replyField(page).focus();
  await changeRoom(director.persona, id, { expectedVersion: version });
  await comeBack(page);
  await expect(threadPane(page).locator("[data-slot=no-post]")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Thread", exact: true })).toBeFocused();
});

test("beside an open thread the focus stays in the pane that had it when the channel is archived", async ({ page }) => {
  const threadHeading = page.getByRole("heading", { name: "Thread", exact: true });
  for (const [from, to] of [
    [field(page), heading(page)],
    [replyField(page), threadHeading],
    [manage(page), heading(page)],
  ] as const) {
    const { id, rootId, version } = await channel();
    await openAs(page, director.persona, id, DESKTOP, `?thread=${rootId}`);
    await from.focus();
    await changeRoom(anaCto.persona, id, { expectedVersion: version });
    await comeBack(page);
    await expect(noPost(page)).toHaveCount(2);
    await expect(to).toBeFocused();
  }
  // The open menu goes with its button, and an archive of one's own ends in the room.
  for (const own of [false, true]) {
    const { id, rootId, version } = await channel();
    await openAs(page, director.persona, id, DESKTOP, `?thread=${rootId}`);
    if (own) {
      await choose(page, "Archive");
      await page.getByRole("button", { name: "Archive channel" }).click();
    } else {
      await manage(page).click();
      await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
      await changeRoom(anaCto.persona, id, { expectedVersion: version });
      await comeBack(page);
    }
    await expect(noPost(page)).toHaveCount(2);
    await expect(heading(page)).toBeFocused();
  }
});

test("the owner outside the team renames and archives without reading a message by it", async ({ page }) => {
  const { id } = await channel();
  const { version } = await readRoom(id);
  await openAs(page, OWNER_PERSONA, id);
  const changes = recordChanges(page);
  const before = await oversightReads([id]);
  expect(before).toBe(1);
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && new URL(request.url()).pathname === messagesApi(id)) reads.push(request.url());
  });
  const next = `Board ${shortId()}`;
  await choose(page, "Rename");
  await nameField(page).fill(next);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText(next);
  // The room does not refresh by itself here, and a conflict is still found and solved.
  await changeRoom(director.persona, id, { name: `${next} two`, expectedVersion: (await readRoom(id)).version });
  await choose(page, "Archive");
  await archiveDialog(page).getByRole("button", { name: "Archive channel" }).click();
  await expect(step(page)).toContainText("Reload it");
  await page.getByRole("button", { name: "Reload channel" }).click();
  await expect(step(page)).toContainText(`Its name is “${next} two”.`);
  await page.getByRole("button", { name: "Archive channel" }).click();
  await expect(archiveDialog(page)).toHaveCount(0);
  await expect(manage(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText(`${next} two`);
  // The button that opened the dialog is gone, and there was no composer to lose it either.
  await expect(heading(page)).toBeFocused();
  await expect(roomPane(page)).toContainText("Which paper do we use?");
  expect(reads).toEqual([]);
  // The conflict stored nothing, and the archive after the reload is another request.
  expect(changes.map(({ body }) => body)).toEqual([
    { name: next, expectedVersion: version },
    { expectedVersion: version + 1 },
    { expectedVersion: version + 2 },
  ]);
  expect(new Set(changes.map(({ key }) => key)).size).toBe(3);
  expect(await readRoom(id)).toMatchObject({ readOnlyReason: "CONVERSATION_ARCHIVED" });
});

test("Staff get no action, and nobody gets one in a project discussion or an archived channel", async ({ page }) => {
  const { id, version } = await channel();
  const project = await withApi(OWNER_PERSONA, (owner) =>
    createProject(owner, { name: `Shop ${shortId()}`, teamIds: [team.id], ownerUserId: director.id }),
  );
  const discussion = await withApi(director.persona, (api) => openRoom(api, { kind: "project", projectId: project.id }));
  await openAs(page, staff.persona, id);
  await expect(page.getByRole("button", { name: "5 people" })).toBeVisible();
  await expect(manage(page)).toHaveCount(0);

  await openAs(page, director.persona, id);
  await expect(manage(page)).toBeVisible();
  for (const persona of [director.persona, OWNER_PERSONA]) {
    await openAs(page, persona, discussion.id);
    await expect(field(page)).toBeVisible();
    await expect(manage(page)).toHaveCount(0);
  }
  await changeRoom(director.persona, id, { expectedVersion: version });
  await openAs(page, director.persona, id);
  await expect(noPost(page)).toBeVisible();
  await expect(manage(page)).toHaveCount(0);
});

test("a 409 asks for a reload, keeps the typed name, and sends the new version under a new key", async ({ page }) => {
  const { id, name, version } = await channel();
  await openAs(page, director.persona, id);
  const changes = recordChanges(page);
  await choose(page, "Rename");
  const mine = `Mine ${shortId()}`;
  await nameField(page).fill(mine);
  const theirs = `Theirs ${shortId()}`;
  await changeRoom(anaCto.persona, id, { name: theirs, expectedVersion: version });
  // A refresh behind the dialog does not make it send a version the person has not seen.
  await comeBack(page);
  await expect(heading(page)).toHaveText(theirs);
  await expect(renameDialog(page)).toContainText(`“${name}” gets the new name`);
  await page.keyboard.press("Enter");
  await expect(step(page)).toContainText("Reload it to see the current name.");
  await expect(page.getByRole("button", { name: "Reload channel" })).toBeFocused();
  expect((await readRoom(id)).name).toBe(theirs);
  await page.keyboard.press("Enter");
  await expect(step(page)).toHaveText(`This is the channel as it is now. Its name is “${theirs}”.`);
  await expect(nameField(page)).toBeFocused();
  await expect(nameField(page)).toHaveValue(mine);
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(heading(page)).toHaveText(mine);
  expect(changes.map(({ body }) => body)).toEqual([
    { name: mine, expectedVersion: version },
    { name: mine, expectedVersion: version + 1 },
  ]);
  expect(changes[0]!.key).not.toBe(changes[1]!.key);

  // Archived by someone else meanwhile: there is nothing left to do.
  await choose(page, "Archive");
  await changeRoom(anaCto.persona, id, { expectedVersion: version + 2 });
  await page.getByRole("button", { name: "Archive channel" }).click();
  await page.getByRole("button", { name: "Reload channel" }).click();
  await expect(step(page)).toHaveText("This channel is archived now. Nobody can change it any more.");
  await expect(page.getByRole("button", { name: "Archive channel" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(noPost(page)).toBeVisible();
  await expect(heading(page)).toBeFocused();
});

test("a lost answer: the retry sends the same key, and the channel changes once", async ({ page }) => {
  const { id, version } = await channel();
  await openAs(page, director.persona, id);
  const changes = recordChanges(page);
  await loseNextAnswer(page, "PATCH", roomApi(id));
  await choose(page, "Rename");
  const next = `Once ${shortId()}`;
  await nameField(page).fill(next);
  await page.keyboard.press("Enter");
  await expect(renameDialog(page).getByRole("alert")).toContainText("No confirmation came back.");
  await expect(page.getByRole("button", { name: "Rename channel" })).toBeFocused();
  // What was stored shows, behind the dialog.
  await expect(heading(page)).toHaveText(next);
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toHaveCount(0);
  expect(changes).toHaveLength(2);
  expect(changes[1]).toEqual(changes[0]);
  expect(await readRoom(id)).toMatchObject({ name: next, version: version + 1 });
});

for (const [part, pathOf] of [
  ["room", roomApi],
  ["messages", messagesApi],
] as const) {
  test(`a refresh from before the archive does not bring the composer back: its ${part} come late`, async ({ page }) => {
    const { id } = await channel();
    await openAs(page, director.persona, id);
    // The answer is made before the archive and arrives after it.
    let markMade = () => {};
    let release = () => {};
    const made = new Promise<void>((resolve) => (markMade = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.pathname === pathOf(id),
      async (route) => {
        const response = await route.fetch();
        markMade();
        await released;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    // The refresh ends with the messages.
    const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === messagesApi(id));
    await comeBack(page);
    await made;
    await choose(page, "Archive");
    await page.getByRole("button", { name: "Archive channel" }).click();
    await expect(noPost(page)).toBeVisible();
    await page.evaluate(() => {
      const seen = window as Window & { __composers?: number };
      seen.__composers = 0;
      new MutationObserver(() => {
        seen.__composers! += document.querySelectorAll("[data-slot=message-composer]").length;
      }).observe(document.body, { childList: true, subtree: true });
    });
    release();
    await shown(page, refreshed);
    await expect(noPost(page)).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { __composers?: number }).__composers)).toBe(0);
  });
}

test("a right lost while the dialog is open: a former Director is told, a former member keeps nothing", async ({ page }) => {
  const leader = await member("director", "Lina Leader");
  const own = await teamOf("Signs", [leader, director]);
  const { id, name, rootId } = await channel(undefined, own);
  await openAs(page, leader.persona, id);
  await choose(page, "Rename");
  await nameField(page).fill("Signs for all");
  await withApi(OWNER_PERSONA, (owner) => changeRoleThroughApi(owner, leader.persona, "staff"));
  await page.keyboard.press("Enter");
  await expect(step(page)).toHaveText("You cannot rename this channel any more.");
  await expect(roomPane(page)).toContainText("Which paper do we use?");
  await page.keyboard.press("Enter");
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(manage(page)).toHaveCount(0);
  await expect(heading(page)).toBeFocused();

  await withApi(OWNER_PERSONA, (owner) => changeRoleThroughApi(owner, leader.persona, "director"));
  await openAs(page, leader.persona, id);
  await choose(page, "Archive");
  await removeFromTeam(own, leader.id);
  await page.getByRole("button", { name: "Archive channel" }).click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(name);
  await expect(page.locator(`[data-message-id="${rootId}"]`)).toHaveCount(0);
  await expect(heading(page)).toBeFocused();
  expect(await readRoom(id)).toMatchObject({ readOnlyReason: null });
});

test("typing a name after a reload that failed keeps the focus in the field", async ({ page }) => {
  const { id, version } = await channel();
  await openAs(page, director.persona, id);
  await choose(page, "Rename");
  await nameField(page).fill("Mine");
  await changeRoom(anaCto.persona, id, { name: `Theirs ${shortId()}`, expectedVersion: version });
  await page.keyboard.press("Enter");
  let failing = true;
  await page.route(
    (url) => url.pathname === roomApi(id),
    (route) => (failing && route.request().method() === "GET" ? route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")) : route.fallback()),
  );
  await page.getByRole("button", { name: "Reload channel" }).click();
  await expect(renameDialog(page)).toContainText("The channel could not be loaded. Try again.");
  await expect(page.getByRole("button", { name: "Reload channel" })).toBeFocused();
  await nameField(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" too");
  await expect(nameField(page)).toHaveValue("Mine too");
  await expect(nameField(page)).toBeFocused();
  failing = false;
  await page.keyboard.press("Enter");
  await expect(step(page)).toContainText("This is the channel as it is now.");
  await expect(nameField(page)).toHaveValue("Mine too");
});

test("a mention by keyboard: only people of the room, Enter picks and then sends, and the text stays plain", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const { id } = await channel();
  await openAs(page, staff.persona, id);
  const sends = recordSends(page);
  await field(page).focus();
  await page.keyboard.type("Please look, @");
  // By name; not the person writing and nobody from outside.
  await expect(list(page).getByRole("option")).toHaveText([/^Ana Putri/, /^Ana Putri/, "Bima Builder", "Dewi Director"]);
  await expect(activeOption(page)).toHaveText(/^Ana Putri/);
  await expect(field(page)).toBeFocused();
  await expect(hint(page)).toHaveText("Enter picks the person. Escape closes the list.");
  // The pointer moves the one active option.
  await option(page, "Bima Builder").hover();
  await expect(activeOption(page)).toHaveText("Bima Builder");
  await page.keyboard.press("ArrowDown");
  await expect(activeOption(page)).toHaveText("Dewi Director");
  await expect(field(page)).toHaveAttribute("aria-activedescendant", (await activeOption(page).getAttribute("id"))!);
  await expect(field(page)).toHaveAttribute("aria-controls", (await list(page).getAttribute("id"))!);
  await page.keyboard.type("nadia");
  await expect(list(page)).toHaveCount(0);
  await expect(field(page)).not.toHaveAttribute("aria-activedescendant");
  for (let index = 0; index < 5; index += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type("bui");
  await expect(list(page).getByRole("option")).toHaveText(["Bima Builder"]);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("Please look, @Bima Builder ");
  await expect(field(page)).toBeFocused();
  await expect(list(page)).toHaveCount(0);
  await expect(mentioned(page)).toHaveText("Bima Builder gets an alert.");
  expect(sends).toEqual([]);

  // The caret stands behind the name, also in the middle of a text.
  await page.keyboard.type("today.");
  await field(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(6, 6));
  await page.keyboard.type(" @dew");
  await page.keyboard.press("Enter");
  await page.keyboard.type("and ");
  await expect(field(page)).toHaveValue("Please @Dewi Director and look, @Bima Builder today.");
  await expect(mentioned(page)).toHaveText("Dewi Director and Bima Builder get an alert.");
  await expect(hint(page)).toHaveText("Enter sends. Shift+Enter adds a line. Type @ to mention someone.");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(mentioned(page)).toHaveCount(0);
  const text = "Please @Dewi Director and look, @Bima Builder today.";
  await expect.poll(async () => (await messagesOf(id)).at(-1)!.text).toBe(text);
  expect((await messagesOf(id)).at(-1)!.mentions.map((person) => person.id).sort()).toEqual([builder.id, director.id].sort());
  expect(sends.map(({ body }) => body)).toEqual([{ text, mentionUserIds: [director.id, builder.id] }]);
  await expect(roomPane(page).locator("[data-slot=mention-chip]")).toHaveText(["@Dewi Director", "@Bima Builder"]);

  // A name that is typed alone, or no longer whole, alerts nobody.
  await page.keyboard.type("@bim");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(mentioned(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect.poll(async () => (await messagesOf(id)).at(-1)!).toMatchObject({ text: "@Bima Builde", mentions: [] });
  // After an Escape and a send, a new @ at the same place offers again.
  await page.keyboard.type("@");
  await expect(list(page)).toBeVisible();
  await page.keyboard.press("Backspace");
  expect(errors).toEqual([]);
});

test("a reply mentions too; Escape closes the list and then the thread, and the caret leaves the list alone", async ({ page }) => {
  const { id, rootId } = await channel();
  await openAs(page, staff.persona, id, DESKTOP, `?thread=${rootId}`);
  const sends = recordSends(page);
  await replyField(page).focus();
  await page.keyboard.type("Ask @bim");
  await expect(list(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await expect(replyField(page)).toBeFocused();
  await expect(replyField(page)).toHaveValue("Ask @bim");
  await page.keyboard.type("a");
  await expect(list(page)).toHaveCount(0);
  for (let index = 0; index < 5; index += 1) await page.keyboard.press("Backspace");
  await page.keyboard.type("@bim");
  await page.keyboard.press("Enter");
  await expect(replyField(page)).toHaveValue("Ask @Bima Builder ");
  // Nothing of it is in the message to the room.
  await expect(field(page)).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect(threadPane(page).locator("[data-slot=mention-chip]")).toHaveText("@Bima Builder");
  expect(sends.map(({ body }) => body)).toEqual([{ text: "Ask @Bima Builder", rootId, mentionUserIds: [builder.id] }]);
  expect((await messagesOf(id, rootId)).map(({ mentions }) => mentions.map((person) => person.id))).toEqual([[builder.id]]);

  // Walking through a text with an @ opens nothing.
  await replyField(page).fill("one @bim\ntwo");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await expect(list(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(threadPane(page)).toHaveCount(0);
});

test("a name typed in full before other text: picking it leaves the text and puts the caret behind it", async ({ page }) => {
  const { id } = await channel();
  await openAs(page, staff.persona, id);
  await field(page).fill("@Bima Buildex hello");
  await field(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(13, 13));
  await page.keyboard.press("Backspace");
  await page.keyboard.type("r");
  await expect(field(page)).toHaveValue("@Bima Builder hello");
  await expect(mentioned(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(mentioned(page)).toHaveText("Bima Builder gets an alert.");
  await page.keyboard.type("and ");
  await expect(field(page)).toHaveValue("@Bima Builder and hello");
  await expect(mentioned(page)).toHaveText("Bima Builder gets an alert.");
});

test("two people with the same name: told apart in the list, and deleting one name keeps the other person", async ({ page }) => {
  const { id } = await channel();
  await openAs(page, staff.persona, id);
  await field(page).focus();
  await page.keyboard.type("@ana");
  await expect(list(page).getByRole("option")).toHaveCount(2);
  await expect(option(page, `Ana Putri CTO, ${team.name}`)).toHaveCount(1);
  await expect(option(page, `Ana Putri Staff, ${team.name}`)).toHaveCount(1);
  await option(page, /CTO/).click();
  await mentionIn(page, field(page), "ana", /Staff/);
  await expect(field(page)).toHaveValue("@Ana Putri @Ana Putri ");
  await expect(mentioned(page)).toHaveText(`Ana Putri (CTO, ${team.name}) and Ana Putri (Staff, ${team.name}) get an alert.`);
  // The first name goes; the text left is the same for both.
  await field(page).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 11));
  await page.keyboard.press("Delete");
  await expect(field(page)).toHaveValue("@Ana Putri ");
  await expect(mentioned(page)).toHaveText(`Ana Putri (Staff, ${team.name}) gets an alert.`);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect.poll(async () => (await messagesOf(id)).at(-1)!.mentions.map((person) => person.id)).toEqual([anaStaff.id]);
});

test("the 21st person is refused with a message and the text stays", async ({ page }) => {
  test.setTimeout(120_000);
  const crowd: Member[] = [];
  for (let index = 1; index <= MESSAGE_MENTIONS_MAX + 1; index += 1) {
    crowd.push(await member("staff", `Crew ${String(index).padStart(2, "0")}`));
  }
  const { id, rootId } = await channel(undefined, await teamOf("Crew", [director, ...crowd]));
  await openAs(page, director.persona, id);
  await field(page).focus();
  // A long list on a small screen: whole above the field, and the active option in view.
  await page.setViewportSize({ width: TABS.width, height: 420 });
  await page.keyboard.type("@");
  await expect(list(page).getByRole("option")).toHaveCount(crowd.length);
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowUp");
  await expect(activeOption(page)).toHaveText("Crew 21");
  await expect(activeOption(page)).toBeInViewport({ ratio: 0.95 });
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Backspace");
  await page.setViewportSize(DESKTOP);
  async function refuseTheLast(target: Locator) {
    for (let index = 1; index <= MESSAGE_MENTIONS_MAX; index += 1) {
      await page.keyboard.type(`@${String(index).padStart(2, "0")}`);
      // Found by the second part of the name.
      await page.keyboard.press("Enter");
    }
    await expect(mentioned(page)).toHaveText("Crew 01, Crew 02, Crew 03, and 17 more get an alert.");
    await page.keyboard.type("@crew 21");
    const text = await target.inputValue();
    await page.keyboard.press("Enter");
    await expect(notice(page)).toHaveText("Mention at most 20 people.");
    await expect(target).toHaveValue(text);
    await expect(target).toBeFocused();
    await expect(target).toHaveAccessibleDescription("Mention at most 20 people.");
    // The caret is where it was.
    expect(await target.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(text.length);
  }
  await refuseTheLast(field(page));
  expect(await storedTexts(id)).toHaveLength(1);
  // One of the 20 again is no 21st person, and the others are still mentioned.
  for (let index = 0; index < 8; index += 1) await page.keyboard.press("Backspace");
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.type("@crew 05");
  await page.keyboard.press("Enter");
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect.poll(async () => (await messagesOf(id)).at(-1)!.mentions.map((person) => person.id).sort()).toEqual(
    crowd.slice(0, MESSAGE_MENTIONS_MAX).map((person) => person.id).sort(),
  );
  // The same in a thread.
  await page.goto(roomPath(id, `?thread=${rootId}`));
  await replyField(page).focus();
  await refuseTheLast(replyField(page));
  expect(await messagesOf(id, rootId)).toEqual([]);
});

test("the keys of an input method neither pick nor send", async ({ page }) => {
  const { id } = await channel();
  await openAs(page, staff.persona, id);
  const sends = recordSends(page);
  await field(page).focus();
  await page.keyboard.type("@");
  const client = await page.context().newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "bim", selectionStart: 3, selectionEnd: 3 });
  await expect(list(page).getByRole("option")).toHaveText(["Bima Builder"]);
  // What the browser reports while a word is composed, and the late Enter of Safari.
  const press = (init: { key?: string; isComposing?: boolean; keyCode?: number }) =>
    field(page).evaluate((element, event) => {
      const pressed = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...event });
      element.dispatchEvent(pressed);
      return pressed.defaultPrevented;
    }, init);
  expect(await press({ isComposing: true })).toBe(false);
  expect(await press({ isComposing: true, key: "Escape" })).toBe(false);
  expect(await press({ keyCode: 229 })).toBe(false);
  await expect(list(page)).toBeVisible();
  await expect(field(page)).toHaveValue("@bim");
  expect(sends).toEqual([]);
  await client.send("Input.insertText", { text: "bim" });
  await expect(field(page)).toHaveValue("@bim");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("@Bima Builder ");
  expect(await press({ isComposing: true })).toBe(false);
  expect(await press({ keyCode: 229 })).toBe(false);
  expect(sends).toEqual([]);
});

test("mentions survive a visit to another room and a lost answer, whose retry is the same request", async ({ page }) => {
  const { id } = await channel();
  const elsewhere = await channel();
  await openAs(page, staff.persona, id);
  const sends = recordSends(page);
  await mentionIn(page, field(page), "bim", "Bima Builder");
  await listRow(page, elsewhere.id).getByRole("link").click();
  await expect(heading(page)).toHaveText(elsewhere.name);
  await expect(field(page)).toHaveValue("");
  await expect(mentioned(page)).toHaveCount(0);
  await listRow(page, id).getByRole("link").click();
  await expect(field(page)).toHaveValue("@Bima Builder ");
  await expect(mentioned(page)).toHaveText("Bima Builder gets an alert.");

  await loseNextAnswer(page, "POST", messagesApi(id));
  await field(page).focus();
  await page.keyboard.press("End");
  await page.keyboard.type("hello");
  await page.keyboard.press("Enter");
  await expect(notice(page)).toContainText("No answer came back");
  // Back into the field, as it was: still the same message.
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(mentioned(page)).toHaveText("Bima Builder gets an alert.");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => sends.length).toBe(2);
  expect(sends[1]).toEqual(sends[0]);
  expect(sends[0]!.body).toEqual({ text: "@Bima Builder hello", mentionUserIds: [builder.id] });
  expect((await messagesOf(id)).filter(({ text }) => text === "@Bima Builder hello")).toHaveLength(1);
});

test("a mentioned person who left: the real refusal keeps the text, says so, and the next send leaves them out", async ({ page }) => {
  const leaving = await member("staff", "Lukman Left");
  const own = await teamOf("Labels", [director, staff, builder, leaving]);
  const { id } = await channel(undefined, own);
  await openAs(page, staff.persona, id);
  const sends = recordSends(page);
  await mentionIn(page, field(page), "bim", "Bima Builder");
  await mentionIn(page, field(page), "luk", "Lukman Left");
  await removeFromTeam(own, leaving.id);
  const members = await holdNextRequest(page, roomApi(id));
  const refused = page.waitForResponse((response) => response.status() === 422);
  await page.keyboard.press("Enter");
  await shown(page, refused);
  await members.arrived;
  // Until the members are read again there is nothing to send once more.
  await expect(page.locator("[data-slot=outbox-entry]")).toHaveAttribute("data-status", "sending");
  await expect(notice(page)).toHaveCount(0);
  await members.release();
  await expect(notice(page)).toContainText("it mentions a person who is not in this conversation any more");
  await expect(field(page)).toHaveValue("@Bima Builder @Lukman Left");
  await expect(mentioned(page)).toHaveText(
    "Bima Builder gets an alert. Lukman Left is not in this conversation any more and will not be alerted.",
  );
  await expect(field(page)).toBeFocused();
  expect(await storedTexts(id)).toHaveLength(1);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(async () => (await messagesOf(id)).at(-1)!).toMatchObject({
    text: "@Bima Builder @Lukman Left",
    mentions: [{ id: builder.id }],
  });
  expect(sends).toHaveLength(2);
  expect(sends[0]!.key).not.toBe(sends[1]!.key);
  // Nobody offers them any more.
  await page.keyboard.type("@");
  await expect(list(page).getByRole("option")).toHaveText(["Bima Builder", "Dewi Director"]);
});

test("lost access takes the open list, the names and the mentions off the screen", async ({ page }) => {
  const leaving = await member("staff", "Tono Temp");
  const own = await teamOf("Tags", [director, builder, leaving]);
  const { id } = await channel(undefined, own);
  await openAs(page, leaving.persona, id);
  await mentionIn(page, field(page), "bim", "Bima Builder");
  await page.keyboard.type("@");
  await expect(option(page, "Dewi Director")).toBeVisible();
  await removeFromTeam(own, leaving.id);
  await comeBack(page);
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(list(page)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Bima Builder");
  await expect(page.locator("main")).not.toContainText("Dewi Director");
  await expect(heading(page)).toBeFocused();
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("390 px: a tap picks and keeps the focus, targets have 44 px, and the list fits above a keyboard", async ({ page }) => {
    const { id, rootId } = await channel();
    await openAs(page, director.persona, id, TABS);
    expect(Math.min(...Object.values((await manage(page).boundingBox())!).slice(2))).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    await field(page).tap();
    await page.keyboard.type("@");
    await expect(list(page).getByRole("option")).toHaveCount(4);
    // What is left of the screen over a keyboard.
    for (const height of [TABS.height, 420]) {
      await page.setViewportSize({ width: TABS.width, height });
      await field(page).evaluate((element) => element.scrollIntoView({ block: "nearest" }));
      await expect(list(page)).toBeInViewport({ ratio: 1 });
      const [listBox, fieldBox] = [(await list(page).boundingBox())!, (await field(page).boundingBox())!];
      expect(listBox.y + listBox.height, `${height}`).toBeLessThanOrEqual(fieldBox.y);
      expect(listBox.height, `${height}`).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
      expect(await pageOverflow(page)).toBe(0);
    }
    await page.setViewportSize(TABS);
    for (const box of await list(page).getByRole("option").all()) {
      expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    }
    await option(page, "Bima Builder").tap();
    await expect(field(page)).toHaveValue("@Bima Builder ");
    await expect(field(page)).toBeFocused();
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await expect.poll(async () => (await messagesOf(id)).at(-1)!.mentions.map((person) => person.id)).toEqual([builder.id]);

    await page.goto(roomPath(id, `?thread=${rootId}`));
    await replyField(page).tap();
    await page.keyboard.type("@sar");
    await option(page, "Sari Staff").tap();
    await expect(replyField(page)).toHaveValue("@Sari Staff ");
    await expect(replyField(page)).toBeFocused();
  });
});

test("UI gate and evidence at 390, 1366 and 1536 px", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectUnexpectedPageErrors(page);
  /** `open` is what the snapshot is about; a resize must not close it. */
  async function snapshot(name: string, open: Locator, evidence: readonly number[] = []): Promise<void> {
    for (const viewport of GATE_VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      });
      expect(await pageOverflow(page), `${name} ${viewport.width}`).toBe(0);
      await expect(open, `${name} ${viewport.width}`).toBeInViewport({ ratio: 1 });
      if (name.startsWith("mention-")) {
        // The label of the field is whole while the list is open.
        const label = page.locator("[data-slot=message-composer]:has([role=listbox]) label");
        const [above, below] = [(await open.boundingBox())!, (await label.boundingBox())!];
        expect(above.y + above.height, `${name} ${viewport.width}`).toBeLessThanOrEqual(below.y);
      }
      await saveUiGateSnapshot(page, GATE_GROUP, name);
      if (EVIDENCE_DIR && evidence.includes(viewport.width)) {
        await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: false });
      }
    }
    await page.setViewportSize(DESKTOP);
  }
  const long = await channel(`${LONG_CHANNEL_NAME} ${shortId()}`);
  await openAs(page, director.persona, long.id);
  await expect(manage(page)).toBeVisible();
  await snapshot("long-name", manage(page), [TABS.width]);
  await choose(page, "Archive");
  await expect(archiveDialog(page)).toBeVisible();
  await snapshot("archive-long-name", archiveDialog(page), [TABS.width]);
  await page.keyboard.press("Escape");

  const { id, rootId, version } = await channel(`Paper samples ${shortId()}`);
  await openAs(page, director.persona, id);
  await manage(page).click();
  await expect(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  await snapshot("menu", page.getByRole("menu"), [TABS.width, DESKTOP.width]);
  await page.keyboard.press("Escape");
  await choose(page, "Archive");
  await expect(archiveDialog(page)).toBeVisible();
  await snapshot("archive", archiveDialog(page), [DESKTOP.width]);
  await page.keyboard.press("Escape");
  await choose(page, "Rename");
  await expect(renameDialog(page)).toBeVisible();
  await snapshot("rename", renameDialog(page), [TABS.width]);
  await nameField(page).fill(`Paper and card ${shortId()}`);
  await changeRoom(anaCto.persona, id, { name: `Card samples ${shortId()}`, expectedVersion: version });
  await page.keyboard.press("Enter");
  await expect(step(page)).toBeVisible();
  await snapshot("rename-conflict", step(page), [TABS.width, DESKTOP.width]);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(manage(page)).toBeFocused();

  await mentionIn(page, field(page), "ana", /CTO/);
  await field(page).pressSequentially("please check with @");
  await expect(list(page).getByRole("option")).toHaveCount(4);
  await snapshot("mention-list", list(page), [TABS.width, DESKTOP.width, GATE_VIEWPORTS[2].width]);
  await page.goto(roomPath(id, `?thread=${rootId}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await replyField(page).pressSequentially("@");
  await expect(list(page).getByRole("option")).toHaveCount(4);
  await snapshot("mention-thread", list(page), [TABS.width, DESKTOP.width]);
  expect(errors).toEqual([]);
});
