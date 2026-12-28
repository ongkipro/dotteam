import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";
import type { TaskAudienceResponse } from "@dotteam/shared/contracts/conversations";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId } from "./member-admin-fixture";
import {
  capabilitiesAnswer,
  closeProject,
  comeBack,
  createMessagesFixture,
  DESKTOP,
  errorEnvelope,
  forgetChannelLimit,
  forgetSendLimit,
  GATE_VIEWPORTS,
  invite,
  MESSAGES_PAGE,
  openRoom,
  orderSaves,
  post,
  recordApi,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  storedSavers,
  storedTasksOf,
  storedTexts,
  TABS,
  taskCount,
  untilListRead,
  withApi,
  type MessagesFixture,
} from "./messages-fixture";

// TASK-116 (UI-11, AC-25, `HM-R5`): tasks from messages, private saves and the
// ways back, journeys 04 and 12, against the real Worker. A mocked answer
// stands only for a lost one or for a feature that is off.
// `gate:message-task-bridge` gates the snapshots.

const GATE_GROUP = "message-task-bridge";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.MESSAGE_TASK_BRIDGE_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;
const SAVED_PAGE = `${MESSAGES_PAGE}/saved`;

let fixture: MessagesFixture;

// In order in one worker; a failed test does not hold back the others.
test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  fixture = await createMessagesFixture();
});

const roomPath = (id: string, search = "") => `${MESSAGES_PAGE}/${id}${search}`;
const tasksPath = (projectId: string) => `/api/v1/projects/${projectId}/tasks`;
const audiencePath = (projectId: string) => `/api/v1/projects/${projectId}/task-audience`;
const savePath = (messageId: string) => `/api/v1/messages/${messageId}/save`;
const roomPane = (page: Page): Locator => page.locator("section[data-room-state]");
const threadPane = (page: Page): Locator => page.locator("[data-slot=thread-pane]");
const messageIn = (scope: Locator, id: string): Locator => scope.locator(`[data-message-id="${id}"]`);
const actionsOf = (message: Locator): Locator => message.getByRole("button", { name: /^Actions for the message/ });
const chipsOf = (message: Locator): Locator => message.locator("[data-slot=message-task]");
const savedMark = (message: Locator): Locator => message.locator("[data-slot=message-saved]");
const form = (page: Page): Locator => page.locator("[data-slot=create-task-dialog]");
const audience = (page: Page): Locator => form(page).locator("[data-slot=task-audience]");
const confirmBox = (page: Page): Locator => form(page).getByRole("checkbox", { name: "I checked who will see this task." });
const projectField = (page: Page): Locator => form(page).getByRole("combobox", { name: "Project" });
const titleField = (page: Page): Locator => form(page).getByRole("textbox", { name: "Title" });
const button = (page: Page, name: string): Locator => form(page).getByRole("button", { name, exact: true });
const savedRow = (page: Page, id: string): Locator => page.locator(`[data-saved-message="${id}"]`);
const savedHeading = (page: Page): Locator => page.getByRole("heading", { name: "Saved", exact: true });
const search = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);
const pageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

/** Chooses one entry of the menu of a message. */
async function chooseAction(page: Page, message: Locator, name: string): Promise<void> {
  await message.hover();
  await actionsOf(message).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function menuOf(page: Page, message: Locator): Promise<string[]> {
  await message.hover();
  await actionsOf(message).click();
  const names = await page.getByRole("menuitem").allTextContents();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return names;
}

async function chooseProject(page: Page, name: string): Promise<void> {
  await projectField(page).click();
  await page.getByRole("option", { name, exact: true }).click();
}

/** Every request that would create a task, in order. */
function recordCreates(page: Page): { key: string | undefined; body: Record<string, unknown> }[] {
  const sent: { key: string | undefined; body: Record<string, unknown> }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !/^\/api\/v1\/projects\/[^/]+\/tasks$/.test(new URL(request.url()).pathname)) return;
    sent.push({ key: request.headers()["idempotency-key"], body: request.postDataJSON() as Record<string, unknown> });
  });
  return sent;
}

