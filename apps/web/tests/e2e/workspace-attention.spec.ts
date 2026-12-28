import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import type { ConversationListItem } from "@dotteam/shared/contracts/conversations";
import type { TeamWorkspace } from "@dotteam/shared/contracts/coordination";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, commandHeaders, createProject, createTeam, readProject, shortId, type FixtureTeam } from "./member-admin-fixture";
import {
  capabilitiesAnswer,
  comeBack,
  DESKTOP,
  errorEnvelope,
  GATE_VIEWPORTS,
  invite,
  mention,
  mentionOnTask,
  openRoom,
  orderSaves,
  oversightReads,
  post,
  recordApi,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  TABS,
  withApi,
} from "./messages-fixture";
import { filledGroups, readMyWork } from "./my-work-fixture";
import { changeLifecycle } from "./project-overview-fixture";

// TASK-118 (AC-27, `HM-R5`): Overview, My Work, Team Workspace and Inbox show
// the reader's own obligations, rooms and saves, journeys 02, 17 and 18, over
// the real Worker. A mocked answer stands only for a failure, a cut list or a
// feature that is off. `gate:workspace-attention` gates the snapshots.

const GATE_GROUP = "workspace-attention";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.WORKSPACE_ATTENTION_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;
const SAVED_API = "/api/v1/messages/saved";
const WORK_API = "/api/v1/me/work";
/** A read that fails is tried again three times before it counts as failed. */
const SETTLED = { timeout: 20_000 };

interface Fixture {
  team: FixtureTeam;
  otherTeam: FixtureTeam;
  lead: Persona;
  member: Persona;
  memberId: string;
  colleague: Persona;
  colleagueId: string;
  outsider: Persona;
  project: { id: string; name: string };
  /** Of the other team, which the lead owns: a task there is behind a count and in no listed project. */
  otherProject: { id: string; name: string };
  plans: { id: string; name: string };
  quiet: { id: string; name: string };
  hidden: { id: string; name: string };
  discussion: { id: string; name: string };
  tasks: { overdue: string; today: string; undated: string; later: string; elsewhere: string };
  saved: { older: string; reply: string };
}

let fixture: Fixture;

// A read counts as failed only after three more tries, about 7 s.
test.describe.configure({ mode: "default", timeout: 90_000 });

function wibDate(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date(Date.now() + days * 86_400_000));
}

async function newTask(api: APIRequestContext, projectId: string, title: string, assigneeUserId: string, dueDate?: string): Promise<string> {
  const response = await api.post(`/api/v1/projects/${projectId}/tasks`, {
    headers: commandHeaders(),
    data: { title, assigneeUserId, dueDate },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { task } = (await response.json()) as { task: { id: string; version: number } };
  const ready = await api.post(`/api/v1/tasks/${task.id}/transitions`, {
    headers: commandHeaders(),
    data: { to: "ready", expectedVersion: task.version },
  });
  expect(ready.status(), await ready.text()).toBe(200);
  return task.id;
}

async function save(api: APIRequestContext, messageId: string): Promise<void> {
  const response = await api.put(`/api/v1/messages/${messageId}/save`, { headers: commandHeaders() });
  expect(response.status(), await response.text()).toBe(200);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const suffix = shortId();
  fixture = await withApi(OWNER_PERSONA, async (owner) => {
    const lead = await invite(owner, "director", "Lala Lead");
    const member = await invite(owner, "staff", "Sari Staff");
    const colleague = await invite(owner, "staff", "Bima Builder");
    const outsider = await invite(owner, "staff", "Oki Outsider");
    const ids = await Promise.all([lead, member, colleague, outsider].map((persona) => withApi(persona, userIdOf)));
    const [leadId, memberId, colleagueId, outsiderId] = ids as [string, string, string, string];
    let team = await createTeam(owner, `Launch ${suffix}`);
    for (const id of [leadId, memberId, colleagueId]) team = await addTeamMember(owner, team, id);
    let otherTeam = await createTeam(owner, `Print ${suffix}`);
    for (const id of [leadId, colleagueId, outsiderId]) otherTeam = await addTeamMember(owner, otherTeam, id);
    const project = await createProject(owner, { name: `Launch site ${suffix}`, teamIds: [team.id], ownerUserId: leadId });
    const otherProject = await createProject(owner, { name: `Print run ${suffix}`, teamIds: [otherTeam.id], ownerUserId: leadId });
    expect(await changeLifecycle(owner, project.id, { action: "start" })).toBe(200);

    const hidden = await withApi(lead, (api) => openRoom(api, { kind: "team", teamId: otherTeam.id, name: `Press ${suffix}` }));
    await withApi(outsider, (api) => post(api, hidden.id, "The secret proof is at the printer."));
    return withApi(lead, (leadApi) =>
      withApi(member, (memberApi) =>
        withApi(colleague, async (colleagueApi) => {
          const quiet = await openRoom(leadApi, { kind: "team", teamId: team.id, name: `Quiet ${suffix}` });
          const discussion = await openRoom(leadApi, { kind: "project", projectId: project.id });
          const plans = await openRoom(leadApi, { kind: "team", teamId: team.id, name: `Plans ${suffix}` });
          const older = await post(colleagueApi, plans.id, "The first plan is in the project files.");
          const reply = await post(leadApi, plans.id, "We answer here before Friday.", older);
          await mention(colleagueApi, plans.id, "Please look at the overdue banner.", memberId);
          await post(leadApi, discussion.id, "The start date holds.");
          await save(memberApi, older);
          await save(memberApi, reply);
          await orderSaves(memberId, [older, reply]);
          const overdue = await newTask(leadApi, project.id, "Fix the banner", memberId, wibDate(-2));
          // A second alert for the same work.
          await mentionOnTask(colleagueApi, overdue, memberId);
          return {
            team,
            otherTeam,
            lead,
            member,
            memberId,
            colleague,
            colleagueId,
            outsider,
            project: { id: project.id, name: project.name },
            otherProject: { id: otherProject.id, name: otherProject.name },
            plans: { id: plans.id, name: plans.name },
            quiet: { id: quiet.id, name: quiet.name },
            hidden: { id: hidden.id, name: hidden.name },
            discussion: { id: discussion.id, name: discussion.name },
            tasks: {
              overdue,
              today: await newTask(leadApi, project.id, "Send the invitation", memberId, wibDate(0)),
              undated: await newTask(leadApi, project.id, "Collect old photos", memberId),
              later: await newTask(leadApi, project.id, "Write the review", colleagueId, wibDate(20)),
              elsewhere: await newTask(leadApi, otherProject.id, "Order the paper", colleagueId),
            },
            saved: { older, reply },
          };
        }),
      ),
    );
  });
});

const overview = (page: Page, name: string): Locator => page.locator(`[data-overview-section="${name}"]`);
const teamSection = (page: Page, name: string): Locator => page.locator(`[data-team-section="${name}"]`);
const savedSection = (page: Page): Locator => page.locator("[data-saved-section]");
const roomRow = (scope: Locator, id: string): Locator => scope.locator(`[data-row-id="${id}"]`);
const memberRow = (page: Page, id: string): Locator => page.locator(`[data-slot=workload-member][data-user-id="${id}"]`);
const memberTasks = (page: Page): Locator => page.locator("[data-slot=workload-tasks] [data-task-id]");
const count = (row: Locator, key: string): Locator => row.locator(`[data-count=${key}]`);
const teamPath = (team: FixtureTeam): string => `/app/teams/${team.id}`;
const isRooms = (url: URL): boolean => url.pathname === ROOMS_API;
const pageOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** Reads of rooms or saves; the capabilities are neither. */
const FEATURE_READ = /\/conversations(?!\/capabilities)|\/messages\//;
const MESSAGE_SECTIONS = "[data-overview-section=conversations], [data-saved-section], [data-team-section=channels]";
const refuse = (status: number, error: string) => (route: Route) => route.fulfill(errorEnvelope(status, error));
const unavailable = refuse(503, "TEMPORARILY_UNAVAILABLE");

/** Holds every read of the rooms: one under way may be replaced by another. */
async function holdRooms(page: Page): Promise<{ arrived: Promise<void>; release: () => Promise<void> }> {
  let arrive = () => {};
  let free = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (free = resolve));
  const hold = async (route: Route) => {
    arrive();
    await released;
    // The page may have given this one up.
    await route.continue().catch(() => undefined);
  };
  await page.route(isRooms, hold);
  return {
    arrived,
    release: async () => {
      free();
      await page.unroute(isRooms, hold);
    },
  };
}

