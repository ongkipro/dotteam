import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { STATIC_APP_CONTENT_SECURITY_POLICY } from "../../worker/security-headers";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-052: the owner-only Teams settings screen (`ui.team-admin`) and the
// Members | Teams settings tabs (`ui.settings-nav`). Every team this suite
// changes is one it created under a fresh synthetic name; the seeded
// Delivery, Engineering and Ops teams are only read or refused. `gate:team-admin`
// gates the snapshots written to `design/compare/ui-gate/team-admin`.

const GATE_GROUP = "team-admin";
const TABS = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const TEAMS_PAGE = "/app/settings/teams";
const TEAMS_API = "/api/v1/teams";
const NOT_AVAILABLE = "This page is not available.";

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
});

/** Sorts first, so the row stays on the first page however many teams other suites add. */
function syntheticTeamName(): string {
  return `A Synthetic Team ${randomUUID().slice(0, 8)}`;
}

async function signIn(context: BrowserContext, persona: Persona): Promise<void> {
  await useSyntheticClientIp(context);
  await signInPersona(context, persona);
}

async function openTeamsPage(page: Page, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(TEAMS_PAGE);
  await expect(page.getByRole("heading", { level: 1, name: "Teams" })).toBeVisible();
}

function teamsTable(page: Page): Locator {
  return page.getByRole("table", { name: "Teams" });
}

function teamRow(page: Page, name: string): Locator {
  return teamsTable(page)
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name, exact: true }) });
}

function actionsButton(page: Page, name: string): Locator {
  return page.getByRole("button", { name: `Actions for ${name}`, exact: true });
}

async function openRowAction(page: Page, teamName: string, item: "Rename" | "Add member" | "Remove member") {
  await actionsButton(page, teamName).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** `POST /api/v1/teams` as the signed-in caller of `api`, with a same-origin `Origin`. */
function postTeam(api: APIRequestContext, name: string) {
  return api.post(TEAMS_API, {
    headers: { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() },
    data: { name },
  });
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

/** Saves `<name>-<width>.html` gate snapshots and screenshots of the current page at each viewport. */
async function snapshot(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[]) {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
  }
}

test("owner sees Members | Teams tabs and the team table with member counts as text", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openTeamsPage(page);

  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("main")).toHaveAttribute("data-route-id", TEAMS_PAGE);
  const settingsNav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(settingsNav.getByRole("link")).toHaveText(["Members", "Teams", "Integrations", "Activity"]);
  await expect(settingsNav.getByRole("link", { name: "Teams" })).toHaveAttribute("aria-current", "page");
  await expect(settingsNav.getByRole("link", { name: "Members" })).not.toHaveAttribute("aria-current");
  await expect(settingsNav.getByRole("link", { name: "Members" })).toHaveAttribute("href", "/app/settings/members");
  // The shell keeps its own Settings item current; the tabs do not repeat it.
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  await expect(teamsTable(page).getByRole("columnheader")).toHaveText(["Team", "Members", "Actions"]);
  for (const seeded of ["Delivery", "Engineering", "Ops"]) {
    await expect(teamRow(page, seeded)).toHaveCount(1);
    await expect(teamRow(page, seeded).getByRole("cell").nth(1)).toHaveText(/^\d+ members?$/);
  }
  // Counts are plain text: no badge, no colored chip.
  await expect(teamsTable(page).locator("[data-slot=badge]")).toHaveCount(0);
  const countColor = await teamRow(page, "Delivery")
    .getByRole("cell")
    .nth(1)
    .evaluate((cell) => ({ color: getComputedStyle(cell).color, background: getComputedStyle(cell).backgroundColor }));
  expect(countColor).toEqual({ color: "rgb(71, 85, 105)", background: "rgba(0, 0, 0, 0)" });

  await snapshot(page, testInfo, "teams-owner", GATE_VIEWPORTS);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  }
  expect(errors).toEqual([]);
});