function onCreate(page: Page, projectId: string, handle: (route: Route) => Promise<void>, times = 1): Promise<unknown> {
  return page.route(
    (url) => url.pathname === tasksPath(projectId),
    (route) => (route.request().method() === "POST" ? handle(route) : route.fallback()),
    { times },
  );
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

const PHRASE = "The banner loses its last line on small phones.";

/** A new channel of the design team with messages of the colleague. */
async function channelWith(...texts: string[]): Promise<{ roomId: string; name: string; ids: string[] }> {
  await forgetChannelLimit(fixture.directorId);
  await forgetSendLimit(fixture.colleagueId);
  const name = `Bridge ${shortId()}`;
  const room = await withApi(fixture.director, (api) => openRoom(api, { kind: "team", teamId: fixture.team.id, name }));
  const ids = await withApi(fixture.colleague, async (api) => {
    const posted: string[] = [];
    for (const text of texts) posted.push(await post(api, room.id, text));
    return posted;
  });
  return { roomId: room.id, name, ids };
}

/**
 * An own team with the Staff member and the given person, a channel with one message, and a project of that
 * team. The text is in no other room, so its absence from the page means something.
 */
async function ownTeam(persona: Persona) {
  const text = `Only here ${shortId()}: the banner loses its last line.`;
  return withApi(OWNER_PERSONA, async (owner) => {
    const personId = await withApi(persona, userIdOf);
    const ownerId = await userIdOf(owner);
    let team = await createTeam(owner, `Own ${shortId()}`);
    for (const id of [fixture.staffId, personId]) team = await addTeamMember(owner, team, id);
    const project = await createProject(owner, { name: `Own project ${shortId()}`, teamIds: [team.id], ownerUserId: ownerId });
    const room = await openRoom(owner, { kind: "team", teamId: team.id, name: `Own channel ${shortId()}` });
    const messageId = await withApi(persona, (api) => post(api, room.id, text));
    // Another spec of the same shard has the whole hourly limit of the owner.
    await forgetChannelLimit(ownerId);
    return { team, personId, project, roomId: room.id, roomName: room.name, messageId, text };
  });
}

/** The page comes to the front and reads what it still refreshes, but asks for nothing that `gone` names. */
async function expectNoReadOf(page: Page, gone: RegExp): Promise<void> {
  const calls = recordApi(page);
  await untilListRead(page, () => comeBack(page));
  expect(calls.filter((call) => gone.test(call))).toEqual([]);
}

async function save(persona: Persona, ...ids: string[]): Promise<void> {
  await withApi(persona, async (api) => {
    for (const id of ids) {
      const response = await api.put(savePath(id), { headers: commandHeaders() });
      expect(response.status(), await response.text()).toBe(200);
    }
  });
}

/** A task made from a message through the API, as the form does it. */
async function linkTask(persona: Persona, projectId: string, messageId: string, title: string): Promise<string> {
  return withApi(persona, async (api) => {
    const asked = await api.get(`${audiencePath(projectId)}?sourceMessageId=${messageId}`);
    const { audienceRevision } = (await asked.json()) as TaskAudienceResponse;
    const response = await api.post(tasksPath(projectId), {
      headers: commandHeaders(),
      data: { title, sourceMessageId: messageId, audienceRevision },
    });
    expect(response.status(), await response.text()).toBe(201);
    return ((await response.json()) as { task: { id: string } }).task.id;
  });
}

test("journey 04 by keyboard at 1366 px: message, audience, one task, assignment after a failure, and evidence before review", async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectUnexpectedPageErrors(page);
  const { roomId, name, ids } = await channelWith("Hello all.", PHRASE);
  const messageId = ids[1]!;
  const sent = recordCreates(page);
  await openAs(page, fixture.director, roomPath(roomId, "?from=inbox"));
  const message = messageIn(roomPane(page), messageId);
  await actionsOf(message).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Create task" }).focus();
  await page.keyboard.press("Enter");
  await expect(form(page)).toBeVisible();
  // It starts empty, and the message stands apart from the fields.
  await expect(titleField(page)).toHaveValue("");
  await expect(form(page).getByRole("textbox", { name: /^Description/ })).toHaveValue("");
  await expect(form(page).locator("[data-slot=task-source-preview]")).toContainText(PHRASE);
  await expect(audience(page)).toContainText("Choose a project first.");

  // Nothing goes out without a project, a title and a confirmed audience.
  await button(page, "Create task").focus();
  await page.keyboard.press("Enter");
  await expect(form(page).getByText("Choose a project.", { exact: true })).toBeVisible();
  await expect(projectField(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: fixture.project.name, exact: true }).press("Enter");
  await expect(audience(page)).toContainText(`4 people who see the project ${fixture.project.name} will see the task`);
  await expect(audience(page)).toContainText(`The message stays in ${name}. Only its 3 people can open it from the task.`);
  // Counts, never who: no person and no other room.
  for (const other of [fixture.staff.name, fixture.director.name, "Bima", fixture.team.name, fixture.review.name]) {
    await expect(audience(page)).not.toContainText(other);
  }
  await titleField(page).fill("Fix the banner text");
  await page.keyboard.press("Enter");
  await expect(form(page).getByText("Confirm that you checked who will see the task.")).toBeVisible();
  await expect(confirmBox(page)).toBeFocused();
  expect(sent).toEqual([]);
  await page.keyboard.press("Space");
  await expect(confirmBox(page)).toBeChecked();
  await titleField(page).press("Enter");

  await expect(form(page)).toHaveAttribute("data-task-step", "created");
  await expect(form(page).getByRole("link", { name: "Open task" })).toBeFocused();
  const [task, ...more] = await storedTasksOf(messageId);
  expect(more).toEqual([]);
  expect(task).toMatchObject({ title: "Fix the banner text", description: "", project_id: fixture.project.id });
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent[0]!.body)).not.toContain("banner loses");
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect(actionsOf(message)).toBeFocused();
  await expect(chipsOf(message)).toHaveCount(1);
  await expect(chipsOf(message)).toContainText("Fix the banner text");
  await expect(chipsOf(message)).toContainText("Backlog");

  await chipsOf(message).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/tasks/${task!.id}$`));
  const detail = page.locator("[data-task-detail=page]");
  await expect(detail.locator("[data-task-source=linked]")).toContainText(`Created from a message in ${name}.`);
  await expect(detail).not.toContainText(PHRASE);

  // A failed assignment changes nothing, and its repeat makes no second task.
  const before = await taskCount(fixture.project.id);
  await detail.locator("[data-task-action=assign]").click();
  const assign = page.getByRole("dialog", { name: "Assign task" });
  await assign.getByRole("combobox", { name: "New assignee" }).fill("Dewi");
  await page.getByRole("option", { name: /Dewi/ }).click();
  await page.route(`**/api/v1/tasks/${task!.id}/assignee`, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")), { times: 1 });
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign.getByRole("alert")).toBeVisible();
  await assign.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(assign).toHaveCount(0);
  await expect(detail).toContainText("Dewi Director");
  expect(await taskCount(fixture.project.id)).toBe(before);
  for (const step of ["ready", "in_progress"]) {
    await detail.locator(`[data-task-action=${step}]`).click();
    await page.getByRole("dialog").locator("button[type=submit]").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await expect(detail.locator("[data-task-action=in_review]")).toBeDisabled();
  await expect(detail.locator("[data-task-submit-reason]")).toBeVisible();

  // Back finds the message and the way the room was opened.
  await page.goBack();
  await expect(messageIn(roomPane(page), messageId)).toBeFocused();
  expect(search(page)).toEqual({ from: "inbox" });
  await expect(page.getByRole("link", { name: "Back to Inbox" })).toBeVisible();
  await expect(chipsOf(message)).toContainText("In progress");
  await page.goForward();
  await detail.getByRole("link", { name: "Open source" }).click();
  await expect(messageIn(roomPane(page), messageId)).toBeFocused();
  expect(errors).toEqual([]);
});

test("another project loads its own audience and needs its own confirmation, also on the way back", async ({ page }) => {
  const { roomId, ids } = await channelWith(PHRASE);
  const other = await withApi(OWNER_PERSONA, async (owner) => {
    const team = await addTeamMember(owner, await createTeam(owner, `Small ${shortId()}`), fixture.directorId);
    return createProject(owner, { name: `Small site ${shortId()}`, teamIds: [team.id], ownerUserId: fixture.directorId });
  });
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith("/task-audience")) asked.push(pathname);
  });
  const sent = recordCreates(page);
  await openAs(page, fixture.director, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), ids[0]!), "Create task");
  await titleField(page).fill("Check the banner");
  await chooseProject(page, fixture.project.name);
  await confirmBox(page).check();
  await form(page).getByRole("combobox", { name: "Assignee (optional)" }).fill("Sari");
  await page.getByRole("option", { name: /Sari/ }).click();
  await expect(form(page).locator("[data-create-task-field=assignee]")).toContainText("Assignee: Sari Staff");

  const held = await holdNextRequest(page, audiencePath(other.id));
  await chooseProject(page, other.name);
  await held.arrived;
  // Nothing of the first audience stands in for the second one.
  await expect(audience(page)).toContainText("Checking who will see it…");
  await expect(audience(page)).not.toContainText(fixture.project.name);
  await expect(confirmBox(page)).toHaveCount(0);
  await button(page, "Create task").click();
  await expect(audience(page)).toContainText("Wait until you see who will see the task.");
  await held.release();
  await expect(audience(page)).toContainText(`2 people who see the project ${other.name}`);
  await expect(confirmBox(page)).not.toBeChecked();
  await expect(titleField(page)).toHaveValue("Check the banner");
  // Sari does not see this project.
  await expect(form(page).locator("[data-create-task-field=assignee]")).toContainText("nobody chosen");
  await confirmBox(page).check();

  await chooseProject(page, fixture.project.name);
  await expect(audience(page)).toContainText("4 people");
  await expect(confirmBox(page)).not.toBeChecked();
  expect(asked).toEqual([audiencePath(fixture.project.id), audiencePath(other.id), audiencePath(fixture.project.id)]);
  await button(page, "Create task").click();
  await expect(confirmBox(page)).toBeFocused();
  expect(sent).toEqual([]);
  expect(await storedTasksOf(ids[0]!)).toEqual([]);
});

test("one person of the audience is replaced, the count stays: the text is kept and a new confirmation makes one task", async ({ page }) => {
  const { team, personId, project, roomId, messageId } = await ownTeam(fixture.colleague);
  const newcomer = await withApi(OWNER_PERSONA, (owner) => invite(owner, "staff", "Nia Newcomer"));
  const sent = recordCreates(page);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
  await chooseProject(page, project.name);
  await expect(audience(page)).toContainText("3 people who see");
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await form(page).getByRole("textbox", { name: /^Description/ }).fill("On three phones.");

  const smaller = await removeFromTeam(team, personId);
  const newcomerId = await withApi(newcomer, userIdOf);
  await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, smaller, newcomerId));
  const held = await holdNextRequest(page, audiencePath(project.id));
  await button(page, "Create task").click();
  await held.arrived;
  await expect(form(page).getByRole("alert")).toContainText("The audience changed, so no task was created.");
  await expect(confirmBox(page)).toHaveCount(0);
  await held.release();
  await expect(audience(page)).toContainText("3 people who see");
  await expect(audience(page)).toBeFocused();
  await expect(confirmBox(page)).not.toBeChecked();
  await expect(titleField(page)).toHaveValue("Check the banner");
  expect(await storedTasksOf(messageId)).toEqual([]);
  // Without a new confirmation nothing goes out.
  await button(page, "Create task").click();
  await expect(confirmBox(page)).toBeFocused();
  expect(sent).toHaveLength(1);
  await confirmBox(page).check();
  await button(page, "Create task").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "created");
  expect(sent).toHaveLength(2);
  // A refusal ends the request: the next one is another request.
  expect(sent[1]!.key).not.toBe(sent[0]!.key);
  expect(sent[1]!.body.audienceRevision).not.toBe(sent[0]!.body.audienceRevision);
  expect((await storedTasksOf(messageId)).map(({ title, description }) => [title, description])).toEqual([
    ["Check the banner", "On three phones."],
  ]);
});

test("a smaller audience: the refused form shows the new number, not the old one meanwhile", async ({ page }) => {
  const { team, personId, project, roomId, messageId } = await ownTeam(fixture.colleague);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
  await chooseProject(page, project.name);
  await expect(audience(page)).toContainText("3 people who see");
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await removeFromTeam(team, personId);
  const held = await holdNextRequest(page, audiencePath(project.id));
  await button(page, "Create task").click();
  await held.arrived;
  await expect(audience(page)).toContainText("Checking who will see it…");
  await expect(audience(page)).not.toContainText("people");
  await held.release();
  await expect(audience(page)).toContainText("2 people who see");
  await expect(confirmBox(page)).not.toBeChecked();
  await expect(titleField(page)).toHaveValue("Check the banner");
  expect(await storedTasksOf(messageId)).toEqual([]);
  await confirmBox(page).check();
  await button(page, "Create task").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "created");
  expect(await storedTasksOf(messageId)).toHaveLength(1);
});

test("projects that could not be loaded: Try again keeps the focus and hands it to the choice", async ({ page }) => {
  test.setTimeout(60_000);
  const { roomId, ids } = await channelWith(PHRASE);
  await page.route("**/api/v1/projects?*", (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), ids[0]!), "Create task");
  const again = button(page, "Try again");
  await expect(again).toBeVisible({ timeout: 30_000 });
  await again.press("Enter");
  await expect(again).toHaveAttribute("aria-disabled", "true");
  await expect(again).toBeFocused();
  await expect(again).toHaveAttribute("aria-disabled", "false", { timeout: 30_000 });
  await page.unrouteAll();
  await again.press("Enter");
  await expect(projectField(page)).toBeFocused();
  await expect(projectField(page)).toHaveText("Choose a project");
});

test("a closed project is no first choice, also while the projects load and when they cannot be loaded", async ({ page }) => {
  test.setTimeout(60_000);
  const { id, roomId } = fixture.closedProject;
  const calls = recordApi(page);
  const sent = recordCreates(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/v1/projects?*", async (route) => {
    await held;
    return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")).catch(() => undefined);
  });
  try {
    await openAs(page, fixture.staff, roomPath(roomId));
    await chooseAction(page, roomPane(page).getByRole("article").first(), "Create task");
    await expect(audience(page)).toContainText("Choose a project first.");
    await titleField(page).fill("Pack the samples");
  } finally {
    answer();
  }
  await expect(button(page, "Try again")).toBeVisible({ timeout: 30_000 });
  await expect(audience(page)).toContainText("Choose a project first.");
  await expect(confirmBox(page)).toHaveCount(0);
  await button(page, "Create task").click();
  await expect(form(page)).toContainText("Choose a project.");
  // Nor once the projects are there.
  await page.unrouteAll();
  await button(page, "Try again").click();
  await expect(projectField(page)).toHaveText("Choose a project");
  await expect(audience(page)).toContainText("Choose a project first.");
  await expect(confirmBox(page)).toHaveCount(0);
  await button(page, "Create task").click();
  await expect(form(page)).toContainText("Choose a project.");
  expect(sent).toEqual([]);
  expect(calls.filter((call) => call.endsWith(audiencePath(id)))).toEqual([]);
});

test("a failed question about the features leaves an open form its message, and a task its source", async ({ page }) => {
  test.setTimeout(90_000);
  const { roomId, ids } = await channelWith(PHRASE);
  const taskId = await linkTask(fixture.staff, fixture.project.id, ids[0]!, "Linked, features unknown");
  await page.clock.install();
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), ids[0]!), "Create task");
  await titleField(page).fill("Check the banner");
  await failFeatures(page);
  await expect(form(page)).toContainText(PHRASE);
  await expect(form(page)).not.toHaveAttribute("data-task-step", "gone");
  await expect(titleField(page)).toHaveValue("Check the banner");
  await expect(button(page, "Create task")).toBeEnabled();

  await page.unrouteAll();
  await page.goto(`/app/tasks/${taskId}`);
  await expect(page.locator("[data-task-source=linked]")).toBeVisible();
  await failFeatures(page);
  await expect(page.locator("[data-task-source=linked]")).toBeVisible();
});

test("an audience that could not be checked again confirms nothing", async ({ page }) => {
  test.setTimeout(60_000);
  const { project, roomId, messageId } = await ownTeam(fixture.colleague);
  const sent = recordCreates(page);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
  await chooseProject(page, project.name);
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await page.route(`**${audiencePath(project.id)}?*`, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await comeBack(page);
  await expect(audience(page)).toContainText("Who will see the task could not be checked.", { timeout: 30_000 });
  await button(page, "Create task").click();
  await expect(audience(page)).toContainText("Wait until you see who will see the task.");
  await expect(audience(page)).toBeFocused();
  expect(sent).toEqual([]);
  await page.unrouteAll();
  await audience(page).getByRole("button", { name: "Try again" }).press("Enter");
  await expect(audience(page)).toContainText("3 people who see");
  await expect(audience(page)).toBeFocused();
  // Without a network the check waits, and what it said before counts as little.
  await page.context().setOffline(true);
  await comeBack(page);
  await expect(audience(page)).toContainText("Who will see the task could not be checked.");
  await button(page, "Create task").click();
  await expect(audience(page)).toContainText("Wait until you see who will see the task.");
  expect(sent).toEqual([]);
  await page.context().setOffline(false);
  await expect(audience(page)).toContainText("3 people who see");
});

test("the room turns to oversight while the form is open: nothing can be sent, text and focus stay", async ({ page }) => {
  const { team, project, roomId, messageId, text } = await ownTeam(fixture.colleague);
  const ownerId = await withApi(OWNER_PERSONA, userIdOf);
  const joined = await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, team, ownerId));
  await openAs(page, OWNER_PERSONA, roomPath(roomId, `?thread=${messageId}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await chooseAction(page, messageIn(roomPane(page).locator("[data-slot=message-stream]").first(), messageId), "Create task");
  await chooseProject(page, project.name);
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await removeFromTeam(joined, ownerId);
  await comeBack(page);
  await expect(form(page)).toHaveAttribute("data-task-step", "gone");
  await expect(titleField(page)).toBeFocused();
  await expect(titleField(page)).toHaveValue("Check the banner");
  await expect(form(page)).not.toContainText(text);
  await expect(button(page, "Create task")).toBeDisabled();
  await button(page, "Close").click();
  // It was opened in the room, so the thread beside it gets no focus.
  await expect(page.locator("#messages-room-heading")).toBeFocused();
  expect(await storedTasksOf(messageId)).toEqual([]);
});