const focusedSection = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("[data-overview-section]")?.getAttribute("data-overview-section"));

async function openAs(page: Page, persona: Persona, appPath: string, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
}

async function roomsOf(api: APIRequestContext): Promise<ConversationListItem[]> {
  const response = await api.get(`${ROOMS_API}?limit=100`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ConversationListItem[] }).items;
}

async function workspaceOf(persona: Persona, teamId: string): Promise<TeamWorkspace> {
  return withApi(persona, async (api) => {
    const response = await api.get(`/api/v1/team-workspaces/${teamId}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { workspace: TeamWorkspace }).workspace;
  });
}

async function countsOf(persona: Persona, userId: string) {
  return (await workspaceOf(persona, fixture.team.id)).workload.members.find(({ user }) => user.id === userId)!;
}

async function answerCapabilities(page: Page, flags: () => { rooms: boolean; saves: boolean }): Promise<void> {
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/capabilities`,
    (route) => route.fulfill({ json: { ok: true, dms: false, taskLinking: false, messageSearch: false, ...flags() } }),
  );
}

/**
 * Gate snapshots at every width, with touch size and overflow checked. A title
 * in My Work has "Open" beside it, which is the touch target of the row.
 */
async function capture(page: Page, name: string): Promise<void> {
  await expect(page.locator("main"), `${name} shows no amount`).not.toContainText(/\bRp\b|\bIDR\b/);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    // The other layout of a list may read it anew.
    await expect(page.locator("main [aria-busy=true]")).toHaveCount(0, SETTLED);
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
    });
    expect(await pageOverflow(page), `${name} at ${viewport.width} px scrolls sideways`).toBeLessThanOrEqual(0);
    if (viewport.width === TABS.width) {
      for (const control of await page.locator("main").locator("a[href], button:not([data-slot=my-work-item] [data-peek-trigger])").all()) {
        const box = (await control.boundingBox())!;
        const isButton = await control.evaluate((element) => element.tagName === "BUTTON");
        const size = isButton ? Math.min(box.width, box.height) : box.height;
        expect(Math.round(size), `${name}: ${await control.innerText()}`).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
      }
    }
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

test("journey 02: today's work agrees with My Work, one overdue task with two alerts counts once, and Back returns to it", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const work = await withApi(fixture.member, async (api) => {
    const inbox = async (tab: string) => {
      const { items } = (await (await api.get(`/api/v1/inbox?tab=${tab}`)).json()) as { items: { resourceId?: string }[] };
      return JSON.stringify(items).split(fixture.tasks.overdue).length - 1;
    };
    expect(await inbox("action"), "the assignment alert").toBeGreaterThan(0);
    expect(await inbox("updates"), "the mention alert").toBeGreaterThan(0);
    return readMyWork(api);
  });
  expect(filledGroups(work)).toEqual(["overdue", "today", "no_date"]);
  await openAs(page, fixture.member, "/app", TABS);
  const next = overview(page, "my-next-work");
  await expect(next.locator("[data-slot=overview-urgent-work]")).toHaveText("1 overdue · 1 due today");
  await expect(next.locator("[data-row-id]")).toHaveCount(3);
  await expect(next.locator(`[data-row-id="${fixture.tasks.overdue}"]`)).toHaveCount(1);
  await expect(next.locator(`[data-row-id="${fixture.tasks.undated}"]`)).toHaveAttribute("data-work-group", "no_date");
  await expect(next.locator(`[data-row-id="${fixture.tasks.undated}"]`)).not.toContainText(/overdue/i);

  // By keyboard into the task and back to the same row, where the page was.
  const title = next.locator(`[data-row-id="${fixture.tasks.undated}"] [data-peek-trigger]`);
  await expect(overview(page, "conversations")).toHaveAttribute("data-section-state", "ready");
  await title.focus();
  const before = await title.evaluate((element) => element.getBoundingClientRect().top);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/tasks/${fixture.tasks.undated}$`));
  await expect(page.locator("[data-task-state=ready]")).toBeVisible();
  await page.goBack();
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  expect(Math.abs((await title.evaluate((element) => element.getBoundingClientRect().top)) - before)).toBeLessThan(TABS.height);

  await page.setViewportSize(DESKTOP);
  await page.goto("/app/work");
  await expect(page.locator(`[data-slot=my-work-item][data-task-id="${fixture.tasks.overdue}"]`)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("a cut list says at least, and only for what the cut can reach", async ({ page }) => {
  const work = await withApi(fixture.member, readMyWork);
  let urgentOnly = true;
  await page.route(
    (url) => url.pathname === WORK_API,
    (route) =>
      route.fulfill({
        json: {
          ...work,
          truncated: true,
          groups: work.groups.map((group) => (urgentOnly && group.group === "no_date" ? { ...group, items: [] } : group)),
        },
      }),
  );
  await openAs(page, fixture.member, "/app");
  const text = page.locator("[data-slot=overview-urgent-work]");
  await expect(text).toHaveText("At least 1 overdue · 1 due today");
  urgentOnly = false;
  await page.reload();
  await expect(text).toHaveText("1 overdue · 1 due today");
});

test("recent conversations: the member's rooms and counts without any text of a message", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const rooms = await withApi(fixture.member, roomsOf);
  expect(rooms.map(({ id }) => id).sort()).toEqual([fixture.plans.id, fixture.quiet.id, fixture.discussion.id].sort());
  const calls = recordApi(page);
  await openAs(page, fixture.member, "/app");
  const section = overview(page, "conversations");
  await expect(section).toHaveAttribute("data-section-state", "ready");
  expect(await section.locator("[data-row-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")))).toEqual(
    rooms.map(({ id }) => id),
  );
  await expect(roomRow(section, fixture.plans.id)).toContainText(`Team: ${fixture.team.name}`);
  await expect(roomRow(section, fixture.plans.id).locator("[data-slot=conversation-new]")).toHaveText("2 new messages");
  await expect(roomRow(section, fixture.discussion.id)).toContainText("Project discussion");
  await expect(roomRow(section, fixture.discussion.id).locator("[data-slot=conversation-new]")).toHaveText("1 new message");
  await expect(roomRow(section, fixture.quiet.id).locator("[data-slot=conversation-new]")).toHaveCount(0);
  for (const text of ["first plan", "overdue banner", "start date holds", fixture.hidden.name]) await expect(page.locator("main")).not.toContainText(text);
  // Reading a summary opens no room and reads no saves.
  expect(calls.filter((call) => FEATURE_READ.test(call) && call !== `GET ${ROOMS_API}`)).toEqual([]);
  await capture(page, "overview-member");

  const total = section.getByRole("link", { name: "2 conversations have something new" });
  await total.click();
  await expect(page).toHaveURL(/\/app\/messages\?unread=true$/);
  await expect(page.locator("[data-slot=room-row]")).toHaveCount(2);
  await page.goBack();
  await expect(total).toBeFocused();
  await roomRow(section, fixture.quiet.id).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/app/messages/${fixture.quiet.id}$`));
  await expect(page.locator("section[data-room-state]")).not.toHaveAttribute("data-room-state", "denied");
  expect(errors).toEqual([]);
});

