import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, userIdOf, type Persona } from "./helpers/session-personas";
import { captureEvidenceScreenshot, saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";
import { addTeamMember, createProject, createTeam, shortId, type FixtureTeam } from "./member-admin-fixture";
import {
  capabilitiesAnswer,
  closeProject,
  comeBack,
  DESKTOP,
  errorEnvelope,
  GATE_VIEWPORTS,
  invite,
  openRoom,
  oversightReads,
  post,
  recordApi,
  removeFromTeam,
  ROOMS_API,
  shown,
  signIn,
  TABS,
  taskCount,
  withApi,
} from "./messages-fixture";

// TASK-120 (AC-28, `HM-R5`): the command palette with recent items, favorites
// and create commands, journeys 11 and 12, over the real Worker. A mocked
// answer stands only for a failure, a refusal, a long list or a feature that is
// off. `gate:workspace-shortcuts` gates the snapshots.

const GATE_GROUP = "workspace-shortcuts";
/** Screenshots are written only on request, so a check changes no tracked file. */
const EVIDENCE_DIR = process.env.WORKSPACE_SHORTCUTS_EVIDENCE_DIR;
const MIN_TOUCH_PX = 44;
const PROJECTS_API = "/api/v1/projects";
/** Asks for no room and no list of projects of its own, so every such request is the palette's. */
const QUIET_PAGE = "/app/updates";
/** A read that fails is tried again three times before it counts as failed. */
const SETTLED = { timeout: 20_000 };

interface Named {
  id: string;
  name: string;
}

interface Fixture {
  suffix: string;
  team: FixtureTeam;
  lead: Persona;
  leadId: string;
  staff: Persona;
  staffId: string;
  /** Leaves the team during its test. */
  leaver: Persona;
  leaverId: string;
  plans: Named;
  release: Named;
  /** Made by the owner, who is not in the team. */
  press: Named;
  harbor: Named;
  closed: Named;
}

let fixture: Fixture;

test.describe.configure({ mode: "default" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
  const suffix = shortId();
  fixture = await withApi(OWNER_PERSONA, async (owner) => {
    const lead = await invite(owner, "director", "Lala Lead");
    const staff = await invite(owner, "staff", "Sari Staff");
    const leaver = await invite(owner, "staff", "Lukas Leaver");
    const [leadId, staffId, leaverId] = (await Promise.all([lead, staff, leaver].map((persona) => withApi(persona, userIdOf)))) as [
      string,
      string,
      string,
    ];
    let team = await createTeam(owner, `Studio ${suffix}`);
    for (const id of [leadId, staffId, leaverId]) team = await addTeamMember(owner, team, id);
    const harbor = await createProject(owner, { name: `Harbor site ${suffix}`, teamIds: [team.id], ownerUserId: leadId });
    const closed = await createProject(owner, { name: `Old poster ${suffix}`, teamIds: [team.id], ownerUserId: leadId });
    await closeProject(closed.id);
    return withApi(lead, async (leadApi) => {
      const plans = await openRoom(leadApi, { kind: "team", teamId: team.id, name: `Plans ${suffix}` });
      const release = await openRoom(leadApi, { kind: "team", teamId: team.id, name: `Release ${suffix}` });
      const press = await openRoom(owner, { kind: "team", teamId: team.id, name: `Press ${suffix}` });
      await post(leadApi, press.id, "The proof is at the printer.");
      const ref = ({ id, name }: Named): Named => ({ id, name });
      return {
        suffix,
        team,
        lead,
        leadId,
        staff,
        staffId,
        leaver,
        leaverId,
        plans: ref(plans),
        release: ref(release),
        press: ref(press),
        harbor: ref(harbor),
        closed: ref(closed),
      };
    });
  });
});

const button = (page: Page): Locator => page.getByRole("button", { name: "Shortcuts", exact: true });
const palette = (page: Page): Locator => page.getByRole("dialog", { name: "Shortcuts" });
const field = (page: Page): Locator => palette(page).getByRole("combobox", { name: "Find a shortcut" });
const options = (page: Page): Locator => palette(page).getByRole("option");
const option = (page: Page, key: string): Locator => palette(page).locator(`[data-shortcut="${key}"]`);
const group = (page: Page, name: string): Locator => palette(page).getByRole("group", { name });
const note = (page: Page): Locator => palette(page).locator("[data-slot=shortcuts-note]");
const failed = (page: Page): Locator => palette(page).locator("[data-slot=shortcuts-failed]");
const active = (page: Page): Locator => palette(page).locator("[role=option][aria-selected=true]");
const roomOpen = (page: Page): Locator => page.locator("section[data-room-state=open]");
const roomUrl = (id: string): RegExp => new RegExp(`/app/messages/${id}$`);
const projectUrl = (id: string): RegExp => new RegExp(`/app/projects/${id}$`);
const isRooms = (url: URL): boolean => url.pathname === ROOMS_API;
const isProjects = (url: URL): boolean => url.pathname === PROJECTS_API;
const refuse = (status: number, error: string) => (route: Route) => route.fulfill(errorEnvelope(status, error));
const unavailable = refuse(503, "TEMPORARILY_UNAVAILABLE");
/** Reads of rooms, messages or saves; the capabilities are neither. */
const FEATURE_READ = /\/conversations(?!\/capabilities)|\/messages\//;
/** A write, except that reading a room marks it as read. */
const writesOf = (calls: readonly string[]) => calls.filter((call) => !call.startsWith("GET ") && !call.endsWith("/read"));

async function openAs(page: Page, persona: Persona, appPath = QUIET_PAGE, viewport: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(viewport);
  await signIn(page.context(), persona);
  const answer = capabilitiesAnswer(page);
  await page.goto(appPath);
  await expect(button(page)).toBeVisible();
  // On a phone the shell itself does not ask.
  if (viewport !== TABS) await shown(page, answer);
  else answer.catch(() => undefined);
}

/** Opens the palette and waits until it knows what the person can open. */
async function openPalette(page: Page): Promise<void> {
  await button(page).click();
  await expect(field(page)).toBeFocused();
  await expect(note(page).filter({ hasText: "Checking" })).toHaveCount(0);
}

/** Finds something by its name and opens it, all with the keyboard. */
async function goTo(page: Page, target: Named, key: string): Promise<void> {
  await openPalette(page);
  await page.keyboard.type(target.name);
  await expect(option(page, key)).toBeVisible();
  while ((await active(page).getAttribute("data-shortcut")) !== key) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
}

async function goToRoom(page: Page, room: Named): Promise<void> {
  await goTo(page, room, `match-room-${room.id}`);
  await expect(page).toHaveURL(roomUrl(room.id));
  await expect(roomOpen(page)).toBeVisible();
}

async function goToProject(page: Page, project: Named): Promise<void> {
  await goTo(page, project, `match-project-${project.id}`);
  await expect(page).toHaveURL(projectUrl(project.id));
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
}

const recentKeys = (page: Page) =>
  palette(page)
    .locator("[data-shortcut^=recent-]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-shortcut")));