test("the message leaves the room beside an open thread: closing the form leads to the room, not into the thread", async ({ page }) => {
  const { roomId, ids } = await channelWith("Before it.", PHRASE, "After it.");
  await openAs(page, fixture.staff, roomPath(roomId, `?thread=${ids[0]}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  const message = messageIn(roomPane(page), ids[1]!);
  await chooseAction(page, message, "Create task");
  // The room no longer has the message, the reader is still a member.
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/${roomId}/messages` && !url.searchParams.has("rootId"),
    async (route) => {
      const response = await route.fetch();
      const history = (await response.json()) as { items: { id: string }[] };
      await route.fulfill({ response, json: { ...history, items: history.items.filter(({ id }) => id !== ids[1]) } });
    },
  );
  await comeBack(page);
  await expect(form(page)).toHaveAttribute("data-task-step", "gone");
  await expect(message).toHaveCount(0);
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  await button(page, "Close").click();
  await expect(page.locator("#messages-room-heading")).toBeFocused();
});

for (const isSent of [false, true]) {
  const state = isSent ? "with an answer that was lost" : "before anything was sent";
  test(`the room alone says that it is oversight now, ${state}: the form is closed off, the text stays`, async ({ page }) => {
    const { team, project, roomId, messageId, text } = await ownTeam(fixture.colleague);
    const ownerId = await withApi(OWNER_PERSONA, userIdOf);
    const joined = await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, team, ownerId));
    const sent = recordCreates(page);
    await openAs(page, OWNER_PERSONA, roomPath(roomId));
    await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
    await chooseProject(page, project.name);
    await confirmBox(page).check();
    await titleField(page).fill("Check the banner");
    if (isSent) {
      await onCreate(page, project.id, (route) => route.abort("connectionreset"));
      await button(page, "Create task").click();
      await expect(form(page)).toHaveAttribute("data-task-step", "unknown");
    }
    await removeFromTeam(joined, ownerId);
    // The list of rooms gives no answer, so nothing but the room tells it.
    await page.route((url) => url.pathname === ROOMS_API, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === `${ROOMS_API}/${roomId}`);
    await comeBack(page);
    expect(await (await answered).json()).toMatchObject({ conversation: { access: "oversight" } });
    await expect(form(page)).toHaveAttribute("data-task-step", "gone");
    await expect(form(page)).not.toContainText(text);
    await expect(form(page).getByText("may exist already")).toHaveCount(isSent ? 1 : 0);
    await expect(titleField(page)).toHaveValue("Check the banner");
    await expect(titleField(page)).toBeEnabled();
    await expect(form(page).locator("button[type=submit]")).toBeDisabled();
    expect(sent).toHaveLength(isSent ? 1 : 0);
    await button(page, "Close").click();
    await expect(form(page)).toHaveCount(0);
    expect(await storedTasksOf(messageId)).toEqual([]);
  });
}