test("rooms that cannot be read are a failure beside the other sections, never none", async ({ page }) => {
  await page.route(isRooms, unavailable);
  await openAs(page, fixture.member, "/app");
  const section = overview(page, "conversations");
  await expect(section).toHaveAttribute("data-section-state", "error", SETTLED);
  await expect(section).toContainText("Your conversations could not be loaded.");
  await expect(section).not.toContainText("No conversations yet");
  await expect(overview(page, "my-next-work")).toHaveAttribute("data-section-state", "ready");
  await expect(overview(page, "counts")).toHaveAttribute("data-section-state", "ready");
  await capture(page, "overview-rooms-error");

  // While it is tried again the failure stays and the focus is not lost.
  await page.unroute(isRooms, unavailable);
  const held = await holdNextRequest(page, ROOMS_API);
  await section.getByRole("button", { name: "Retry" }).focus();
  await page.keyboard.press("Enter");
  await held.arrived;
  await expect(section).toHaveAttribute("data-section-state", "error");
  await held.release();
  await expect(section).toHaveAttribute("data-section-state", "ready");
  await expect.poll(() => focusedSection(page)).toBe("conversations");

  // A later failure keeps the rows and says so.
  await page.route(isRooms, unavailable);
  await comeBack(page);
  await expect(section).toHaveAttribute("data-section-state", "stale", SETTLED);
  await expect(section).toContainText("Could not refresh. This list may be out of date.");
  await expect(roomRow(section, fixture.plans.id)).toBeVisible();
  await page.unroute(isRooms, unavailable);
});

test("an empty room list is none; without an answer about features nothing of Messages shows", async ({ page }) => {
  await page.route(isRooms, (route) => route.fulfill({ json: { ok: true, items: [], nextCursor: null } }));
  await openAs(page, fixture.member, "/app");
  await expect(overview(page, "conversations")).toHaveAttribute("data-section-state", "empty");
  await expect(overview(page, "conversations")).toContainText("No conversations yet");
});