/** The page asks again for what it shows, as when the person comes back to it. */
async function refresh(page: Page, matches: (url: URL) => boolean): Promise<void> {
  const answer = page.waitForResponse((response) => matches(new URL(response.url())));
  await comeBack(page);
  await shown(page, answer);
}

/** `dms` can only be `false`: the contract refuses another answer while TASK-117 is deferred. */
async function answerCapabilities(page: Page, on: readonly string[]): Promise<void> {
  const flags = Object.fromEntries(["rooms", "dms", "saves", "taskLinking", "messageSearch"].map((flag) => [flag, on.includes(flag)]));
  await page.route(
    (url) => url.pathname === `${ROOMS_API}/capabilities`,
    (route) => route.fulfill({ json: { ok: true, ...flags } }),
  );
}

/** The dialog moves to a new size, also after the viewport changed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function expectInsideViewport(page: Page): Promise<void> {
  await settle(page);
  const box = (await palette(page).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
}

/** A line in the border token ends the list exactly while more of it is below; nothing lies over the text; the list ends inside the card. */
async function expectListEnd(page: Page): Promise<void> {
  const area = palette(page).locator("[data-slot=shortcuts-scroll]");
  const state = () =>
    area.evaluate((element) => {
      const style = getComputedStyle(element);
      const token = document.createElement("i");
      token.className = "border border-border";
      document.body.append(token);
      const border = getComputedStyle(token).borderTopColor;
      token.remove();
      // A mask, or a layer placed over the rows (the screen reader status is out of sight).
      const covers = [element, ...element.querySelectorAll("*")].filter((node) => {
        const { maskImage, position } = getComputedStyle(node);
        return maskImage !== "none" || ((position === "absolute" || position === "sticky") && !node.classList.contains("sr-only"));
      }).length;
      return {
        more: element.scrollHeight - element.scrollTop - element.clientHeight > 1,
        width: style.borderBottomWidth,
        color: style.borderBottomColor,
        border,
        covers,
      };
    });
  // Always 1 px, so nothing moves: the border token while more is below, else transparent.
  await expect
    .poll(async () => {
      const { more, width, color, border } = await state();
      return width === "1px" && color === (more ? border : "rgba(0, 0, 0, 0)");
    })
    .toBe(true);
  expect((await state()).covers).toBe(0);
  const [list, card] = [(await area.boundingBox())!, (await palette(page).boundingBox())!];
  expect(card.y + card.height - (list.y + list.height)).toBeGreaterThanOrEqual(16);
}

async function capture(page: Page, name: string): Promise<void> {
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.mouse.move(0, 0);
    await expectInsideViewport(page);
    await expectListEnd(page);
    const overflow = await page.evaluate(() => {
      const dialog = document.querySelector("[data-slot=shortcuts-palette]")!;
      return [document.documentElement, dialog, ...dialog.querySelectorAll("*")].filter(
        (element) => element.scrollWidth - element.clientWidth > 1 && element.clientWidth > 1 && getComputedStyle(element).display !== "inline",
      ).length;
    });
    expect(overflow, `${name} at ${viewport.width} px scrolls sideways`).toBe(0);
    if (viewport.width === TABS.width) {
      for (const control of await palette(page).locator("[role=option], button, input").all()) {
        const box = (await control.boundingBox())!;
        expect(Math.round(Math.min(box.width, box.height)), `${name}: ${await control.innerText()}`).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
      }
    }
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    if (EVIDENCE_DIR) {
      await captureEvidenceScreenshot(page, path.join(EVIDENCE_DIR, `${name}-${viewport.width}.png`), { fullPage: false });
    }
  }
}

test("keyboard: Ctrl+K opens and closes, Escape returns the focus, arrows and Enter open a recent item, nothing is written", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  await openAs(page, fixture.staff);
  const calls = recordApi(page);
  const work = page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "My Work" });
  await work.focus();
  await page.keyboard.press("Control+k");
  await expect(field(page)).toBeFocused();
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(work).toBeFocused();
  await page.keyboard.press("Meta+k");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(palette(page)).toHaveCount(0);
  await expect(work).toBeFocused();

  await goToRoom(page, fixture.plans);
  // The page that opened has the focus, not its body.
  await expect(page.locator("#app-content")).toBeFocused();
  await goToProject(page, fixture.harbor);
  await goToRoom(page, fixture.release);
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await expect.poll(() => recentKeys(page)).toEqual([
    `recent-room-${fixture.plans.id}`,
    `recent-room-${fixture.release.id}`,
    `recent-project-${fixture.harbor.id}`,
  ]);
  await expect(option(page, `recent-room-${fixture.plans.id}`)).toHaveText(`${fixture.plans.name}Team: ${fixture.team.name}`);
  // The first option waits for Enter; the arrows go around the ends.
  await expect(active(page)).toHaveAttribute("data-shortcut", `recent-room-${fixture.plans.id}`);
  await page.keyboard.press("ArrowUp");
  await expect(active(page)).toHaveAttribute("data-shortcut", (await options(page).last().getAttribute("data-shortcut"))!);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(active(page)).toHaveAttribute("data-shortcut", `recent-project-${fixture.harbor.id}`);
  await expect(field(page)).toHaveAttribute("aria-activedescendant", (await active(page).getAttribute("id"))!);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(projectUrl(fixture.harbor.id));
  expect(writesOf(calls)).toEqual([]);
  expect(errors).toEqual([]);
});