test("a changed audience that comes in by itself takes the confirmation away", async ({ page }) => {
  const { team, personId, project, roomId, messageId } = await ownTeam(fixture.colleague);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
  await chooseProject(page, project.name);
  await confirmBox(page).check();
  await removeFromTeam(team, personId);
  await comeBack(page);
  await expect(audience(page)).toContainText("2 people who see");
  await expect(confirmBox(page)).not.toBeChecked();
});

test("a lost answer: the form is locked, also when it is opened again, and the same request finds the one task", async ({ page }) => {
  const { roomId, ids } = await channelWith(PHRASE);
  const messageId = ids[0]!;
  const message = messageIn(roomPane(page), messageId);
  const sent = recordCreates(page);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, message, "Create task");
  await chooseProject(page, fixture.project.name);
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  // The Worker stores the task, and its answer never arrives.
  await onCreate(page, fixture.project.id, async (route) => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  });
  // Two quick clicks are one request.
  await button(page, "Create task").dblclick();
  await expect(form(page)).toHaveAttribute("data-task-step", "unknown");
  await expect(form(page).getByRole("alert")).toContainText("The task may exist already.");
  await expect(titleField(page)).toBeDisabled();
  await expect(titleField(page)).toHaveValue("Check the banner");
  await expect(projectField(page)).toBeDisabled();
  await expect(button(page, "Check again")).toBeFocused();
  expect(sent).toHaveLength(1);

  await button(page, "Close").click();
  await expect(actionsOf(message)).toBeFocused();
  await chooseAction(page, message, "Create task");
  await expect(form(page)).toHaveAttribute("data-task-step", "unknown");
  await expect(titleField(page)).toHaveValue("Check the banner");
  // An outage says nothing about the first request either.
  await onCreate(page, fixture.project.id, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await button(page, "Check again").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "unknown");
  await button(page, "Check again").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "created");
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
  expect(await storedTasksOf(messageId)).toHaveLength(1);
  await button(page, "Close").click();
  await expect(chipsOf(message)).toHaveCount(1);
  // The next one from the same message is a new task on purpose, and starts empty.
  await chooseAction(page, message, "Create task");
  await expect(form(page)).toHaveAttribute("data-task-step", "form");
  await expect(titleField(page)).toHaveValue("");
  await expect(titleField(page)).toBeEnabled();
});