test("without an answer about features no room or save is asked for, and no failure shows", async ({ page }) => {
  await page.route((url) => url.pathname === `${ROOMS_API}/capabilities`, unavailable);
  await signIn(page.context(), fixture.member);
  const calls = recordApi(page);
  for (const appPath of ["/app", "/app/work", teamPath(fixture.team), "/app/inbox?tab=updates"]) {
    calls.length = 0;
    await page.goto(appPath);
    // The first try and all three more, so the failure is settled.
    await expect.poll(() => calls.filter((call) => call === `GET ${ROOMS_API}/capabilities`).length, SETTLED).toBe(4);
    await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
    await expect(page.locator(`${MESSAGE_SECTIONS}, main button[aria-pressed]`)).toHaveCount(0);
    await expect(page.locator("main").getByText(/could not/i), appPath).toHaveCount(0);
    expect(calls.filter((call) => FEATURE_READ.test(call)), appPath).toEqual([]);
  }
});

for (const on of ["rooms", "saves"] as const) {
  test(`only ${on} on: only what needs ${on} shows and is asked for`, async ({ page }) => {
    await signIn(page.context(), fixture.member);
    await answerCapabilities(page, () => ({ rooms: on === "rooms", saves: on === "saves" }));
    const calls = recordApi(page);
    for (const [appPath, needs, selector, read] of [
      ["/app", "rooms", "[data-overview-section=conversations]", `GET ${ROOMS_API}`],
      ["/app/work", "saves", "[data-saved-section]", `GET ${SAVED_API}`],
      [teamPath(fixture.team), "rooms", "[data-team-section=channels]", `GET ${ROOMS_API}`],
      ["/app/inbox?tab=updates", "rooms", "main button[aria-pressed]", null],
    ] as const) {
      calls.length = 0;
      const answer = capabilitiesAnswer(page);
      await page.goto(appPath);
      await shown(page, answer);
      await expect(page.locator("main h1")).toBeVisible();
      await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
      await expect(page.locator(selector), appPath).toHaveCount(needs === on ? 1 : 0);
      const reads = calls.filter((call) => FEATURE_READ.test(call));
      if (needs === on && read !== null) expect(new Set(reads), appPath).toEqual(new Set([read]));
      else expect(reads, appPath).toEqual([]);
    }
  });
}

for (const [name, open, selector, api, status] of [
  ["Overview", () => "/app", "[data-overview-section=conversations]", ROOMS_API, 404],
  ["My Work", () => "/app/work", "[data-saved-section]", SAVED_API, 403],
  ["Team Workspace", () => teamPath(fixture.team), "[data-team-section=channels]", ROOMS_API, 404],
] as const) {
  test(`${name}: a ${status} clears the section at once and ends its refresh`, async ({ page }) => {
    await openAs(page, fixture.member, open());
    await expect(page.locator(`${selector} [data-row-id], ${selector} [data-saved-message]`).first()).toBeVisible();
    // The capabilities go on saying that both are on: the refusal alone decides.
    const known = await (await page.request.get(`${ROOMS_API}/capabilities`)).json();
    expect(known).toMatchObject({ rooms: true, saves: true });
    await page.route((url) => url.pathname === api, refuse(status, status === 404 ? "NOT_FOUND" : "FORBIDDEN"));
    const calls = recordApi(page);
    const answer = page.waitForResponse((response) => new URL(response.url()).pathname === api);
    await comeBack(page);
    await shown(page, answer);
    await expect(page.locator(selector)).toHaveCount(0);
    for (const text of [fixture.plans.name, "first plan"]) await expect(page.locator("main")).not.toContainText(text);
    await expect(page.locator("main").getByText(/could not/i)).toHaveCount(0);
    // Two more visits of the page, each seen by a read that does go on.
    for (let visit = 0; visit < 2; visit += 1) {
      const alive = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/inbox/unread-count");
      await comeBack(page);
      await shown(page, alive);
    }
    expect(calls.filter((call) => FEATURE_READ.test(call)), "one refused read, no other").toEqual([`GET ${api}`]);
  });
}

test("offline: what shows is marked as older, and it recovers", async ({ page }) => {
  await openAs(page, fixture.member, "/app");
  const sections = ["my-next-work", "conversations"];
  for (const name of sections) await expect(overview(page, name)).toHaveAttribute("data-section-state", "ready");
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Refresh" }).click();
  for (const name of sections) await expect(overview(page, name)).toHaveAttribute("data-section-state", "stale", SETTLED);
  await page.context().setOffline(false);
  for (const name of sections) await expect(overview(page, name)).toHaveAttribute("data-section-state", "ready", SETTLED);
});

test("My Work shows the person's own saves apart from their tasks", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, fixture.member, "/app/work");
  const section = savedSection(page);
  await expect(section).toHaveAttribute("data-saved-section", "ready");
  await expect(section).toContainText("Only you see these. A saved message is not a task.");
  expect(await section.locator("[data-saved-message]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-saved-message")))).toEqual([
    fixture.saved.reply,
    fixture.saved.older,
  ]);
  await expect(section.locator(`[data-saved-message="${fixture.saved.older}"]`)).toContainText("Bima Builder: The first plan is in the project files.");
  // A save is no task: the work above is what My Work has without it.
  await expect(page.locator("[data-slot=my-work-item]")).toHaveCount(3);
  await capture(page, "work-saved");

  const link = section.locator(`[data-saved-message="${fixture.saved.reply}"]`).getByRole("link");
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === `/app/messages/${fixture.plans.id}` && url.searchParams.get("thread") === fixture.saved.older);
  await expect(page.locator(`[data-slot=thread-pane] [data-message-id="${fixture.saved.reply}"]`)).toBeVisible();
  await page.goBack();
  await expect(link).toBeFocused();

  // Another member of the same rooms has none of them.
  await page.context().clearCookies();
  await openAs(page, fixture.colleague, "/app/work");
  await expect(section).toHaveAttribute("data-saved-section", "empty");
  await expect(section).toContainText("Nothing saved");
  await expect(section.locator("[data-saved-message]")).toHaveCount(0);
  await capture(page, "work-saved-empty");
  expect(errors).toEqual([]);
});