test("a key held from opening, a key of the input method and a dialog that is open choose and open nothing", async ({ page }) => {
  await openAs(page, fixture.lead);
  await button(page).focus();
  await page.keyboard.down("Enter");
  await expect(field(page)).toBeFocused();
  await expect(active(page)).toHaveAttribute("data-shortcut", "new-channel");
  // Without `up` the second press is a repeat.
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await field(page).evaluate((input) => {
    for (const key of ["ArrowDown", "Enter", "Escape"]) {
      input.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }));
    }
  });
  await expect(palette(page)).toBeVisible();
  await expect(active(page)).toHaveAttribute("data-shortcut", "new-channel");
  await page.keyboard.press("Enter");
  const form = page.getByRole("dialog", { name: "New team channel" });
  await expect(form).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(palette(page)).toHaveCount(0);
  await expect(form).toBeVisible();
});

test("at most five recent items, each once; Clear takes them away, a favorite stays until it is removed", async ({ page }) => {
  const extra = await withApi(OWNER_PERSONA, (owner) =>
    Promise.all(
      ["One", "Two", "Three"].map((name) => createProject(owner, { name: `${name} ${fixture.suffix}`, teamIds: [fixture.team.id], ownerUserId: fixture.leadId })),
    ),
  );
  await openAs(page, fixture.staff);
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await option(page, "favorite").click();
  await expect(option(page, "favorite")).toHaveText(`Remove from favorites${fixture.plans.name}`);
  await expect(field(page)).toBeFocused();
  await expect(option(page, `favorite-room-${fixture.plans.id}`)).toBeVisible();
  await page.keyboard.press("Escape");
  await goToProject(page, fixture.harbor);
  for (const project of extra) await goToProject(page, project);
  await goToProject(page, fixture.harbor);
  await goToRoom(page, fixture.release);
  await openPalette(page);
  await expect.poll(() => recentKeys(page)).toEqual([
    `recent-room-${fixture.release.id}`,
    `recent-project-${fixture.harbor.id}`,
    ...[...extra].reverse().map(({ id }) => `recent-project-${id}`),
  ]);

  // By keyboard, and the palette stays open for the next choice.
  await page.keyboard.type("clear rec");
  await page.keyboard.press("Enter");
  await expect(palette(page).getByRole("status")).toHaveText("Recent items cleared.");
  await field(page).fill("");
  await expect(group(page, "Recent")).toHaveCount(0);
  await expect(group(page, "Favorites").getByRole("option")).toHaveText([new RegExp(fixture.plans.name), "Clear favorites"]);
  for (const { name } of [fixture.release, fixture.harbor, ...extra]) {
    await expect(palette(page).getByRole("option").filter({ hasText: name }).and(palette(page).locator("[data-shortcut^=recent-]"))).toHaveCount(0);
  }
  await option(page, `favorite-room-${fixture.plans.id}`).click();
  await expect(page).toHaveURL(roomUrl(fixture.plans.id));
  await openPalette(page);
  await option(page, "favorite").click();
  await expect(option(page, "favorite")).toHaveText(`Add to favorites${fixture.plans.name}`);
  await expect(group(page, "Favorites")).toHaveCount(0);
});

test("recent items and favorites are stored nowhere: no write, nothing in the browser, gone with a reload", async ({ page }) => {
  // Every write to a storage of the page, also one that leaves its value as it was.
  await page.addInitScript(() => {
    const written: string[] = [];
    Object.assign(window, { storageWrites: written });
    for (const name of ["setItem", "removeItem", "clear"] as const) {
      const original = Storage.prototype[name] as (...args: unknown[]) => unknown;
      Object.defineProperty(Storage.prototype, name, {
        value(this: Storage, ...args: unknown[]) {
          written.push(`${name} ${String(args[0] ?? "")}`);
          return original.apply(this, args);
        },
      });
    }
  });
  await openAs(page, fixture.staff);
  const calls = recordApi(page);
  const stored = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  const writes = () => page.evaluate(() => (window as unknown as { storageWrites: string[] }).storageWrites.splice(0));
  await writes();
  const before = await stored();
  await goToProject(page, fixture.harbor);
  await openPalette(page);
  await option(page, "favorite").click();
  await page.keyboard.press("Escape");
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await option(page, "favorite").click();
  await expect(group(page, "Favorites").getByRole("option")).toHaveCount(3);
  await expect.poll(() => recentKeys(page)).toEqual([`recent-room-${fixture.plans.id}`, `recent-project-${fixture.harbor.id}`]);
  expect(await stored()).toBe(before);
  expect(await writes()).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/favorite|recent/i);
  await page.reload();
  await expect(roomOpen(page)).toBeVisible();
  await openPalette(page);
  // Only what the reload itself opened.
  await expect.poll(() => recentKeys(page)).toEqual([`recent-room-${fixture.plans.id}`]);
  await expect(group(page, "Favorites")).toHaveCount(0);
  expect(writesOf(calls)).toEqual([]);
});

test("a project that did not open is no recent item, also after access comes", async ({ page }) => {
  const { hidden, team } = await withApi(OWNER_PERSONA, async (owner) => {
    const other = await createTeam(owner, `Vault ${shortId()}`);
    return { team: other, hidden: await createProject(owner, { name: `Vault plan ${shortId()}`, teamIds: [other.id], ownerUserId: await userIdOf(owner) }) };
  });
  await openAs(page, fixture.staff, `/app/projects/${hidden.id}`);
  await expect(page.locator("main[data-project-state=not-found]")).toBeVisible();
  await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, team, fixture.staffId));
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
  await openPalette(page);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await page.keyboard.press("Escape");
  await goToProject(page, hidden);
  await openPalette(page);
  await expect(option(page, `recent-project-${hidden.id}`)).toBeVisible();
});