test("a refused field and a project that closed keep the text; closing the form keeps it too", async ({ page }) => {
  const { team, project, roomId, messageId } = await ownTeam(fixture.colleague);
  const message = messageIn(roomPane(page), messageId);
  const sent = recordCreates(page);
  await openAs(page, fixture.staff, roomPath(roomId));
  await chooseAction(page, message, "Create task");
  await chooseProject(page, project.name);
  await confirmBox(page).check();
  await button(page, "Create task").click();
  await expect(titleField(page)).toBeFocused();
  await expect(titleField(page)).toHaveAttribute("aria-invalid", "true");
  expect(sent).toEqual([]);
  await titleField(page).fill("Check the banner");
  await page.keyboard.press("Escape");
  await expect(actionsOf(message)).toBeFocused();
  await chooseAction(page, message, "Create task");
  await expect(titleField(page)).toHaveValue("Check the banner");
  // A confirmation belongs to the moment it was given.
  await expect(confirmBox(page)).not.toBeChecked();
  await confirmBox(page).check();
  // Closed after the confirmation: it is no choice any more.
  await closeProject(project.id);
  await button(page, "Create task").click();
  await expect(form(page).getByText("This project is closed now. Choose another one.")).toBeVisible();
  await expect(projectField(page)).toHaveText("Choose a project");
  await expect(titleField(page)).toHaveValue("Check the banner");
  await expect(titleField(page)).toBeEnabled();
  // Closed before the confirmation, while the list still offers it.
  const late = await withApi(OWNER_PERSONA, async (owner) =>
    createProject(owner, { name: `Late ${shortId()}`, teamIds: [team.id], ownerUserId: await userIdOf(owner) }),
  );
  await button(page, "Cancel").click();
  await chooseAction(page, message, "Create task");
  await expect(projectField(page)).toBeEnabled();
  await closeProject(late.id);
  await chooseProject(page, late.name);
  await confirmBox(page).check();
  await button(page, "Create task").click();
  await expect(form(page).getByText("This project is closed now. Choose another one.")).toBeVisible();
  await expect(projectField(page)).toBeFocused();
  await expect(titleField(page)).toHaveValue("Check the banner");
  expect(await taskCount(late.id)).toBe(0);
  expect(await storedTasksOf(messageId)).toEqual([]);
  expect(await taskCount(project.id)).toBe(0);
});

test("the message goes out of reach while the form is open: its preview goes, nothing can be sent, the text stays", async ({ page }) => {
  const { team, personId, project, roomId, roomName, messageId, text } = await ownTeam(fixture.colleague);
  const sent = recordCreates(page);
  await openAs(page, fixture.colleague, roomPath(roomId));
  await chooseAction(page, messageIn(roomPane(page), messageId), "Create task");
  await chooseProject(page, project.name);
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await removeFromTeam(team, personId);
  // The refusal itself tells it, before any refresh.
  await button(page, "Create task").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "gone");
  expect(sent).toHaveLength(1);
  await expect(button(page, "Close")).toBeFocused();
  await expect(form(page).locator("[data-slot=task-source-preview], [data-slot=task-audience]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(text);
  await expect(form(page)).not.toContainText(roomName);
  await expect(button(page, "Create task")).toBeDisabled();
  await expect(titleField(page)).toHaveValue("Check the banner");
  await titleField(page).press("Enter");
  expect(sent).toHaveLength(1);
  await expectNoReadOf(page, new RegExp(`${roomId}|/task-audience$`));
  await button(page, "Close").click();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("#messages-room-heading")).toBeFocused();
  expect(await storedTasksOf(messageId)).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("390 px: a task from a reply in its thread, and back to that reply", async ({ page }) => {
    const { roomId, ids } = await channelWith("Which phones do we test?");
    const replyId = await withApi(fixture.colleague, (api) => post(api, roomId, PHRASE, ids[0]!));
    await openAs(page, fixture.staff, roomPath(roomId, `?thread=${ids[0]}`), TABS);
    const reply = messageIn(threadPane(page), replyId);
    await actionsOf(reply).tap();
    await page.getByRole("menuitem", { name: "Create task" }).tap();
    await projectField(page).tap();
    await page.getByRole("option", { name: fixture.project.name, exact: true }).tap();
    await expect(confirmBox(page)).toBeVisible();
    for (const control of [projectField(page), confirmBox(page), titleField(page), button(page, "Cancel"), button(page, "Create task")]) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    }
    expect(await pageOverflow(page)).toBe(0);
    await confirmBox(page).tap();
    await titleField(page).fill("Test three phones");
    // With the keyboard up the buttons stay in reach.
    await page.setViewportSize({ width: TABS.width, height: 460 });
    await expect(button(page, "Create task")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(TABS);
    await button(page, "Create task").tap();
    await form(page).getByRole("button", { name: "Close" }).tap();
    await expect(actionsOf(reply)).toBeFocused();
    const box = (await chipsOf(reply).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    await chipsOf(reply).tap();
    await page.getByRole("link", { name: "Open source" }).tap();
    await expect(reply).toBeFocused();
    expect(search(page)).toEqual({ thread: ids[0], at: replyId });
  });

  test("390 px, journey 12: save, open the original, come back to its row, remove it", async ({ page }) => {
    const { roomId, name, ids } = await channelWith("Hello all.", PHRASE);
    await openAs(page, fixture.staff, roomPath(roomId), TABS);
    for (const id of ids) {
      const message = messageIn(roomPane(page), id);
      await actionsOf(message).tap();
      await page.getByRole("menuitem", { name: "Save", exact: true }).tap();
      await expect(savedMark(message)).toBeVisible();
      await expect(actionsOf(message)).toBeFocused();
    }
    await orderSaves(fixture.staffId, ids);
    expect(await storedSavers(ids[1]!)).toEqual([fixture.staffId]);

    await page.getByRole("link", { name: "Back to all conversations" }).tap();
    const link = page.getByRole("link", { name: "Saved", exact: true });
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    await link.tap();
    await expect(savedHeading(page)).toBeFocused();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    // Latest save first.
    await expect(page.locator("[data-slot=saved-message]")).toHaveCount(2);
    expect(await page.locator("[data-saved-message]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-saved-message")))).toEqual([
      ids[1],
      ids[0],
    ]);
    await expect(savedRow(page, ids[1]!)).toContainText(name);
    await expect(savedRow(page, ids[1]!)).toContainText(PHRASE);
    expect(await pageOverflow(page)).toBe(0);

    await savedRow(page, ids[0]!).getByRole("link").tap();
    await expect(messageIn(roomPane(page), ids[0]!)).toBeFocused();
    await page.getByRole("link", { name: "Back to Saved" }).tap();
    await expect(savedRow(page, ids[0]!).getByRole("link")).toBeFocused();
    await savedRow(page, ids[0]!).getByRole("link").tap();
    await page.goBack();
    await expect(savedRow(page, ids[0]!).getByRole("link")).toBeFocused();

    const remove = savedRow(page, ids[1]!).getByRole("button", { name: /^Remove/ });
    expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    await remove.tap();
    await expect(savedRow(page, ids[1]!)).toHaveCount(0);
    await expect(savedRow(page, ids[0]!).getByRole("link")).toBeFocused();
    await savedRow(page, ids[0]!).getByRole("button", { name: /^Remove/ }).tap();
    await expect(page.getByText("Nothing saved.", { exact: true })).toBeVisible();
    await expect(savedHeading(page)).toBeFocused();
    // Only the pointers went.
    expect(await storedSavers(ids[1]!)).toEqual([]);
    expect(await storedTexts(roomId)).toEqual(["Hello all.", PHRASE]);
    await page.goto(roomPath(roomId));
    await expect(messageIn(roomPane(page), ids[1]!)).toContainText(PHRASE);
    await expect(savedMark(roomPane(page))).toHaveCount(0);
  });
});