test("saves that cannot be read are a failure beside the work, then older, then gone", async ({ page }) => {
  const isSaved = (url: URL) => url.pathname === SAVED_API;
  await page.route(isSaved, unavailable);
  await openAs(page, fixture.member, "/app/work");
  const section = savedSection(page);
  await expect(section).toHaveAttribute("data-saved-section", "error", SETTLED);
  await expect(section).toContainText("Your saved messages could not be loaded.");
  await expect(section).not.toContainText("Nothing saved");
  await expect(page.locator("[data-slot=my-work-item]")).toHaveCount(3);
  await capture(page, "work-saved-error");
  await page.unroute(isSaved, unavailable);
  await section.getByRole("button", { name: "Retry" }).click();
  await expect(section).toHaveAttribute("data-saved-section", "ready");
  await page.route(isSaved, unavailable);
  await comeBack(page);
  await expect(section).toHaveAttribute("data-saved-section", "stale", SETTLED);
  await expect(section.locator("[data-saved-message]")).toHaveCount(2);
});

test("journey 17: the lead opens the work behind a count, reassigns it past a stale change, and both queues follow", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const before = { member: await countsOf(fixture.lead, fixture.memberId), colleague: await countsOf(fixture.lead, fixture.colleagueId) };
  expect([before.member.openTaskCount, before.member.overdueCount, before.colleague.openTaskCount]).toEqual([3, 1, 2]);
  await openAs(page, fixture.lead, teamPath(fixture.team));
  const [memberLine, colleagueLine] = [memberRow(page, fixture.memberId), memberRow(page, fixture.colleagueId)];
  await expect(count(memberLine, "openTaskCount")).toHaveText("3");
  await expect(count(memberLine, "overdueCount")).toHaveText("1");
  await expect(teamSection(page, "members-workload")).toContainText("Capacity: Unknown");

  // The colleague also has a task in a project of the other team: it is counted, and said to be elsewhere.
  await colleagueLine.getByRole("button").click();
  await expect(memberTasks(page)).toHaveCount(1);
  await expect(page.locator(`[data-slot=workload-tasks] [data-task-id="${fixture.tasks.later}"]`)).toBeVisible();
  await expect(page.locator("[data-slot=member-work-elsewhere]")).toContainText("1 open task is not listed here");
  await expect(page.locator("main")).not.toContainText("Order the paper");

  // By keyboard; one member is open at a time and the rows are the count.
  const toggle = memberLine.getByRole("button");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toBeFocused();
  await expect(memberTasks(page)).toHaveCount(before.member.openTaskCount);
  await expect(page.locator("[data-slot=member-work-elsewhere]")).toHaveCount(0);
  await capture(page, "team-member-open");

  const taskLink = page.getByRole("link", { name: "Fix the banner" });
  await taskLink.click();
  const detail = page.locator("[data-task-detail=page]");
  await expect(detail).toHaveAttribute("data-task-state", "ready");
  await detail.getByRole("group", { name: "Task actions" }).getByRole("button", { name: "Reassign", exact: true }).click();
  const dialog = page.locator("[data-task-dialog=assign]");
  await withApi(fixture.lead, async (api) => {
    const { task } = (await (await api.get(`/api/v1/tasks/${fixture.tasks.overdue}`)).json()) as { task: { version: number } };
    const edit = await api.patch(`/api/v1/tasks/${fixture.tasks.overdue}`, {
      headers: commandHeaders(),
      data: { expectedVersion: task.version, priority: 0 },
    });
    expect(edit.status(), await edit.text()).toBe(200);
  });
  await dialog.getByRole("combobox", { name: "New assignee" }).fill("Bima");
  await dialog.getByRole("option", { name: "Bima Builder" }).click();
  const send = dialog.getByRole("button", { name: /^(Assign|Reassign)$/ });
  await send.click();
  await expect(dialog.locator("[data-task-conflict]")).toContainText("This task changed after you opened this dialog.");
  expect((await countsOf(fixture.lead, fixture.memberId)).openTaskCount, "a stale action changes nothing").toBe(3);
  await send.click();
  await expect(dialog).toBeHidden();

  await page.goBack();
  await expect(count(memberLine, "openTaskCount")).toHaveText("2");
  await expect(count(memberLine, "overdueCount")).toHaveText("0");
  await expect(count(colleagueLine, "openTaskCount")).toHaveText("3");
  await expect(count(colleagueLine, "overdueCount")).toHaveText("1");
  // Still opened, without the task that went, and the focus is in the same section.
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(memberTasks(page)).toHaveCount(2);
  await expect(taskLink).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("[data-team-section]")?.getAttribute("data-team-section")))
    .toBe("members-workload");

  const [memberWork, colleagueWork] = [await withApi(fixture.member, readMyWork), await withApi(fixture.colleague, readMyWork)];
  const has = (work: typeof memberWork) => work.groups.flatMap(({ items }) => items).filter(({ id }) => id === fixture.tasks.overdue).length;
  expect([has(memberWork), has(colleagueWork)]).toEqual([0, 1]);
  for (const [persona, text] of [
    [fixture.member, "1 due today"],
    [fixture.colleague, "1 overdue"],
  ] as const) {
    await page.context().clearCookies();
    await openAs(page, persona, "/app");
    await expect(page.locator("[data-slot=overview-urgent-work]")).toHaveText(text);
  }

  // The excluded viewer has neither the team nor its work, and the page names nothing.
  await page.context().clearCookies();
  await openAs(page, fixture.outsider, teamPath(fixture.team));
  await expect(page.getByText("This team is not available.")).toBeVisible();
  await expect(page.locator("main")).not.toContainText(fixture.team.name);
  await page.goto("/app");
  await expect(overview(page, "conversations")).toHaveAttribute("data-section-state", "ready");
  for (const name of [fixture.plans.name, fixture.project.name, "Fix the banner"]) await expect(page.locator("main")).not.toContainText(name);
  expect(errors).toEqual([]);
});