test("owner creates, renames, adds and removes a member, with a duplicate name refused inline", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openTeamsPage(page);
  const name = syntheticTeamName();
  const member = SEED_E2E_PERSONAS.staffOps;

  // Create: client validation, then the command, then focus back on the opener.
  const createButton = page.getByRole("button", { name: "Create team" });
  await createButton.click();
  const createDialog = page.getByRole("dialog", { name: "Create team" });
  await expect(createDialog.getByRole("textbox", { name: "Team name" })).toBeFocused();
  await createDialog.getByRole("button", { name: "Create team" }).click();
  await expect(createDialog).toContainText("Enter a team name.");
  const createRequest = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === TEAMS_API);
  await createDialog.getByRole("textbox", { name: "Team name" }).fill(name);
  await createDialog.getByRole("button", { name: "Create team" }).click();
  const createKey = (await createRequest).headers()["idempotency-key"];
  expect(createKey).toMatch(/^[0-9a-f-]{36}$/);
  await expect(createDialog).toHaveCount(0);
  await expect(createButton).toBeFocused();
  await expect(teamRow(page, name).getByRole("cell").nth(1)).toHaveText("0 members");
  await expect(page.locator("[data-sonner-toast]").first()).toContainText(`Team “${name}” created.`);

  // A duplicate name (normalized: case and spacing) shows under the field, nothing is created.
  await createButton.click();
  const duplicateDialog = page.getByRole("dialog", { name: "Create team" });
  const duplicateRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === TEAMS_API) {
      duplicateRequests.push(request.headers()["idempotency-key"] ?? "");
    }
  });
  await duplicateDialog.getByRole("textbox", { name: "Team name" }).fill(`  ${name.toUpperCase()} `);
  await duplicateDialog.getByRole("button", { name: "Create team" }).click();
  await expect(duplicateDialog).toContainText("A team with this name already exists.");
  await expect(duplicateDialog.getByRole("textbox", { name: "Team name" })).toHaveAttribute("aria-invalid", "true");
  // A retry in the same open dialog reuses its idempotency key.
  await duplicateDialog.getByRole("button", { name: "Create team" }).click();
  await expect.poll(() => duplicateRequests.length).toBe(2);
  expect(new Set(duplicateRequests).size).toBe(1);
  expect(duplicateRequests[0]).not.toBe(createKey);
  await snapshot(page, testInfo, "create-duplicate", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);
  await duplicateDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(duplicateDialog).toHaveCount(0);
  await expect(teamsTable(page).getByRole("cell", { name: new RegExp(`^${name}$`, "i") })).toHaveCount(1);

  // Rename from the row's actions menu; focus returns to that menu button.
  const renamed = `${name} Renamed`;
  await openRowAction(page, name, "Rename");
  const renameDialog = page.getByRole("dialog", { name: "Rename team" });
  await expect(renameDialog).toContainText(`Current name: ${name}`);
  await renameDialog.getByRole("textbox", { name: "Team name" }).fill(renamed);
  await renameDialog.getByRole("button", { name: "Save name" }).click();
  await expect(renameDialog).toHaveCount(0);
  await expect(teamRow(page, renamed)).toHaveCount(1);
  await expect(teamRow(page, name)).toHaveCount(0);
  await expect(actionsButton(page, renamed)).toBeFocused();

  // Add an active seeded member who is in another team.
  await openRowAction(page, renamed, "Add member");
  const addDialog = page.getByRole("dialog", { name: `Add a member to ${renamed}` });
  await addDialog.getByRole("button", { name: "Add member" }).click();
  await expect(addDialog.getByRole("alert")).toHaveText("Choose a member.");
  await addDialog.getByRole("combobox", { name: "Member" }).click();
  await page.getByRole("option", { name: `${member.name} · Staff` }).click();
  await addDialog.getByRole("button", { name: "Add member" }).click();
  await expect(addDialog).toHaveCount(0);
  await expect(teamRow(page, renamed).getByRole("cell").nth(1)).toHaveText("1 member");
  await expect(actionsButton(page, renamed)).toBeFocused();

  // Remove asks for confirmation before any request.
  let removeRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE" && new URL(request.url()).pathname.startsWith(`${TEAMS_API}/`)) removeRequests += 1;
  });
  await openRowAction(page, renamed, "Remove member");
  const removeDialog = page.getByRole("dialog", { name: `Remove a member from ${renamed}` });
  await expect(removeDialog.getByRole("list", { name: `Members of ${renamed}` }).getByRole("listitem")).toHaveCount(1);
  await removeDialog.getByRole("button", { name: `Remove ${member.name}` }).click();
  await expect(removeDialog).toContainText(`Remove ${member.name} from ${renamed}?`);
  expect(removeRequests).toBe(0);
  // Back returns to the list without removing anyone.
  await removeDialog.getByRole("button", { name: "Back" }).click();
  await removeDialog.getByRole("button", { name: `Remove ${member.name}` }).click();
  expect(removeRequests).toBe(0);
  await removeDialog.getByRole("button", { name: "Remove member" }).click();
  await expect(removeDialog).toHaveCount(0);
  expect(removeRequests).toBe(1);
  await expect(teamRow(page, renamed).getByRole("cell").nth(1)).toHaveText("0 members");
  await expect(actionsButton(page, renamed)).toBeFocused();
  expect(errors).toEqual([]);
});