test("a save is private, does not claim what failed, and is removed in the room as well", async ({ page }) => {
  const { roomId, ids } = await channelWith(PHRASE);
  const message = messageIn(roomPane(page), ids[0]!);
  await openAs(page, fixture.staff, roomPath(roomId));
  await expect(message).toBeVisible();
  await page.route(`**${savePath(ids[0]!)}`, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")), { times: 1 });
  await chooseAction(page, message, "Save");
  await expect(page.getByText("No confirmation came back. Try again; a repeat changes nothing more.")).toBeVisible();
  await expect(savedMark(message)).toHaveCount(0);
  // Stored, but the answer is lost: the room shows what is true.
  await page.route(
    `**${savePath(ids[0]!)}`,
    async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await chooseAction(page, message, "Save");
  await expect(savedMark(message)).toBeVisible();
  await signIn(page.context(), fixture.colleague);
  await page.goto(roomPath(roomId));
  await expect(message).toBeVisible();
  await expect(savedMark(message)).toHaveCount(0);
  await page.goto(SAVED_PAGE);
  await expect(page.locator("[data-saved-state=empty]")).toBeVisible();
  await signIn(page.context(), fixture.staff);
  await page.goto(roomPath(roomId));
  await chooseAction(page, message, "Remove from Saved");
  await expect(savedMark(message)).toHaveCount(0);
  expect(await storedSavers(ids[0]!)).toEqual([]);
});

test("a save refused because the access ended clears the room at once", async ({ page }) => {
  const { team, personId, roomId, roomName, messageId, text } = await ownTeam(fixture.colleague);
  await openAs(page, fixture.colleague, roomPath(roomId));
  const message = messageIn(roomPane(page), messageId);
  await expect(message).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Conversations" })).toContainText(text);
  await removeFromTeam(team, personId);
  await chooseAction(page, message, "Save");
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "denied");
  await expect(page.locator("body")).not.toContainText(text);
  await expect(page.locator("body")).not.toContainText(roomName);
  await expectNoReadOf(page, new RegExp(roomId));
  expect(await storedSavers(messageId)).toEqual([]);
});

test("a saved message whose access ended leaves the list, and does not come back from the cache", async ({ page }) => {
  const own = await ownTeam(fixture.colleague);
  const { ids } = await channelWith("This one stays.");
  await save(fixture.colleague, ids[0]!, own.messageId);
  await orderSaves(fixture.colleagueId, [ids[0]!, own.messageId]);
  await openAs(page, fixture.colleague, SAVED_PAGE);
  await expect(savedRow(page, own.messageId)).toContainText(own.text);
  await expect(page.getByText("2 messages, latest first.")).toBeVisible();
  await savedRow(page, own.messageId).getByRole("link").focus();
  await removeFromTeam(own.team, own.personId);
  // The room list alone tells it: the list of saves gives no answer meanwhile.
  await page.route("**/api/v1/messages/saved", (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await comeBack(page);
  await expect(savedRow(page, own.messageId)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(own.text);
  await expect(page.locator("main")).not.toContainText(own.roomName);
  await expect(savedRow(page, ids[0]!).getByRole("link")).toBeFocused();
  await expect(page.getByText("1 message, latest first.")).toBeVisible();
  // A refresh that failed for good says so.
  await expect(page.locator("[data-slot=saved-stale]")).toBeVisible({ timeout: 30_000 });
  await page.unroute("**/api/v1/messages/saved");
  await page.goto(SAVED_PAGE);
  await expect(savedRow(page, ids[0]!)).toBeVisible();
  await expect(savedRow(page, own.messageId)).toHaveCount(0);
  await withApi(fixture.colleague, (api) => api.delete(savePath(ids[0]!), { headers: commandHeaders() }));
});

test("a removal that fails stays in the list and can be repeated; more saves load on request", async ({ page }) => {
  test.setTimeout(90_000);
  const texts = Array.from({ length: 28 }, (_, index) => `Point ${index + 1} of the list.`);
  const { ids } = await channelWith(...texts);
  await save(fixture.staff, ...ids);
  await orderSaves(fixture.staffId, ids);
  await openAs(page, fixture.staff, SAVED_PAGE);
  const rows = page.locator("[data-slot=saved-message]");
  await expect(page.getByText("28 messages, latest first.")).toBeVisible();
  const first = await rows.count();
  expect(first).toBeLessThan(28);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(28);
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);

  const latest = savedRow(page, ids.at(-1)!);
  const remove = latest.getByRole("button", { name: /^Remove/ });
  await page.route(`**${savePath(ids.at(-1)!)}`, (route) => route.abort("connectionreset"), { times: 1 });
  await remove.click();
  await expect(latest.getByRole("alert")).toBeVisible();
  await expect(latest).toBeVisible();
  await remove.click();
  await expect(latest).toHaveCount(0);
  await expect(page.getByText("27 messages, latest first.")).toBeVisible();
  // The oldest one is on the second page: the way back loads it.
  await savedRow(page, ids[0]!).getByRole("link").click();
  await expect(messageIn(roomPane(page), ids[0]!)).toBeFocused();
  await page.getByRole("link", { name: "Back to Saved" }).click();
  await expect(savedRow(page, ids[0]!).getByRole("link")).toBeFocused();
  await withApi(fixture.staff, async (api) => {
    for (const id of ids) await api.delete(savePath(id), { headers: commandHeaders() });
  });
});

test("a refusal of any page of Saved, or of the room list, clears the list and ends its refresh", async ({ page }) => {
  test.setTimeout(120_000);
  const { ids } = await channelWith(...Array.from({ length: 28 }, (_, index) => `Point ${index + 1} of the list.`));
  await save(fixture.staff, ...ids);
  await page.clock.install();
  await openAs(page, fixture.staff, MESSAGES_PAGE);
  const pane = page.locator("[data-saved-state]");
  const savedPath = "/api/v1/messages/saved";
  const answers = [errorEnvelope(403, "FORBIDDEN"), errorEnvelope(404, "NOT_FOUND")];
  for (const refused of ["next page", "first page", "room list"] as const) {
    for (const answer of answers) {
      await page.goto(SAVED_PAGE);
      await expect(pane).toHaveAttribute("data-saved-state", "ready");
      await expect(page.locator("[data-room-id]").first()).toBeVisible();
      const listPath = refused === "room list" ? ROOMS_API : savedPath;
      const reread = capabilitiesAnswer(page);
      await page.route(
        (url) => url.pathname === listPath && (refused !== "next page" || url.searchParams.has("cursor")),
        (route) => route.fulfill(answer),
      );
      if (refused === "room list") {
        // Messages goes as a whole. Coming back asked for the saved messages once, the refusal not again.
        const asked = recordApi(page);
        await comeBack(page);
        await expect(page.getByText("This page is not available.")).toBeVisible();
        await reread;
        await expect(page.locator("body")).not.toContainText("of the list.");
        await page.clock.runFor(60_000);
        expect(asked.filter((call) => call.endsWith(savedPath)).length).toBeLessThanOrEqual(1);
        // The features still say that rooms are on, and that starts no loop.
        for (const path of [ROOMS_API, `${ROOMS_API}/capabilities`]) {
          expect(asked.filter((call) => call === `GET ${path}`), path).toHaveLength(1);
        }
        page.removeAllListeners("request");
        await page.unrouteAll();
        continue;
      }
      if (refused === "next page") await page.getByRole("button", { name: "Show more" }).click();
      else await comeBack(page);
      await expect(pane).toHaveAttribute("data-saved-state", "denied");
      await expect(page.locator("[data-slot=saved-message]")).toHaveCount(0);
      await expect(pane).not.toContainText("of the list.");
      await reread;
      const calls = recordApi(page);
      await comeBack(page);
      // Longer than two refresh intervals.
      await page.clock.runFor(60_000);
      await expect(pane).toHaveAttribute("data-saved-state", "denied");
      expect(calls.filter((call) => call.endsWith(savedPath)), refused).toEqual([]);
      // The clock did move the refresh of what is still allowed.
      expect(calls.filter((call) => call === `GET ${ROOMS_API}`).length).toBeGreaterThan(0);
      page.removeAllListeners("request");
      await page.unrouteAll();
    }
  }
  await withApi(fixture.staff, async (api) => {
    for (const id of ids) await api.delete(savePath(id), { headers: commandHeaders() });
  });
});

test("an oversight channel shows no Save, no Create task and no linked task; an archived one keeps them for its members", async ({ page }) => {
  const { roomId, name, ids } = await channelWith(PHRASE);
  const taskId = await linkTask(fixture.staff, fixture.project.id, ids[0]!, "Linked and visible");
  const replyId = await withApi(fixture.colleague, (api) => post(api, roomId, "In the thread.", ids[0]!));
  await linkTask(fixture.staff, fixture.project.id, replyId, "Linked and visible too");
  await openAs(page, OWNER_PERSONA, roomPath(roomId));
  const message = messageIn(roomPane(page), ids[0]!);
  await expect(roomPane(page)).toHaveAttribute("data-room-access", "oversight");
  expect(await menuOf(page, message)).toEqual(["Copy link"]);
  await expect(chipsOf(message)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Linked and visible");
  await page.goto(roomPath(roomId, `?thread=${ids[0]}`));
  await expect(threadPane(page)).toHaveAttribute("data-thread-state", "open");
  for (const id of [ids[0]!, replyId]) {
    expect(await menuOf(page, messageIn(threadPane(page), id))).toEqual(["Copy link"]);
    await expect(chipsOf(messageIn(threadPane(page), id))).toHaveCount(0);
    await expect(savedMark(messageIn(threadPane(page), id))).toHaveCount(0);
  }
  // The task is theirs to read, its source is not a member's to open.
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/tasks/${taskId}/source`);
  await page.goto(`/app/tasks/${taskId}`);
  expect(await (await shown(page, answered)).json()).toEqual({ ok: true, source: null });
  await expect(page.locator("[data-task-state=ready]")).toBeVisible();
  await expect(page.locator("[data-task-source]")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open source" })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(name);

  await signIn(page.context(), fixture.staff);
  await page.goto(roomPath(roomId));
  await expect(chipsOf(message)).toContainText("Linked and visible");
  await page.goto(roomPath(roomId, `?thread=${ids[0]}`));
  await expect(chipsOf(messageIn(threadPane(page), replyId))).toContainText("Linked and visible too");
  await page.goto(roomPath(fixture.archived.id));
  expect(await menuOf(page, roomPane(page).getByRole("article").first())).toEqual(["Save", "Create task", "Copy link"]);
});

test("each feature that is off takes its own controls away and asks nothing", async ({ page }) => {
  const { roomId, ids } = await channelWith(PHRASE);
  const taskId = await linkTask(fixture.staff, fixture.project.id, ids[0]!, "Linked before");
  await save(fixture.staff, ids[0]!);
  const flags = { ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: true };
  const message = messageIn(roomPane(page), ids[0]!);
  await signIn(page.context(), fixture.staff);
  for (const off of ["taskLinking", "saves"] as const) {
    await page.unrouteAll();
    await page.route(`**${ROOMS_API}/capabilities`, (route) => route.fulfill({ json: { ...flags, [off]: false } }));
    const calls = recordApi(page);
    await page.goto(roomPath(roomId, "?from=saved"));
    await expect(message).toBeVisible();
    const isLinking = off !== "taskLinking";
    expect(await menuOf(page, message)).toEqual([
      "Reply in thread",
      ...(isLinking ? ["Create task"] : ["Remove from Saved"]),
      "Copy link",
    ]);
    await expect(chipsOf(message)).toHaveCount(isLinking ? 1 : 0);
    await expect(savedMark(message)).toHaveCount(isLinking ? 0 : 1);
    await expect(page.locator("[data-slot=saved-link]")).toHaveCount(isLinking ? 0 : 1);
    await expect(page.getByRole("link", { name: "Back to Saved" })).toHaveCount(isLinking ? 0 : 1);
    for (const path of [`/app/tasks/${taskId}`, `/app/projects/${fixture.project.id}/tasks?task=${taskId}`]) {
      const known = capabilitiesAnswer(page);
      await page.goto(path);
      await shown(page, known);
      await expect(page.locator("[data-task-state=ready]")).toBeVisible();
      await expect(page.locator("[data-task-source]")).toHaveCount(isLinking ? 1 : 0);
    }
    await page.goto(SAVED_PAGE);
    if (isLinking) await expect(page.getByText("This page is not available.")).toBeVisible();
    else await expect(page.locator("[data-saved-state=ready]")).toBeVisible();
    expect(calls.some((call) => call.endsWith(isLinking ? "/messages/saved" : "/source"))).toBe(false);
    page.removeAllListeners("request");
  }
  await page.unrouteAll();
  await withApi(fixture.staff, (api) => api.delete(savePath(ids[0]!), { headers: commandHeaders() }));
});

test("a task whose source is out of reach shows nothing of it; a read that failed says so", async ({ page }) => {
  // The News team sees the project, not the channel.
  const { roomId, name, ids } = await channelWith(PHRASE);
  const project = await withApi(OWNER_PERSONA, (owner) =>
    createProject(owner, {
      name: `Shared ${shortId()}`,
      teamIds: [fixture.team.id, fixture.news.team.id],
      ownerUserId: fixture.directorId,
    }),
  );
  const taskId = await linkTask(fixture.staff, project.id, ids[0]!, "Shared work");
  const source = (request: Request) => new URL(request.url()).pathname === `/api/v1/tasks/${taskId}/source`;
  await signIn(page.context(), fixture.news.lead);
  await page.setViewportSize(DESKTOP);
  const answered = page.waitForResponse((response) => source(response.request()));
  await page.goto(`/app/tasks/${taskId}`);
  expect(await (await shown(page, answered)).json()).toEqual({ ok: true, source: null });
  await expect(page.locator("[data-task-state=ready]")).toBeVisible();
  await expect(page.locator("[data-task-source]")).toHaveCount(0);
  for (const hidden of [name, roomId, ids[0]!, PHRASE, "Open source"]) expect(await page.content()).not.toContain(hidden);

  await signIn(page.context(), fixture.staff);
  const block = page.locator("[data-task-source]");
  await page.route(`**/api/v1/tasks/${taskId}/source`, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await page.goto(`/app/tasks/${taskId}`);
  await expect(block).toHaveAttribute("data-task-source", "failed", { timeout: 30_000 });
  await page.unrouteAll();
  await block.getByRole("button", { name: "Try again" }).click();
  await expect(block).toHaveAttribute("data-task-source", "linked");
  // The access ends while the task is open.
  await page.route(`**/api/v1/tasks/${taskId}/source`, (route) => route.fulfill({ json: { ok: true, source: null } }));
  await comeBack(page);
  await expect(block).toHaveCount(0);
});

test("a refused source goes at once and is not asked again", async ({ page }) => {
  const { name, ids } = await channelWith(PHRASE);
  const taskId = await linkTask(fixture.staff, fixture.project.id, ids[0]!, "Linked, then refused");
  const block = page.locator("[data-task-source]");
  await openAs(page, fixture.staff, `/app/tasks/${taskId}`);
  for (const answer of [errorEnvelope(403, "FORBIDDEN"), errorEnvelope(404, "NOT_FOUND")]) {
    await page.goto(`/app/tasks/${taskId}`);
    await expect(block).toContainText(name);
    await page.route(`**/api/v1/tasks/${taskId}/source`, (route) => route.fulfill(answer));
    const reread = capabilitiesAnswer(page);
    await comeBack(page);
    await expect(block).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(name);
    await reread;
    const calls = recordApi(page);
    const task = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/tasks/${taskId}`);
    await comeBack(page);
    await shown(page, task);
    expect(calls.filter((call) => call.endsWith("/source"))).toEqual([]);
    page.removeAllListeners("request");
    await page.unrouteAll();
  }
});

test("Try again for a source keeps the focus, and a source that waits for the network is not called none", async ({ page }) => {
  test.setTimeout(90_000);
  const { ids } = await channelWith(PHRASE);
  const taskId = await linkTask(fixture.staff, fixture.project.id, ids[0]!, "Linked, then lost");
  const path = `**/api/v1/tasks/${taskId}/source`;
  const block = page.locator("[data-task-source]");
  const again = block.getByRole("button", { name: "Try again" });
  let asked = 0;
  await page.route(path, (route) => {
    asked += 1;
    return route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE"));
  });
  await openAs(page, fixture.staff, `/app/tasks/${taskId}`);
  await expect(again).toBeVisible({ timeout: 30_000 });
  const before = asked;
  await again.press("Enter");
  await expect(again).toHaveAttribute("aria-disabled", "true");
  await expect(again).toBeFocused();
  await expect(again).toHaveAttribute("aria-disabled", "false", { timeout: 30_000 });
  expect(asked).toBeGreaterThan(before);
  await expect(again).toBeFocused();
  await page.unrouteAll();
  await again.press("Enter");
  await expect(block).toHaveAttribute("data-task-source", "linked");
  await expect(block.getByRole("link", { name: "Open source" })).toBeFocused();

  // The network goes after the task came and before the source is asked for.
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  const flags = { ok: true, rooms: true, dms: false, saves: true, taskLinking: true, messageSearch: true };
  await page.route(`**${ROOMS_API}/capabilities`, async (route) => {
    await held;
    await route.fulfill({ json: flags });
  });
  await page.goto(`/app/tasks/${taskId}`);
  await expect(page.locator("[data-task-state=ready]")).toBeVisible();
  await page.context().setOffline(true);
  answer();
  await expect(block).toHaveAttribute("data-task-source", "failed");
  await page.context().setOffline(false);
  await expect(block).toHaveAttribute("data-task-source", "linked");
});

test("saved messages stay apart from the rooms at 1366 px: focus, the Unread filter and one selected entry", async ({ page }) => {
  const { roomId } = await channelWith(PHRASE);
  await openAs(page, fixture.staff, `${roomPath(roomId)}?unread=true`);
  await page.getByRole("link", { name: "Saved", exact: true }).click();
  await expect(savedHeading(page)).toBeVisible();
  await expect(page.getByRole("link", { name: "Saved", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-room-id] [aria-current=page]")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  expect(search(page)).toEqual({ unread: "true" });
  await untilListRead(page, () => comeBack(page));
  await expect(page.locator("[data-saved-state=empty]")).toBeVisible();
  await page.goBack();
  await expect(roomPane(page)).toHaveAttribute("data-room-state", "open");
});

test("UI gate and evidence at 390, 1366 and 1536 px", async ({ page }) => {
  test.setTimeout(240_000);
  const errors = collectUnexpectedPageErrors(page);
  async function snapshot(name: string, prepare?: () => Promise<void>): Promise<void> {
    for (const viewport of GATE_VIEWPORTS) {
      await page.setViewportSize(viewport);
      await prepare?.();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      });
      expect(await pageOverflow(page), `${name} ${viewport.width}`).toBe(0);
      await saveUiGateSnapshot(page, GATE_GROUP, name);
      if (EVIDENCE_DIR) {
        await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: false });
      }
    }
    await page.setViewportSize(DESKTOP);
  }
  const { roomId, ids } = await channelWith("Hello all. The new banner is on the test page.", PHRASE, "I will look at it today.");
  const messageId = ids[1]!;
  const longTitle = "Make the banner text fit on every phone we support, also with the longest product name of the spring campaign";
  const taskId = await linkTask(fixture.staff, fixture.project.id, messageId, longTitle);
  await linkTask(fixture.staff, fixture.project.id, messageId, "Ask for a shorter text");
  await save(fixture.director, ids[0]!, messageId);
  await orderSaves(fixture.directorId, [ids[0]!, messageId]);
  await openAs(page, fixture.director, roomPath(roomId));
  const message = messageIn(roomPane(page), messageId);
  await expect(chipsOf(message)).toHaveCount(2);
  await snapshot("message-marks", () => message.evaluate((element) => element.scrollIntoView({ block: "center" })));
  await actionsOf(message).press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await snapshot("message-menu");
  await page.getByRole("menuitem", { name: "Create task" }).click();
  await expect(projectField(page)).toBeEnabled();
  await snapshot("create-empty");
  await chooseProject(page, fixture.project.name);
  await expect(confirmBox(page)).toBeVisible();
  await button(page, "Create task").click();
  await expect(titleField(page)).toHaveAttribute("aria-invalid", "true");
  await snapshot("create-errors");
  await confirmBox(page).check();
  await titleField(page).fill("Check the banner");
  await snapshot("create-ready");
  await onCreate(page, fixture.project.id, (route) => route.fulfill(errorEnvelope(409, "VERSION_CONFLICT")));
  await button(page, "Create task").click();
  await expect(form(page).getByRole("alert")).toBeVisible();
  await expect(confirmBox(page)).not.toBeChecked();
  await snapshot("create-conflict");
  await confirmBox(page).check();
  await onCreate(page, fixture.project.id, (route) => route.fulfill(errorEnvelope(503, "TEMPORARILY_UNAVAILABLE")));
  await button(page, "Create task").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "unknown");
  await snapshot("create-unknown");
  await button(page, "Check again").click();
  await expect(form(page)).toHaveAttribute("data-task-step", "created");
  await snapshot("create-done");
  await button(page, "Close").click();

  await page.goto(SAVED_PAGE);
  await expect(page.locator("[data-slot=saved-message]")).toHaveCount(2);
  await snapshot("saved");
  await page.goto(`/app/tasks/${taskId}`);
  await expect(page.locator("[data-task-source=linked]")).toBeVisible();
  await snapshot("task-source");
  await signIn(page.context(), fixture.staff);
  await page.goto(SAVED_PAGE);
  await expect(page.locator("[data-saved-state=empty]")).toBeVisible();
  await snapshot("saved-empty");
  expect(errors).toEqual([]);
});