test("a project whose tasks cannot be read leaves the list incomplete, not shorter", async ({ page }) => {
  const second = await withApi(OWNER_PERSONA, async (owner) => {
    const ownerUserId = await withApi(fixture.lead, userIdOf);
    return createProject(owner, { name: `Second ${shortId()}`, teamIds: [fixture.team.id], ownerUserId });
  });
  await withApi(fixture.lead, (api) => newTask(api, second.id, "Book the room", fixture.memberId));
  const failing = (url: URL) => url.pathname === `/api/v1/projects/${second.id}/tasks`;
  const { openTaskCount } = await countsOf(fixture.lead, fixture.memberId);
  await page.route(failing, unavailable);
  await openAs(page, fixture.lead, teamPath(fixture.team), TABS);
  await memberRow(page, fixture.memberId).getByRole("button").click();
  const notice = page.locator("[data-slot=member-work]").getByRole("status");
  await expect(notice).toHaveText("The tasks of 1 of 2 projects could not be loaded, so this list is incomplete.", SETTLED);
  await expect(memberTasks(page)).toHaveCount(openTaskCount - 1);
  await expect(page.locator("[data-slot=member-work-elsewhere]")).toHaveCount(0);
  await expect(count(memberRow(page, fixture.memberId), "openTaskCount")).toHaveText(String(openTaskCount));
  await capture(page, "team-member-partial");
  const retry = page.locator("[data-slot=member-work]").getByRole("button");
  await expect(retry).toHaveText("Retry", SETTLED);
  await page.unroute(failing, unavailable);
  await retry.click();
  await expect(notice).toHaveCount(0);
  await expect(memberTasks(page)).toHaveCount(openTaskCount);

  // Every project fails: a failure, not "no open tasks".
  await page.route(/\/api\/v1\/projects\/[^/]+\/tasks/, unavailable);
  await page.reload();
  // The opened member is part of the history entry.
  await expect(page.locator("[data-slot=workload-tasks]")).toContainText("These tasks could not be loaded.", SETTLED);
  await expect(page.locator("[data-slot=workload-tasks]")).not.toContainText(/no open tasks|not listed/i);
  await page.unrouteAll();
  await page.reload();
  await expect(memberTasks(page)).toHaveCount(openTaskCount);

  // The project goes out of reach: its tasks go at once, and nothing calls them old.
  await page.route(failing, refuse(404, "NOT_FOUND"));
  await comeBack(page);
  await expect(memberTasks(page)).toHaveCount(openTaskCount - 1);
  await expect(page.locator("main")).not.toContainText("Book the room");
  await expect(page.locator("[data-slot=workload-tasks]")).not.toContainText(/out of date|could not|no open tasks|not listed/i);

  // Every project out of reach while the workspace still names them: the open part says so.
  await page.route(/\/api\/v1\/projects\/[^/]+\/tasks/, refuse(404, "NOT_FOUND"));
  await expect(async () => {
    // A read that is still under way from the last visit is not asked again.
    await comeBack(page);
    await expect(page.locator("[data-slot=member-work]")).toHaveText("You can no longer open the projects of these tasks.", { timeout: 1_000 });
  }).toPass(SETTLED);
});