test("removing an accountable owner's last team is refused inline, naming the projects", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openTeamsPage(page);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  const countBefore = await teamRow(page, "Delivery").getByRole("cell").nth(1).innerText();

  await openRowAction(page, "Delivery", "Remove member");
  const dialog = page.getByRole("dialog", { name: "Remove a member from Delivery" });
  await dialog.getByRole("button", { name: `Remove ${director.name}` }).click();
  const refusal = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname.startsWith(`${TEAMS_API}/`),
  );
  await dialog.getByRole("button", { name: "Remove member" }).click();
  expect((await refusal).status()).toBe(422);

  const notice = dialog.locator("[data-notice=refusal]");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(notice).toContainText("This member cannot be removed yet");
  await expect(notice).toContainText("Client Portal Refresh");
  await expect(notice).toContainText("Reassign the owner first.");
  // The refusal drops the confirmation question (TASK-059): the lead line states the outcome.
  await expect(dialog).not.toContainText(`Remove ${director.name} from Delivery?`);
  await expect(dialog).toContainText(`${director.name} stays in Delivery.`);
  // The refused action is not offered again; Back and Escape stay.
  await expect(dialog.getByRole("button", { name: "Remove member" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Back" })).toBeVisible();
  await snapshot(page, testInfo, "remove-refusal", GATE_VIEWPORTS);

  await page.setViewportSize(DESKTOP);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(actionsButton(page, "Delivery")).toBeFocused();
  await expect(teamRow(page, "Delivery").getByRole("cell").nth(1)).toHaveText(countBefore);
  expect(errors).toEqual([]);
});

test("a rename from a second owner context turns a stale dialog into an inline conflict", async ({ page, browser }) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  const name = syntheticTeamName();
  expect((await postTeam(page.request, name)).status(), `create ${name}`).toBe(201);
  await openTeamsPage(page);

  await openRowAction(page, name, "Rename");
  const staleDialog = page.getByRole("dialog", { name: "Rename team" });
  await staleDialog.getByRole("textbox", { name: "Team name" }).fill(`${name} A`);

  // A second signed-in owner context renames the same team first.
  const other = await browser.newContext();
  try {
    await signIn(other, OWNER_PERSONA);
    const otherPage = await other.newPage();
    await openTeamsPage(otherPage);
    await openRowAction(otherPage, name, "Rename");
    const otherDialog = otherPage.getByRole("dialog", { name: "Rename team" });
    await otherDialog.getByRole("textbox", { name: "Team name" }).fill(`${name} B`);
    await otherDialog.getByRole("button", { name: "Save name" }).click();
    await expect(otherDialog).toHaveCount(0);
    await expect(teamRow(otherPage, `${name} B`)).toHaveCount(1);
  } finally {
    await other.close();
  }

  const conflict = page.waitForResponse((response) => response.request().method() === "PATCH");
  await staleDialog.getByRole("button", { name: "Save name" }).click();
  expect((await conflict).status()).toBe(409);
  const notice = staleDialog.locator("[data-notice=conflict]");
  await expect(notice).toContainText("This team changed");
  await expect(notice).toContainText(`It is now named “${name} B”.`);
  await expect(staleDialog).toContainText(`Current name: ${name} B`);
  // The typed name survives the reload.
  await expect(staleDialog.getByRole("textbox", { name: "Team name" })).toHaveValue(`${name} A`);

  // Saving again applies the change to the latest version.
  await staleDialog.getByRole("button", { name: "Save name" }).click();
  await expect(staleDialog).toHaveCount(0);
  await expect(teamRow(page, `${name} A`)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("a Director gets the shell not-found state, no team request and a 403 from the command API", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const director = SEED_E2E_PERSONAS.directorDelivery;
  await signIn(page.context(), director);
  const privateRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith(TEAMS_API) || pathname.startsWith("/api/v1/members")) privateRequests.push(pathname);
  });

  await page.setViewportSize(DESKTOP);
  await page.goto(TEAMS_PAGE);
  const notFound = page.locator("main[data-shell-state=not-found]");
  await expect(notFound).toHaveText(NOT_AVAILABLE);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByText("Engineering")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" })).toHaveAttribute(
    "href",
    "/app/settings/integrations",
  );
  await snapshot(page, testInfo, "director-not-found", GATE_VIEWPORTS);
  expect(privateRequests).toEqual([]);

  // The API is the authority: a Director's team command is refused.
  const refused = await postTeam(page.request, syntheticTeamName());
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ ok: false, error: "FORBIDDEN" });
  expect(await refused.json()).not.toHaveProperty("reason");
  expect(errors).toEqual([]);
});