test("after removal from the team its channel and project leave the open palette without a click and never come back", async ({ page }) => {
  await openAs(page, fixture.leaver);
  await goToProject(page, fixture.harbor);
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await option(page, "favorite").click();
  await expect(option(page, `favorite-room-${fixture.plans.id}`)).toBeVisible();
  await expect(option(page, `recent-project-${fixture.harbor.id}`)).toBeVisible();
  const row = option(page, `recent-room-${fixture.plans.id}`);
  while ((await row.getAttribute("aria-selected")) !== "true") await page.keyboard.press("ArrowDown");

  fixture.team = await removeFromTeam(fixture.team, fixture.leaverId);
  const projects = page.waitForResponse((response) => isProjects(new URL(response.url())));
  await refresh(page, isRooms);
  await shown(page, projects);
  await expect(palette(page)).not.toContainText(fixture.plans.name);
  await expect(palette(page)).not.toContainText(fixture.harbor.name);
  await expect(field(page)).toBeFocused();
  await expect(active(page)).toHaveAttribute("data-shortcut", "saved");
  for (const name of [fixture.plans.name, fixture.harbor.name]) {
    await field(page).fill(name);
    await expect(note(page)).toHaveText("No matching items or actions.");
    await expect(palette(page).locator("[data-shortcut^=match-]")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");

  // A new grant is no reason to show the old pointers again.
  await withApi(OWNER_PERSONA, async (owner) => {
    fixture.team = await addTeamMember(owner, fixture.team, fixture.leaverId);
  });
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
  await openPalette(page);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await expect(group(page, "Favorites")).toHaveCount(0);
  await page.keyboard.type(fixture.plans.name);
  await expect(option(page, `match-room-${fixture.plans.id}`)).toBeVisible();
});

test("a name shows only after this opening of the palette confirmed it, also when that fails", async ({ page }) => {
  await openAs(page, fixture.staff);
  await goToProject(page, fixture.harbor);
  await goToRoom(page, fixture.plans);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
  await expect(page).toHaveURL(new RegExp(QUIET_PAGE));

  // One route has to stay: without any, Playwright lets every held request go.
  await page.route("**/no-such-path", (route) => route.continue());
  const heldRooms = await holdNextRequest(page, ROOMS_API);
  const heldProjects = await holdNextRequest(page, PROJECTS_API);
  await button(page).click();
  await Promise.all([heldRooms.arrived, heldProjects.arrived]);
  await expect(note(page)).toHaveText("Checking what you can open…");
  await expect(palette(page)).not.toContainText(fixture.suffix);
  await field(page).fill(fixture.plans.name);
  await expect(note(page)).toHaveText("Looking through conversations and projects…");
  await expect(palette(page).locator("[data-shortcut^=match-]")).toHaveCount(0);
  await heldRooms.release();
  await expect(option(page, `match-room-${fixture.plans.id}`)).toBeVisible();
  await heldProjects.release();
  await expect(note(page)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.route(isRooms, unavailable);
  await page.route(isProjects, unavailable);
  await button(page).click();
  await expect(failed(page)).toContainText("Conversations and projects could not be loaded.", SETTLED);
  await expect(note(page)).toHaveCount(0);
  await expect(palette(page)).not.toContainText(fixture.suffix);
  await field(page).fill(fixture.plans.name);
  // Not found is not the same as not known.
  await expect(palette(page)).not.toContainText("No matching items");
  await field(page).fill("");
  await capture(page, "failed");
  await page.setViewportSize(DESKTOP);

  await page.unroute(isRooms, unavailable);
  await page.unroute(isProjects, unavailable);
  await failed(page).getByRole("button", { name: "Try again" }).focus();
  await page.keyboard.press("Enter");
  await expect(field(page)).toBeFocused();
  await expect(failed(page)).toHaveCount(0);
  await expect.poll(() => recentKeys(page)).toEqual([`recent-room-${fixture.plans.id}`, `recent-project-${fixture.harbor.id}`]);

  // A later refresh that fails keeps what was confirmed and says so.
  await page.route(isRooms, unavailable);
  await comeBack(page);
  await expect(failed(page)).toContainText("Conversations could not be refreshed.", SETTLED);
  await expect(failed(page)).not.toContainText("Projects");
  await expect(option(page, `recent-room-${fixture.plans.id}`)).toBeVisible();
  await page.keyboard.press("Escape");

  // Failures of two kinds keep a sentence each.
  const projectsRead = page.waitForResponse((response) => isProjects(new URL(response.url())) && response.ok());
  await button(page).click();
  await shown(page, projectsRead);
  await expect(failed(page).locator("p")).toHaveText("Conversations could not be loaded.", SETTLED);
  await page.route(isProjects, unavailable);
  await comeBack(page);
  await expect(failed(page).locator("p")).toHaveText("Conversations could not be loaded. Projects could not be refreshed.", SETTLED);
});

test("a refusal of the rooms or the projects clears their names and ends the refresh", async ({ page }) => {
  await openAs(page, fixture.lead);
  for (const [status, error] of [
    [404, "NOT_FOUND"],
    [403, "FORBIDDEN"],
  ] as const) {
    await page.goto(QUIET_PAGE);
    await goToRoom(page, fixture.plans);
    await goToProject(page, fixture.harbor);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
    await openPalette(page);
    await expect(option(page, `recent-room-${fixture.plans.id}`)).toBeVisible();
    await expect(option(page, "new-channel")).toBeVisible();

    const answer = refuse(status, error);
    await page.route(isRooms, answer);
    // The projects are asked again too: a read under way would answer for the refused one below.
    await Promise.all([shown(page, page.waitForResponse((response) => isProjects(new URL(response.url())))), refresh(page, isRooms)]);
    await expect(palette(page), `${status}`).not.toContainText(fixture.plans.name);
    // The capabilities go on saying that rooms are on: the refusal alone decides.
    await expect(option(page, "new-channel"), `${status}`).toHaveCount(0);
    await expect(option(page, "saved"), `${status}`).toHaveCount(0);
    await expect(option(page, `recent-project-${fixture.harbor.id}`)).toBeVisible();
    await expect(failed(page)).toHaveCount(0);

    await page.route(isProjects, answer);
    await refresh(page, isProjects);
    await expect(palette(page), `${status}`).not.toContainText(fixture.suffix);
    await expect(field(page)).toBeFocused();
    const calls = recordApi(page);
    // This one is still asked for, so its answer says that the page came back.
    await refresh(page, (url) => url.pathname === "/api/v1/me");
    expect(calls.filter((call) => call === `GET ${ROOMS_API}` || call === `GET ${PROJECTS_API}`)).toEqual([]);
    await page.unroute(isRooms, answer);
    await page.unroute(isProjects, answer);
  }
});

test("another person at the same page sees nothing of the one before, with and without a sign-out", async ({ page }) => {
  await openAs(page, fixture.staff);
  const signInHere = async (persona: Persona) => {
    await page.getByRole("button", { name: /^Account menu/ }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((url) => url.pathname === "/sign-in");
    await page.getByLabel("Email").fill(persona.email);
    await page.getByLabel("Password").fill(persona.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/app");
  };
  // Survives as long as the page is not loaded again.
  await page.evaluate(() => Object.assign(window, { samePage: true }));
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await option(page, "favorite").click();
  await page.keyboard.press("Escape");
  await signInHere(fixture.lead);
  await openPalette(page);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await expect(group(page, "Favorites")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await signInHere(fixture.staff);
  await openPalette(page);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await expect(group(page, "Favorites")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The session of someone else, taken over while the palette is open.
  await goToRoom(page, fixture.release);
  await openPalette(page);
  await option(page, "favorite").click();
  await expect(option(page, `favorite-room-${fixture.release.id}`)).toBeVisible();
  await expect(option(page, `recent-room-${fixture.release.id}`)).toBeVisible();
  for (const persona of [fixture.lead, fixture.staff]) {
    await signIn(page.context(), persona);
    await refresh(page, (url) => url.pathname === "/api/v1/me");
    await expect(palette(page)).toHaveCount(0);
    await openPalette(page);
    await expect(note(page), persona.name).toHaveText("What you open in this session shows here.");
    await expect(group(page, "Favorites"), persona.name).toHaveCount(0);
    await expect(palette(page).locator("[data-shortcut^=recent-], [data-shortcut^=favorite-]"), persona.name).toHaveCount(0);
  }
  expect(await page.evaluate(() => "samePage" in window)).toBe(true);
});

test("Staff see no command for a team channel or a project, and nothing asks for the teams", async ({ page }) => {
  // From the first request on.
  const calls = recordApi(page);
  await openAs(page, fixture.staff);
  await openPalette(page);
  await expect(option(page, "saved")).toBeVisible();
  await expect(options(page)).toHaveText(["Saved messages"]);
  await field(page).fill("new");
  await expect(note(page)).toHaveText("No matching items or actions.");
  await expect(palette(page)).not.toContainText(/direct message|\bDM\b/i);
  await page.keyboard.press("Escape");
  await goToProject(page, fixture.harbor);
  await openPalette(page);
  await expect(group(page, "Actions").getByRole("option")).toHaveText([
    `New taskIn ${fixture.harbor.name}`,
    "Saved messages",
    `Add to favorites${fixture.harbor.name}`,
  ]);
  await page.keyboard.press("Escape");
  await goToProject(page, fixture.closed);
  await openPalette(page);
  await expect(group(page, "Actions").getByRole("option")).toHaveText(["Saved messages", `Add to favorites${fixture.closed.name}`]);
  expect(calls).toContain(`GET ${ROOMS_API}`);
  expect(calls).not.toContain("GET /api/v1/teams");
});

test("a leader opens each form from the palette and cancels it: nothing is written and the focus returns", async ({ page }) => {
  await openAs(page, fixture.lead, `/app/projects/${fixture.harbor.id}`);
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
  const calls = recordApi(page);
  const tasks = await taskCount(fixture.harbor.id);
  const origin = page.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Tasks" });
  await openPalette(page);
  await expect(group(page, "Actions").getByRole("option")).toHaveText([
    `New taskIn ${fixture.harbor.name}`,
    "New team channel",
    "New project",
    "Saved messages",
    `Add to favorites${fixture.harbor.name}`,
  ]);
  await expect(palette(page)).not.toContainText(/direct message|\bDM\b/i);
  await page.keyboard.press("Escape");
  for (const [key, name] of [
    ["new-task", "New task"],
    ["new-channel", "New team channel"],
    ["new-project", "New project"],
  ] as const) {
    const form = page.getByRole("dialog", { name, exact: true });
    for (const cancel of ["Escape", "Cancel"]) {
      await origin.focus();
      await page.keyboard.press("Control+k");
      await expect(option(page, key)).toBeVisible();
      if (cancel === "Escape") {
        await page.keyboard.type(name);
        await expect(active(page)).toHaveAttribute("data-shortcut", key);
        await page.keyboard.press("Enter");
      } else await option(page, key).click();
      await expect(form, name).toBeVisible();
      await expect(palette(page)).toHaveCount(0);
      await expect.poll(() => form.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      if (cancel === "Escape") await page.keyboard.press("Escape");
      else {
        await form.getByRole("textbox").first().fill("Not to be kept");
        await form.getByRole("button", { name: "Cancel" }).click();
      }
      await expect(form).toHaveCount(0);
      await expect(origin, `${name}, ${cancel}`).toBeFocused();
    }
  }
  expect(writesOf(calls)).toEqual([]);
  expect(await taskCount(fixture.harbor.id)).toBe(tasks);
});

test("a form from the palette creates once and leads to what it created", async ({ page }) => {
  await openAs(page, fixture.lead, `/app/projects/${fixture.harbor.id}`);
  await expect(page.locator("main[data-project-state=ready]")).toBeVisible();
  const calls = recordApi(page);
  const tasks = await taskCount(fixture.harbor.id);
  await openPalette(page);
  await option(page, "new-task").click();
  const taskForm = page.getByRole("dialog", { name: "New task", exact: true });
  await taskForm.getByLabel("Title").fill("Check the pier photo");
  await taskForm.getByRole("button", { name: "Create task" }).click();
  await expect(taskForm).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(await taskCount(fixture.harbor.id)).toBe(tasks + 1);

  await openPalette(page);
  await option(page, "new-channel").click();
  const channelForm = page.getByRole("dialog", { name: "New team channel" });
  await channelForm.getByLabel("Channel name").fill(`Harbor talk ${fixture.suffix}`);
  await channelForm.getByRole("button", { name: "Create channel" }).click();
  await expect(roomOpen(page)).toBeVisible();
  await expect(channelForm).toHaveCount(0);
  await expect(page.locator("#messages-room-heading")).toBeFocused();
  expect(writesOf(calls)).toEqual([`POST ${PROJECTS_API}/${fixture.harbor.id}/tasks`, `POST ${ROOMS_API}`]);
  // It is a recent item at once.
  await openPalette(page);
  await expect(options(page).first()).toContainText(`Harbor talk ${fixture.suffix}`);
  await page.keyboard.press("Escape");

  // A closed project takes no task.
  await goToProject(page, fixture.closed);
  await openPalette(page);
  await expect(option(page, `recent-project-${fixture.closed.id}`)).toHaveText(`${fixture.closed.name}Project · Canceled`);
  // Among projects only the state.
  await field(page).fill(fixture.closed.name);
  await expect(option(page, `match-project-${fixture.closed.id}`)).toHaveText(`${fixture.closed.name}Canceled`);
  await field(page).fill("");
  await expect(option(page, "favorite")).toBeVisible();
  await expect(option(page, "new-task")).toHaveCount(0);

  const before = calls.length;
  const name = `Lantern ${fixture.suffix}`;
  await option(page, "new-project").click();
  const projectForm = page.getByRole("dialog", { name: "New project" });
  await projectForm.getByRole("textbox", { name: "Name" }).fill(name);
  await projectForm.getByLabel("Start date").fill("2027-05-10");
  await projectForm.getByLabel("Target date").fill("2027-06-30");
  await projectForm.getByRole("button", { name: "Create project" }).click();
  await expect(projectForm).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.locator("#app-content")).toBeFocused();
  expect(writesOf(calls.slice(before))).toEqual([`POST ${PROJECTS_API}`]);
  await openPalette(page);
  await expect(options(page).first()).toContainText(name);
});

test.describe("while a form loads", () => {
  // It would answer from its cache, past the route below.
  test.use({ serviceWorkers: "block" });

  test("a command that was cancelled while its form loaded opens nothing later, also not for the next person", async ({ page }) => {
    await openAs(page, fixture.lead);
    let markArrived = () => {};
    let release = () => {};
    const arrived = new Promise<void>((resolve) => (markArrived = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const isForm = (url: URL) => /\/assets\/shortcut-form-[^/]*\.js$/.test(url.pathname);
    await page.route(isForm, async (route) => {
      markArrived();
      await released;
      await route.continue();
    });
    await openPalette(page);
    await option(page, "new-channel").click();
    await arrived;
    await page.keyboard.press("Escape");
    await signIn(page.context(), fixture.staff);
    await refresh(page, (url) => url.pathname === "/api/v1/me");
    await openPalette(page);
    await expect(options(page)).toHaveText(["Saved messages"]);
    const loaded = page.waitForResponse((response) => isForm(new URL(response.url())));
    release();
    await shown(page, loaded);
    // The same module again: by now the first command had its turn.
    await page.evaluate(async () => {
      const url = performance.getEntriesByType("resource").map(({ name }) => name).find((name) => /shortcut-form-[^/]*\.js$/.test(name))!;
      await import(url);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await expect(palette(page)).toBeVisible();
    await expect(page.getByRole("dialog", { name: "New team channel" })).toHaveCount(0);
  });
});

test("a channel under oversight: moving through it records nothing, opening it records one read and leaves no recent item", async ({ page }) => {
  const rooms = [fixture.plans.id, fixture.release.id, fixture.press.id];
  const before = await oversightReads(rooms);
  await openAs(page, OWNER_PERSONA);
  const calls = recordApi(page);
  await openPalette(page);
  await page.keyboard.type(fixture.team.name);
  const row = option(page, `match-room-${fixture.press.id}`);
  await expect(row).toHaveText(`${fixture.press.name}Team: ${fixture.team.name} · Not a member, reading is recorded`);
  while ((await row.getAttribute("aria-selected")) !== "true") await page.keyboard.press("ArrowDown");
  for (const id of rooms) await option(page, `match-room-${id}`).hover();
  await refresh(page, isRooms);
  expect(calls.filter((call) => rooms.some((id) => call.includes(id)))).toEqual([]);
  expect(await oversightReads(rooms)).toBe(before);

  await row.click();
  await expect(page).toHaveURL(roomUrl(fixture.press.id));
  await expect(roomOpen(page)).toHaveAttribute("data-room-access", "oversight");
  await expect(roomOpen(page)).toContainText("The proof is at the printer.");
  expect(await oversightReads(rooms)).toBe(before + 1);
  await openPalette(page);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  // No pointer to it can be made either.
  await expect(option(page, "favorite")).toHaveCount(0);
  await expect(palette(page)).not.toContainText(fixture.press.name);
  expect(await oversightReads(rooms)).toBe(before + 1);
});

test("a channel of an owner who left its team leaves the recent items and the favorites, and only its search row says why", async ({ page }) => {
  const { team, ownerId, room } = await withApi(OWNER_PERSONA, async (owner) => {
    const id = await userIdOf(owner);
    const made = await addTeamMember(owner, await createTeam(owner, `Atelier ${shortId()}`), id);
    return { team: made, ownerId: id, room: await openRoom(owner, { kind: "team", teamId: made.id, name: `Sketches ${shortId()}` }) };
  });
  await openAs(page, OWNER_PERSONA);
  await goToRoom(page, room);
  await openPalette(page);
  await option(page, "favorite").click();
  await page.keyboard.press("Escape");
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
  await openPalette(page);
  await expect(option(page, `favorite-room-${room.id}`)).toBeVisible();
  await expect(option(page, `recent-room-${room.id}`)).toBeVisible();
  await removeFromTeam(team, ownerId);
  await refresh(page, isRooms);
  await expect(palette(page)).not.toContainText(room.name);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
  await field(page).fill(room.name);
  await expect(option(page, `match-room-${room.id}`)).toContainText("Not a member, reading is recorded");
  expect(await oversightReads([room.id])).toBe(0);
});

test("a channel read under oversight is no recent item, also after its reader joins the team", async ({ page }) => {
  const { team, ownerId, room } = await withApi(OWNER_PERSONA, async (owner) => {
    const made = await createTeam(owner, `Kiln ${shortId()}`);
    return { team: made, ownerId: await userIdOf(owner), room: await openRoom(owner, { kind: "team", teamId: made.id, name: `Glaze ${shortId()}` }) };
  });
  await openAs(page, OWNER_PERSONA);
  await openPalette(page);
  await page.keyboard.type(room.name);
  await option(page, `match-room-${room.id}`).click();
  await expect(roomOpen(page)).toHaveAttribute("data-room-access", "oversight");
  // Joined without the palette in between, so nothing could have dropped a pointer made under oversight.
  await withApi(OWNER_PERSONA, (owner) => addTeamMember(owner, team, ownerId));
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Updates" }).click();
  await openPalette(page);
  await field(page).fill(room.name);
  await expect(option(page, `match-room-${room.id}`)).toHaveText(`${room.name}Team: ${team.name}`);
  await field(page).fill("");
  await expect(option(page, `recent-room-${room.id}`)).toHaveCount(0);
  await expect(note(page)).toHaveText("What you open in this session shows here.");
});

test("features that nobody could name bring no command and no failure, but nothing claims a full search; teams that fail say so", async ({ page }) => {
  await signIn(page.context(), fixture.lead);
  await page.setViewportSize(DESKTOP);
  const isCapabilities = (url: URL) => url.pathname === `${ROOMS_API}/capabilities`;
  const calls = recordApi(page);
  await page.route(isCapabilities, unavailable);
  await page.goto(QUIET_PAGE);
  await button(page).click();
  await expect(note(page)).toHaveText("Some recent items may be missing.", SETTLED);
  await expect(options(page)).toHaveText(["New project"]);
  await field(page).fill("zzzz");
  await expect(note(page)).toHaveText("No project, action or page has this name.");
  await expect(failed(page)).toHaveCount(0);
  await expect(palette(page)).not.toContainText(/conversation|message|channel/i);
  expect(calls.filter((call) => FEATURE_READ.test(call))).toEqual([]);
  await page.unroute(isCapabilities, unavailable);

  const isTeams = (url: URL) => url.pathname === "/api/v1/teams";
  await page.route(isTeams, unavailable);
  await page.goto(QUIET_PAGE);
  await button(page).click();
  await expect(failed(page)).toContainText("Teams could not be loaded, so no new channel is offered.", SETTLED);
  await expect(option(page, "new-channel")).toHaveCount(0);
  await page.unroute(isTeams, unavailable);
  await failed(page).getByRole("button", { name: "Try again" }).click();
  await expect(option(page, "new-channel")).toBeVisible();
  await expect(failed(page)).toHaveCount(0);
  await expect(field(page)).toBeFocused();
});

test("each feature brings only its own commands, and one that is off asks for nothing", async ({ page }) => {
  await openAs(page, fixture.lead);
  const all = { channel: "new-channel", saved: "saved", search: "search-messages", room: `match-room-${fixture.plans.id}`, page: "page-messages" };
  for (const [on, expected] of [
    [["rooms"], ["channel", "room", "page"]],
    [["rooms", "saves"], ["channel", "saved", "room", "page"]],
    [["saves"], []],
    [["messageSearch"], ["search"]],
    [["taskLinking"], []],
  ] as const) {
    const label = on.join(" and ") || "none";
    await answerCapabilities(page, on);
    const calls = recordApi(page);
    await page.goto(QUIET_PAGE);
    await expect(button(page)).toBeVisible();
    await openPalette(page);
    await expect(option(page, "new-project"), label).toBeVisible();
    await expect(option(page, "new-channel"), label).toHaveCount(expected.some((name) => name === "channel") ? 1 : 0);
    await expect(option(page, "saved"), label).toHaveCount(expected.some((name) => name === "saved") ? 1 : 0);
    // The whole list, so no command of another feature, and never one for a direct message.
    const commands = ["New team channel", "New project", "Saved messages"].filter(
      (_, index) => index === 1 || expected.some((name) => name === (index === 0 ? "channel" : "saved")),
    );
    await expect(options(page), label).toHaveText(commands);
    await field(page).fill("direct");
    await expect(palette(page).locator("[data-shortcut]:not([data-shortcut^=search])"), label).toHaveCount(0);
    await field(page).fill(fixture.plans.name);
    await expect(option(page, "search"), label).toBeVisible();
    await expect(option(page, all.room), label).toHaveCount(expected.some((name) => name === "room") ? 1 : 0);
    await expect(option(page, all.search), label).toHaveCount(expected.some((name) => name === "search") ? 1 : 0);
    await field(page).fill("messages");
    await expect(option(page, "search"), label).toBeVisible();
    await expect(option(page, all.page), label).toHaveCount(expected.some((name) => name === "page") ? 1 : 0);
    await expect(failed(page), label).toHaveCount(0);
    if (!on.some((flag) => flag === "rooms")) expect(calls.filter((call) => FEATURE_READ.test(call)), label).toEqual([]);
    await page.unrouteAll();
  }

  // While it is not known, nothing of Messages shows and the palette does not say that there is nothing.
  const held = await holdNextRequest(page, `${ROOMS_API}/capabilities`);
  const calls = recordApi(page);
  await page.goto(QUIET_PAGE);
  await held.arrived;
  await button(page).click();
  await expect(option(page, "new-project")).toBeVisible();
  await expect(note(page)).toHaveText("Checking what you can open…");
  await expect(option(page, "new-channel")).toHaveCount(0);
  await field(page).fill("a");
  await expect(palette(page)).not.toContainText(/conversation/i);
  await field(page).fill("");
  expect(calls.filter((call) => FEATURE_READ.test(call))).toEqual([]);
  await held.release();
  await expect(option(page, "new-channel")).toBeVisible();
});

test("typing leads to the full search and to pages; a long list says that it is cut", async ({ page }) => {
  await openAs(page, fixture.staff);
  await page.route(isProjects, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: Named[] };
    const first = body.items.find(({ id }) => id === fixture.harbor.id)!;
    const items = Array.from({ length: 9 }, (_, index) => ({ ...first, id: `synthetic-${index}`, name: `Lighthouse ${index}` }));
    await route.fulfill({ response, json: { ...body, items } });
  });
  await openPalette(page);
  await page.keyboard.type("LIGHTHOUSE");
  await expect(group(page, "Projects, 6 of 9. Type more to narrow.").getByRole("option")).toHaveCount(6);
  await page.unrouteAll();
  await field(page).fill("l");
  // Too short for the search.
  await expect(option(page, "search")).toHaveCount(0);
  await field(page).fill("harbor");
  await option(page, "search").click();
  await expect(page).toHaveURL(/\/app\/search\?q=harbor$/);
  await openPalette(page);
  await page.keyboard.type("proof");
  await option(page, "search-messages").click();
  await expect(page).toHaveURL(/\/app\/search\?q=proof&type=message$/);
  await openPalette(page);
  await page.keyboard.type("updat");
  await expect(option(page, "page-updates")).toBeVisible();
  await expect(option(page, "page-settings")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/app\/updates$/);
});

test.describe("touch at 390 px", () => {
  test.use({ hasTouch: true });

  test("open, favorite, clear and go by tapping; the list scrolls inside the palette", async ({ page }) => {
    const errors = collectUnexpectedPageErrors(page);
    await openAs(page, fixture.staff, QUIET_PAGE, TABS);
    const box = (await button(page).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    await button(page).tap();
    await field(page).fill(fixture.plans.name);
    await option(page, `match-room-${fixture.plans.id}`).tap();
    await expect(roomOpen(page)).toBeVisible();
    await button(page).tap();
    await option(page, "favorite").tap();
    await expect(option(page, `favorite-room-${fixture.plans.id}`)).toBeVisible();
    // The clear commands act on their list: an X and grey text, not the look of an item.
    const grey = await page.evaluate(() => {
      const token = document.body.appendChild(document.createElement("i"));
      token.className = "text-text-secondary";
      const color = getComputedStyle(token).color;
      token.remove();
      return color;
    });
    for (const key of ["clear-recents", "clear-favorites"]) {
      await expect(option(page, key).locator("svg.lucide-x")).toHaveCount(1);
      await expect(option(page, key).locator("span.font-medium")).toHaveCSS("color", grey);
    }
    await option(page, "clear-recents").tap();
    await expect(group(page, "Recent")).toHaveCount(0);
    await option(page, "clear-favorites").tap();
    await expect(group(page, "Favorites")).toHaveCount(0);
    await expect(field(page)).toBeFocused();

    // A long list on a low screen, as with a keyboard: the list scrolls, not the palette and not the page.
    await page.route(isProjects, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: Named[] };
      const first = body.items.find(({ id }) => id === fixture.harbor.id)!;
      const items = Array.from({ length: 9 }, (_, index) => ({ ...first, id: `synthetic-${index}`, name: `Lighthouse ${index}` }));
      await route.fulfill({ response, json: { ...body, items } });
    });
    await refresh(page, isProjects);
    await page.setViewportSize({ width: TABS.width, height: 400 });
    await field(page).fill("lighthouse");
    await expect(palette(page).locator("[data-shortcut^=match-project-]")).toHaveCount(6);
    await expectInsideViewport(page);
    await expectListEnd(page);
    const scroller = palette(page).locator("[data-slot=shortcuts-scroll]");
    const place = () => scroller.evaluate((element) => ({ hidden: element.scrollHeight - element.clientHeight, top: element.scrollTop }));
    expect((await place()).hidden).toBeGreaterThan(0);
    expect((await place()).top).toBe(0);
    await expect(scroller).toHaveAttribute("data-more", "true");
    // Every option comes fully into view by the keys.
    const count = await options(page).count();
    for (let index = 1; index < count; index += 1) {
      await page.keyboard.press("ArrowDown");
      await expect(options(page).nth(index)).toHaveAttribute("aria-selected", "true");
      await expect(options(page).nth(index)).toBeInViewport({ ratio: 1 });
    }
    // And by scrolling: at the end nothing fades.
    await scroller.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect(scroller).toHaveAttribute("data-more", "true");
    await expectListEnd(page);
    const boxWithLine = await scroller.boundingBox();
    const shownWithLine = await scroller.evaluate((element) => element.clientHeight);
    await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(options(page).last()).toBeInViewport({ ratio: 1 });
    await expect(scroller).toHaveAttribute("data-more", "false");
    await expectListEnd(page);
    // Without the line the list keeps its place and size.
    expect(await scroller.boundingBox()).toEqual(boxWithLine);
    expect(await scroller.evaluate((element) => element.clientHeight)).toBe(shownWithLine);
    // From the scrolled end the keys wrap to the first option and bring it fully into view.
    expect((await place()).top).toBeGreaterThan(0);
    await page.keyboard.press("ArrowDown");
    await expect(options(page).first()).toHaveAttribute("aria-selected", "true");
    await expect(options(page).first()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowUp");
    await expect(options(page).last()).toHaveAttribute("aria-selected", "true");
    await expect(options(page).last()).toBeInViewport({ ratio: 1 });
    expect((await place()).top).toBeGreaterThan(0);
    await expect(field(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.setViewportSize(TABS);
    await palette(page).getByRole("button", { name: "Close" }).tap();
    await expect(palette(page)).toHaveCount(0);
    await expect(button(page)).toBeFocused();
    expect(errors).toEqual([]);
  });
});

test("UI gate and evidence: start, matches and nothing found at 390, 1366 and 1536 px", async ({ page }) => {
  await openAs(page, fixture.lead);
  await openPalette(page);
  await capture(page, "first");
  await page.setViewportSize(DESKTOP);
  await page.keyboard.press("Escape");
  await goToRoom(page, fixture.plans);
  await openPalette(page);
  await option(page, "favorite").click();
  await page.keyboard.press("Escape");
  await goToRoom(page, fixture.release);
  await goToProject(page, fixture.harbor);
  await openPalette(page);
  await expect(options(page).first()).toBeVisible();
  await capture(page, "start");
  await field(page).fill(fixture.suffix);
  await expect(option(page, `match-room-${fixture.plans.id}`)).toBeVisible();
  await capture(page, "matches");
  await field(page).fill("zzzz");
  await expect(note(page)).toHaveText("No matching items or actions.");
  await capture(page, "nothing");
});