test("the owner outside a team sees that its channel exists, without preview or count, and only a click reads it", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const hidden = (await withApi(OWNER_PERSONA, roomsOf)).find(({ id }) => id === fixture.hidden.id);
  expect(hidden).toMatchObject({ access: "oversight", preview: null, unread: null });
  await openAs(page, OWNER_PERSONA, "/app");
  await expect(overview(page, "conversations")).toHaveAttribute("data-section-state", /ready|empty/);
  for (const { name } of [fixture.hidden, fixture.plans, fixture.quiet]) await expect(overview(page, "conversations")).not.toContainText(name);
  await expect(page.locator("[data-overview-section=conversations] [data-access=oversight]")).toHaveCount(0);

  await page.goto(teamPath(fixture.otherTeam));
  const channels = teamSection(page, "channels");
  const row = roomRow(channels, fixture.hidden.id);
  await expect(row).toHaveAttribute("data-access", "oversight");
  await expect(row).toContainText("Not a member, reading is recorded");
  await expect(row.locator("[data-slot=conversation-new]")).toHaveCount(0);
  await expect(channels).not.toContainText(/secret proof|\d+ new/);
  await row.getByRole("link").hover();
  await row.getByRole("link").focus();
  await capture(page, "team-oversight");
  expect(await oversightReads([fixture.hidden.id, fixture.plans.id, fixture.quiet.id]), "no read before the click").toBe(0);
  await row.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/app/messages/${fixture.hidden.id}$`));
  await expect.poll(() => oversightReads([fixture.hidden.id])).toBeGreaterThan(0);
  expect(await oversightReads([fixture.plans.id, fixture.quiet.id])).toBe(0);
  expect(errors).toEqual([]);
});

test("channels of a team: the member's counts, and a failure that is not none", async ({ page }) => {
  await openAs(page, fixture.colleague, teamPath(fixture.otherTeam));
  const channels = teamSection(page, "channels");
  await expect(channels.locator("[data-row-id]")).toHaveCount(1);
  await expect(roomRow(channels, fixture.hidden.id).locator("[data-slot=conversation-new]")).toHaveText("1 new message");
  await page.route(isRooms, unavailable);
  await page.reload();
  await expect(channels).toHaveAttribute("data-section-state", "error", SETTLED);
  await expect(channels).toContainText("The channels of this team could not be loaded.");
  await expect(channels).not.toContainText("No channels yet");
  await expect(teamSection(page, "members-workload").locator("[data-slot=workload-member]")).toHaveCount(3);
  await capture(page, "team-channels-error");
});

test("journey 18: the Director follows project health to its evidence and overrides it with a reason", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const milestone = `Launch day ${shortId()}`;
  await withApi(fixture.lead, async (api) => {
    const { version } = await readProject(api, fixture.project.id);
    const response = await api.post(`/api/v1/projects/${fixture.project.id}/baselines`, {
      headers: commandHeaders(),
      data: { expectedVersion: version, addMilestones: [{ name: milestone, weight: 100, targetDate: wibDate(-3) }] },
    });
    expect(response.status(), await response.text()).toBe(201);
  });
  // A member may read the health, not override it.
  await withApi(fixture.member, async (api) => {
    const { version } = await readProject(api, fixture.project.id);
    const refused = await api.post(`/api/v1/projects/${fixture.project.id}/health/override`, {
      headers: commandHeaders(),
      data: { health: "on_track", reason: "I think it is fine.", expectedVersion: version },
    });
    expect(refused.status()).toBe(403);
    const { health } = (await (await api.get(`/api/v1/projects/${fixture.project.id}/health`)).json()) as { health: { override: unknown } };
    expect(health.override).toBeNull();
  });
  await openAs(page, fixture.member, `/app/projects/${fixture.project.id}`);
  await expect(page.locator("[data-slot=project-health]").first()).toHaveAttribute("data-health", "off_track");
  await expect(page.getByRole("button", { name: "Override health" })).toHaveCount(0);
  await page.context().clearCookies();
  await openAs(page, fixture.lead, "/app");
  const offTrack = page.locator("[data-overview-count=off_track]");
  await expect(offTrack.locator("[data-slot=overview-count-value]")).toHaveText(/^1\b/);
  await offTrack.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/projects\?health=off_track$/);
  await expect(page.locator("[data-slot=data-table] tbody [data-peek-trigger]")).toHaveText([fixture.project.name]);
  await page.goBack();
  await expect(offTrack).toBeFocused();

  await page.goto(`/app/projects/${fixture.project.id}`);
  const health = page.locator("[data-slot=project-health]").first();
  await expect(health.locator("[data-slot=health-reason]")).toContainText(`Milestone "${milestone}" is 3 days past its target date`);
  await page.getByRole("button", { name: "Override health" }).click();
  const dialog = page.getByRole("dialog", { name: "Override health" });
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await expect(dialog, "no override without a reason").toBeVisible();
  await dialog.getByRole("radio", { name: "At risk" }).check();
  await dialog.getByLabel("Reason").fill("The client moved the launch.");
  await dialog.getByRole("button", { name: "Override for 7 days" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(health.locator("[data-slot=health-override]")).toContainText("(computed: Off track)");
  await expect(health.locator("[data-slot=health-override-reason]")).toHaveText("Override reason: The client moved the launch.");
  await expect(health.locator("[data-slot=health-override-expiry]")).toContainText("Override expires");
  expect(errors).toEqual([]);
});

test("Inbox: an unread count that is not known is not zero, and a filter that cannot be checked says so", async ({ page }) => {
  const isCount = (url: URL) => url.pathname === "/api/v1/inbox/unread-count";
  const isCapabilities = (url: URL) => url.pathname === `${ROOMS_API}/capabilities`;
  await page.route(isCount, unavailable);
  await page.route(isCapabilities, unavailable);
  await openAs(page, fixture.member, "/app/inbox?tab=updates&filter=messages");
  const status = page.locator("[data-slot=inbox-unread-status]");
  await expect(status).toHaveText("Unread items could not be counted.", SETTLED);
  const notice = page.locator("[data-slot=inbox-filter-unknown]");
  await expect(notice).toContainText("The Messages filter could not be loaded, so all updates show.");
  await expect(page.locator("[data-kind]")).toHaveCount(2);
  await capture(page, "inbox-unknown");

  await expect(notice.getByRole("button")).toHaveText("Try again", SETTLED);
  await page.unroute(isCapabilities, unavailable);
  await page.unroute(isCount, unavailable);
  await notice.getByRole("button").click();
  await expect(notice).toHaveCount(0);
  const filter = page.getByRole("button", { name: "Messages", exact: true });
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(filter).toBeFocused();
  await expect(page.locator("[data-kind]")).toHaveCount(1);
  await expect(page.locator("[data-kind]")).toHaveAttribute("data-kind", "message_mentioned");
  await comeBack(page);
  await expect(status).toHaveText(/^\d+ unread$/, SETTLED);
  await page.route(isCount, unavailable);
  await comeBack(page);
  await expect(status).toHaveText(/^\d+ unread when last checked$/, SETTLED);
});

test("the Inbox filter of the address waits for the capabilities, and falls away when rooms are off", async ({ page }) => {
  await signIn(page.context(), fixture.member);
  const calls = recordApi(page);
  let arrived = () => {};
  let release = () => {};
  const asked = new Promise<void>((resolve) => (arrived = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/capabilities`,
    async (route) => {
      arrived();
      await held;
      await route.fulfill({ json: { ok: true, rooms: false, dms: false, saves: false, taskLinking: false, messageSearch: false } });
    },
  );
  await page.goto("/app/inbox?tab=updates&filter=messages");
  await asked;
  await expect(page.locator("[data-inbox-list-state]")).toHaveAttribute("data-inbox-list-state", "loading");
  await expect(page.locator("main button[aria-pressed], [data-slot=inbox-filter-unknown]")).toHaveCount(0);
  expect(calls.filter((call) => call === "GET /api/v1/inbox")).toEqual([]);
  release();
  await expect(page.locator("[data-kind]")).toHaveCount(2);
  await expect(page.locator("main button[aria-pressed], [data-slot=inbox-filter-unknown]")).toHaveCount(0);
});

test("an empty Inbox whose refresh failed says so", async ({ page }) => {
  await openAs(page, fixture.outsider, "/app/inbox?tab=updates");
  const list = page.locator("[data-inbox-list-state]");
  await expect(list).toHaveAttribute("data-inbox-list-state", "empty");
  await expect(list.getByRole("alert")).toHaveCount(0);
  await page.route((url) => url.pathname === "/api/v1/inbox", unavailable);
  await comeBack(page);
  await expect(list.getByRole("alert")).toHaveText("The inbox could not be refreshed. There may be new items.", SETTLED);
});