test("loading, empty, error with retry, and a non-owner list answer show honest states", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  const listMatcher = (url: URL) => url.pathname === TEAMS_API;

  // Loading: a skeleton with a status line, no fabricated rows.
  const held = await holdNextRequest(page, TEAMS_API);
  await page.goto(TEAMS_PAGE);
  await held.arrived;
  await expect(page.locator("[data-slot=data-state][data-status=loading]")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Loading teams…");
  await expect(page.getByRole("table")).toHaveCount(0);
  await held.release();
  await expect(teamRow(page, "Delivery")).toHaveCount(1);

  // Empty: first-run guidance; Create team stays the one primary action.
  await page.route(listMatcher, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: [], nextCursor: null }) }),
  );
  await page.goto(TEAMS_PAGE);
  await expect(page.locator("[data-slot=data-state][data-status=empty]")).toContainText("No teams yet");
  await expect(page.getByRole("button", { name: "Create team" })).toHaveCount(1);
  await snapshot(page, testInfo, "teams-empty", [DESKTOP]);
  await page.unroute(listMatcher);

  // Error: named, with a user-initiated retry (queries retry 5xx three times first).
  await page.setViewportSize(DESKTOP);
  await page.route(listMatcher, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: "TEMPORARILY_UNAVAILABLE",
        message: "The service is temporarily unavailable. Try again shortly.",
        requestId: "synthetic-request-id",
      }),
    }),
  );
  await page.goto(TEAMS_PAGE);
  const errorState = page.locator("[data-slot=data-state][data-status=error]");
  await expect(errorState).toContainText("Teams could not be loaded.", { timeout: 20_000 });
  await page.unroute(listMatcher);
  await errorState.getByRole("button", { name: "Retry" }).click();
  await expect(teamRow(page, "Delivery")).toHaveCount(1);

  // A list answered with the non-owner row shape (the role changed meanwhile) shows nothing of it.
  await page.route(listMatcher, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        items: [{ id: "synthetic-team", name: "Synthetic Hidden Team", memberCount: 2, isMember: false }],
        nextCursor: null,
      }),
    }),
  );
  await page.goto(TEAMS_PAGE);
  await expect(page.locator("main")).toContainText(NOT_AVAILABLE);
  await expect(page.getByText("Synthetic Hidden Team")).toHaveCount(0);
  await page.unroute(listMatcher);

  // A 403 list answer does the same.
  await page.route(listMatcher, (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "FORBIDDEN", message: "Forbidden.", requestId: "synthetic-request-id" }),
    }),
  );
  await page.goto(TEAMS_PAGE);
  await expect(page.locator("main")).toContainText(NOT_AVAILABLE);
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.unroute(listMatcher);
  expect(errors).toEqual([]);
});