test("switching the team starts its page fresh, and Back finds the opened member again", async ({ page }) => {
  // All but the one in a project of the other team.
  const listed = (await countsOf(fixture.lead, fixture.colleagueId)).openTaskCount - 1;
  await openAs(page, fixture.lead, teamPath(fixture.team));
  const toggle = memberRow(page, fixture.colleagueId).getByRole("button");
  await toggle.click();
  await expect(memberTasks(page)).toHaveCount(listed);
  await page.getByRole("combobox", { name: "Team" }).click();
  await page.getByRole("option", { name: fixture.otherTeam.name }).click();
  await expect(page).toHaveURL(new RegExp(`${teamPath(fixture.otherTeam)}$`));
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("[data-slot=workload-tasks]")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${teamPath(fixture.team)}$`));
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(memberTasks(page)).toHaveCount(listed);
});

test("a person without a project still sees the channels of their teams, and Back finds the room when the features come late", async ({ page }) => {
  const { persona, room } = await withApi(OWNER_PERSONA, async (owner) => {
    const invited = await invite(owner, "staff", "Nina New");
    const id = await withApi(invited, userIdOf);
    const team = await addTeamMember(owner, await createTeam(owner, `New ${shortId()}`), id);
    return { persona: invited, room: await openRoom(owner, { kind: "team", teamId: team.id, name: `Welcome ${shortId()}` }) };
  });
  await openAs(page, persona, "/app");
  await expect(page.locator("main[data-overview-state=no-projects]")).toBeVisible();
  const link = roomRow(overview(page, "conversations"), room.id).getByRole("link");
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/app/messages/${room.id}$`));
  await page.goBack();
  await expect(link).toBeFocused();
  // A reload asks for the features again, after everything else is there.
  const held = await holdNextRequest(page, `${ROOMS_API}/capabilities`);
  await page.reload();
  await held.arrived;
  await expect(page.locator("main[data-overview-state=no-projects]")).toBeVisible();
  await expect(page.locator("main h1")).not.toBeFocused();
  await held.release();
  await expect(link).toBeFocused();
});

test("whoever moves the focus while the page still loads is not called back", async ({ page }) => {
  await openAs(page, fixture.lead, "/app");
  const link = roomRow(overview(page, "conversations"), fixture.plans.id).getByRole("link");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/app/messages/${fixture.plans.id}$`));
  // The address changes before the screen does.
  await expect(page.locator("section[data-room-state]")).toBeVisible();
  const held = await holdRooms(page);
  await page.goBack();
  await held.arrived;
  await expect(overview(page, "conversations")).toHaveAttribute("data-section-state", "loading");
  const other = page.locator("[data-overview-count=active]");
  await other.focus();
  await other.evaluate((element) => (element as HTMLElement).blur());
  await held.release();
  await expect(link).toBeVisible();
  await expect(link).not.toBeFocused();
});

test("a control that goes away by a second press hands the focus on", async ({ page }) => {
  await openAs(page, fixture.lead, "/app");
  const section = overview(page, "conversations");
  await expect(section).toHaveAttribute("data-section-state", "ready");
  await page.route(isRooms, unavailable);
  await comeBack(page);
  await expect(section).toHaveAttribute("data-section-state", "stale", SETTLED);
  const retry = section.getByRole("button", { name: /^Retry/ });
  await retry.click();
  await expect(retry).toHaveText("Retrying…");
  await expect(retry).toHaveText("Retry", SETTLED);
  await expect(retry).toBeFocused();
  await page.unroute(isRooms, unavailable);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect.poll(() => focusedSection(page)).toBe("conversations");
});

test("rooms, saves and tasks of an earlier visit show only once this visit read them, also when that fails", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Primary" });
  await openAs(page, fixture.member, "/app");
  const rooms = overview(page, "conversations");
  await expect(roomRow(rooms, fixture.plans.id)).toBeVisible();
  await nav.getByRole("link", { name: "My Work" }).click();
  await expect(page.locator("[data-my-work-state=ready]")).toBeVisible();
  const held = await holdRooms(page);
  await page.goBack();
  await held.arrived;
  await expect(rooms).toHaveAttribute("data-section-state", "loading");
  await expect(page.locator("main")).not.toContainText(fixture.plans.name);
  await held.release();
  await expect(roomRow(rooms, fixture.plans.id)).toBeVisible();

  await nav.getByRole("link", { name: "My Work" }).click();
  await expect(page.locator("[data-my-work-state=ready]")).toBeVisible();
  await page.route(isRooms, unavailable);
  await page.goBack();
  await expect(rooms).toHaveAttribute("data-section-state", "error", SETTLED);
  await expect(page.locator("main")).not.toContainText(fixture.plans.name);
  await page.unroute(isRooms, unavailable);

  // The saves go straight from one screen to the other.
  await page.goto("/app/messages/saved");
  await expect(page.locator(`[data-saved-message="${fixture.saved.older}"]`)).toBeVisible();
  const isSaved = (url: URL) => url.pathname === SAVED_API;
  await page.route(isSaved, unavailable);
  await nav.getByRole("link", { name: "My Work" }).click();
  await expect(savedSection(page)).toHaveAttribute("data-saved-section", "loading");
  await expect(page.locator("main")).not.toContainText("first plan");
  await expect(savedSection(page)).toHaveAttribute("data-saved-section", "error", SETTLED);
  await expect(page.locator("main")).not.toContainText("first plan");
});

test("leaving the team takes rooms, saves and tasks off the open screens", async ({ page }) => {
  await openAs(page, fixture.member, "/app");
  const work = await page.context().newPage();
  await work.goto("/app/work");
  await expect(roomRow(overview(page, "conversations"), fixture.plans.id)).toBeVisible();
  await expect(overview(page, "my-next-work")).toContainText("Send the invitation");
  await expect(savedSection(work)).toContainText("first plan");
  await expect(work.locator("main")).toContainText("Send the invitation");
  fixture.team = await removeFromTeam(fixture.team, fixture.memberId);
  await comeBack(page);
  // Without a project and a room there is one first-run state, and no empty section.
  await expect(page.locator("main[data-overview-state=no-projects]")).toBeVisible();
  await expect(page.locator("[data-overview-section]")).toHaveCount(0);
  await comeBack(work);
  await expect(savedSection(work)).toHaveAttribute("data-saved-section", "empty");
  await expect(work.locator("[data-my-work-state=nothing-assigned]")).toBeVisible();
  for (const screen of [page, work]) {
    for (const text of [fixture.plans.name, "first plan", "Send the invitation", "Collect old photos"]) {
      await expect(screen.locator("main")).not.toContainText(text);
    }
  }
});