test("dialogs are full-screen below 768 px and centered from 768 px; Escape returns focus", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  await signIn(page.context(), OWNER_PERSONA);
  await openTeamsPage(page, TABS);

  const createButton = page.getByRole("button", { name: "Create team" });
  expect((await createButton.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect((await actionsButton(page, "Delivery").boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await createButton.click();
  const dialog = page.getByRole("dialog", { name: "Create team" });
  await expect(dialog).toBeVisible();
  expect(await dialog.boundingBox()).toEqual({ x: 0, y: 0, width: TABS.width, height: TABS.height });
  await snapshot(page, testInfo, "create-dialog", [TABS]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(createButton).toBeFocused();

  await page.setViewportSize({ width: 768, height: 1024 });
  await createButton.click();
  const box = await dialog.boundingBox();
  expect(box?.width).toBe(512);
  expect(Math.abs((box?.x ?? 0) + (box?.width ?? 0) / 2 - 384)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(createButton).toBeFocused();
  expect(errors).toEqual([]);
});

interface CspViolation {
  directive: string;
  blockedURI: string;
  sample: string;
}

/** Collects `securitypolicyviolation` events of every page of `context`. */
async function recordCspViolations(context: BrowserContext): Promise<CspViolation[]> {
  const violations: CspViolation[] = [];
  await context.exposeBinding("__teamAdminCspViolation", (_source, violation: CspViolation) => {
    violations.push(violation);
  });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      (window as unknown as { __teamAdminCspViolation: (value: unknown) => void }).__teamAdminCspViolation({
        directive: event.effectiveDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });
  return violations;
}

type OverlayStep = "menu" | "dialog" | "select";

/**
 * Opens the row menu, then the Add member dialog, then its member select, and
 * closes them again. `after` runs once each overlay has been open long enough
 * for an inline style element it injects to report a violation.
 */
async function openEveryOverlay(page: Page, after: (step: OverlayStep) => void = () => undefined): Promise<void> {
  const letStylesReport = () => page.waitForTimeout(500);
  await actionsButton(page, "Delivery").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await letStylesReport();
  after("menu");
  await page.getByRole("menuitem", { name: "Add member" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a member to Delivery" });
  await expect(dialog.getByRole("combobox", { name: "Member" })).toBeVisible();
  await letStylesReport();
  after("dialog");
  await dialog.getByRole("combobox", { name: "Member" }).click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await letStylesReport();
  after("select");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test("CSP: the current style-src gives zero violations with the menu, dialog and select open", async ({ page }) => {
  const violations = await recordCspViolations(page.context());
  await signIn(page.context(), OWNER_PERSONA);
  await openTeamsPage(page);
  expect((await page.request.get(TEAMS_PAGE)).headers()["content-security-policy"]).toBe(
    STATIC_APP_CONTENT_SECURITY_POLICY,
  );
  await openEveryOverlay(page);
  expect(violations).toEqual([]);
});

test("CSP probe: without 'unsafe-inline' the dialog's scroll lock and the select inject blocked <style> elements; the menu none", async ({
  browser,
}) => {
  const strictPolicy = STATIC_APP_CONTENT_SECURITY_POLICY.replace(
    "style-src 'self' 'unsafe-inline'",
    "style-src 'self' 'report-sample'",
  );
  expect(strictPolicy).not.toBe(STATIC_APP_CONTENT_SECURITY_POLICY);
  // No service worker, so every navigation reaches the route below.
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await context.route("**/*", async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": strictPolicy } });
    });
    const violations = await recordCspViolations(context);
    await signIn(context, OWNER_PERSONA);
    const page = await context.newPage();
    await openTeamsPage(page);
    await expect(teamRow(page, "Delivery")).toHaveCount(1);

    const samplesByStep = new Map<OverlayStep, string[]>();
    let seen = violations.length;
    await openEveryOverlay(page, (step) => {
      const added = violations.slice(seen);
      seen = violations.length;
      expect(added.every((violation) => violation.directive === "style-src-elem" && violation.blockedURI === "inline")).toBe(
        true,
      );
      samplesByStep.set(
        step,
        added.map((violation) => violation.sample),
      );
    });

    // The non-modal row menu injects nothing.
    expect(samplesByStep.get("menu")).toEqual([]);
    // The modal dialog's scroll lock (react-remove-scroll) injects a computed rule.
    expect(samplesByStep.get("dialog")).toHaveLength(1);
    expect(samplesByStep.get("dialog")?.[0]).toMatch(/^\.with-scroll-bars-hidden \{/);
    // The select injects its viewport scrollbar rule.
    expect(samplesByStep.get("select")).toHaveLength(1);
    expect(samplesByStep.get("select")?.[0]).toMatch(/^\[data-radix-select-viewport\]\{/);
  } finally {
    await context.close();
  }
});
