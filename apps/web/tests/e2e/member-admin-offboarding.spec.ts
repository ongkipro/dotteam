import { expect, test, type Page } from "@playwright/test";
import {
  actionsButton,
  cachedQueries,
  changeRoleThroughApi,
  clearGateSnapshots,
  createLeaderFixture,
  createProject,
  createTeam,
  DESKTOP,
  directoryRow,
  GATE_VIEWPORTS,
  MEMBERS_API,
  memberRow,
  openMemberAction,
  openMembersPage,
  readProject,
  recordRequests,
  shortId,
  signIn,
  snapshot,
} from "./member-admin-fixture";
import { collectUnexpectedPageErrors } from "./helpers/session-page-checks";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  useSyntheticClientIp,
  signInPersona,
} from "./helpers/session-personas";

// TASK-047: member administration on the owner-only Members settings screen
// (`ui.member-admin`) through the TASK-051 commands and the TASK-040 team
// membership commands: suspension (confirmation listing affected projects,
// required reason, the member's next request fails), reinstatement,
// transfer-then-remove (with `422 TRANSFER_REQUIRED` from a project created
// behind the open dialog), role change with a demotion transfer, team edits,
// a `409` conflict, honest too-many-projects refusals, and the cache
// invalidation of member, team and project queries after a command. Every
// member, team and project changed here is a fresh synthetic fixture.

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await clearGateSnapshots("offboarding-");
});

function commandPath(suffix: string) {
  return (pathname: string) => pathname.startsWith(`${MEMBERS_API}/`) && pathname.endsWith(`/${suffix}`);
}

async function menuItems(page: Page, name: string): Promise<string[]> {
  await actionsButton(page, name).click();
  const items = await page.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  return items.map((item) => item.trim());
}

async function chooseOption(page: Page, combobox: ReturnType<Page["getByRole"]>, option: string): Promise<void> {
  await combobox.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("suspend lists affected projects, needs a reason, cuts the member off and refreshes member, team and project queries; reinstate restores", async ({
  page,
  browser,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createLeaderFixture("Suspend");
  const { director, project } = fixture;
  const directorContext = await browser.newContext();
  await useSyntheticClientIp(directorContext);
  await signInPersona(directorContext, director);
  expect((await directorContext.request.get("/api/v1/me")).status()).toBe(200);

  // Project and team queries are cached first, then the page is reached in-app.
  await signIn(page.context(), OWNER_PERSONA);
  await page.setViewportSize(DESKTOP);
  await page.goto(`/app/projects/${project.id}`);
  await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await expect(memberRow(page, director.email)).toContainText("Active");
  const before = await cachedQueries(page);
  expect(before.some((query) => query.key[0] === "projects")).toBe(true);

  const suspends = recordRequests(page, "POST", commandPath("suspend"));
  await openMemberAction(page, director.name, "Suspend");
  const dialog = page.getByRole("dialog", { name: `Suspend ${director.name}` });
  await expect(dialog.getByRole("list", { name: `Projects ${director.name} owns` }).getByRole("listitem")).toHaveText([
    `${project.name}Draft`,
  ]);
  await expect(dialog).toContainText("This project they own will need a new owner.");
  await snapshot(page, testInfo, "offboarding-suspend-confirm", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);

  // The reason is required; nothing is sent without it.
  await dialog.getByRole("button", { name: "Suspend member" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter a reason.");
  await expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveAttribute("aria-invalid", "true");
  expect(suspends).toHaveLength(0);

  await dialog.getByRole("textbox", { name: "Reason" }).fill("Synthetic TASK-047 suspension.");
  const startedAt = await page.evaluate(() => Date.now());
  const suspended = page.waitForResponse((response) => commandPath("suspend")(new URL(response.url()).pathname));
  await dialog.getByRole("button", { name: "Suspend member" }).click();
  expect((await suspended).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, director.email)).toContainText("Suspended");
  await expect(actionsButton(page, director.name)).toBeFocused();
  await expect(page.locator("[data-sonner-toast]").first()).toContainText(`${director.name} is suspended.`);
  expect(suspends).toHaveLength(1);
  expect(suspends[0]?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(JSON.parse(suspends[0]?.body ?? "{}")).toMatchObject({ reason: "Synthetic TASK-047 suspension." });

  // Rows embed owners and teams: member, team and project queries are refreshed or marked stale.
  const after = await cachedQueries(page);
  for (const root of ["members", "teams", "projects"]) {
    const queries = after.filter((query) => query.key[0] === root);
    expect(queries.length, `${root} queries cached`).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.isInvalidated || query.dataUpdatedAt >= startedAt, `${JSON.stringify(query.key)} refreshed`).toBe(true);
    }
  }

  // The member's very next request in their own context fails.
  const denied = await directorContext.request.get("/api/v1/me");
  expect([401, 403]).toContain(denied.status());
  await directorContext.close();

  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    expect((await readProject(owner, project.id)).needsOwner).toBe(true);

    // A suspended member offers only Reinstate and Remove (no role, team or recovery action).
    expect(await menuItems(page, director.name)).toEqual(["Reinstate", "Remove"]);

    await openMemberAction(page, director.name, "Reinstate");
    const reinstate = page.getByRole("dialog", { name: `Reinstate ${director.name}` });
    await reinstate.getByRole("button", { name: "Reinstate member" }).click();
    await expect(reinstate).toHaveCount(0);
    await expect(memberRow(page, director.email)).toContainText("Active");
    expect((await readProject(owner, project.id)).needsOwner).toBe(false);
  } finally {
    await owner.dispose();
  }
  const back = await openPersonaApi(director);
  expect((await back.get("/api/v1/me")).status()).toBe(200);
  await back.dispose();
  expect(errors).toEqual([]);
});

test("remove needs a reason and an eligible owner per project; a project added behind the dialog comes back as TRANSFER_REQUIRED", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createLeaderFixture("Remove");
  const { director, cto, team, project } = fixture;
  const directorApi = await openPersonaApi(director);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const removes = recordRequests(page, "POST", commandPath("remove"));

  await openMemberAction(page, director.name, "Remove");
  const dialog = page.getByRole("dialog", { name: `Remove ${director.name}` });
  const firstPicker = dialog.getByRole("combobox", { name: `New owner for ${project.name}` });
  await firstPicker.click();
  // Eligible: the workspace owner and the team's CTO, never the leaving Director.
  await expect(page.getByRole("option")).toHaveText([
    `${OWNER_PERSONA.name} · Workspace owner`,
    `${cto.name} · CTO · ${team.name}`,
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Remove member" }).click();
  await expect(dialog.getByText("Enter a reason.")).toBeVisible();
  await expect(dialog.getByText("Choose a new owner.")).toBeVisible();
  expect(removes).toHaveLength(0);

  // Another project is created for the Director while the dialog is open.
  const owner = await openPersonaApi(OWNER_PERSONA);
  const lateProject = await createProject(owner, {
    name: `Members Remove Late ${shortId()}`,
    teamIds: [team.id],
    ownerUserId: fixture.directorId,
  });

  await chooseOption(page, firstPicker, `${cto.name} · CTO · ${team.name}`);
  await dialog.getByRole("textbox", { name: "Reason" }).fill("Synthetic TASK-047 removal.");
  const refused = page.waitForResponse((response) => commandPath("remove")(new URL(response.url()).pathname));
  await dialog.getByRole("button", { name: "Remove member" }).click();
  expect((await refused).status()).toBe(422);
  const notice = dialog.locator("[data-notice=refusal]");
  await expect(notice).toContainText("Every open project needs a new owner");
  await expect(notice).toContainText(lateProject.name);
  const latePicker = dialog.getByRole("combobox", { name: `New owner for ${lateProject.name}` });
  await expect(latePicker).toBeVisible();
  await expect(latePicker).toHaveAttribute("aria-invalid", "true");
  await snapshot(page, testInfo, "offboarding-transfer-required", GATE_VIEWPORTS);
  for (const viewport of GATE_VIEWPORTS) {
    await page.setViewportSize(viewport);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    // Owner pickers are 44 px touch targets below 768 px and 36 px from 768 px.
    expect((await latePicker.boundingBox())?.height).toBe(viewport.width < 768 ? 44 : 36);
  }
  await page.setViewportSize(DESKTOP);

  await chooseOption(page, latePicker, `${OWNER_PERSONA.name} · Workspace owner`);
  const removed = page.waitForResponse((response) => commandPath("remove")(new URL(response.url()).pathname));
  await dialog.getByRole("button", { name: "Remove member" }).click();
  expect((await removed).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, director.email)).toContainText("Removed");
  await expect(actionsButton(page, director.name)).toHaveCount(0);
  // One open dialog, one idempotency key, reused by the retry.
  expect(removes).toHaveLength(2);
  expect(removes[0]?.idempotencyKey).toBe(removes[1]?.idempotencyKey);

  try {
    expect((await readProject(owner, project.id)).owner.id).toBe(fixture.ctoId);
    expect((await readProject(owner, lateProject.id)).owner.id).toBe(fixture.ownerId);
    const row = await directoryRow(owner, director.email);
    expect(row.status).toBe("removed");
    expect(row.teamIds).toEqual([]);
  } finally {
    await owner.dispose();
  }
  expect([401, 403]).toContain((await directorApi.get("/api/v1/me")).status());
  await directorApi.dispose();
  expect(errors).toEqual([]);
});

test("change role with a demotion transfer, and edit teams with an owner-eligibility refusal inline", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const fixture = await createLeaderFixture("Role");
  const { director, cto, team, project } = fixture;
  const owner = await openPersonaApi(OWNER_PERSONA);
  const secondTeam = await createTeam(owner, `Members Fixture Second ${shortId()}`);
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  await expect(memberRow(page, director.email)).toContainText(team.name);

  // Director → CTO: no transfer needed.
  await openMemberAction(page, director.name, "Change role");
  let dialog = page.getByRole("dialog", { name: `Change role of ${director.name}` });
  await expect(dialog).toContainText("Current role: Director.");
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Choose a new role.");
  await chooseOption(page, dialog.getByRole("combobox", { name: "New role" }), "CTO");
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, director.email)).toContainText("CTO");

  // CTO → Staff: Staff cannot own projects, so a new owner is chosen first.
  await openMemberAction(page, director.name, "Change role");
  dialog = page.getByRole("dialog", { name: `Change role of ${director.name}` });
  await chooseOption(page, dialog.getByRole("combobox", { name: "New role" }), "Staff");
  const picker = dialog.getByRole("combobox", { name: `New owner for ${project.name}` });
  await expect(picker).toBeVisible();
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog.getByText("Choose a new owner.")).toBeVisible();
  await chooseOption(page, picker, `${cto.name} · CTO · ${team.name}`);
  await dialog.getByRole("button", { name: "Save role" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, director.email)).toContainText("Staff");
  expect((await readProject(owner, project.id)).owner.id).toBe(fixture.ctoId);

  // Edit teams: cache a project query first, leave the fixture team, join the second one.
  await page.goto(`/app/projects/${project.id}`);
  await expect(page.getByRole("heading", { level: 1, name: project.name })).toBeVisible();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await expect(memberRow(page, director.email)).toContainText(team.name);
  expect((await cachedQueries(page)).some((query) => query.key[0] === "projects")).toBe(true);

  await openMemberAction(page, director.name, "Edit teams");
  dialog = page.getByRole("dialog", { name: `Edit teams of ${director.name}` });
  await expect(dialog.getByRole("checkbox", { name: team.name })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: secondTeam.name })).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: team.name }).click();
  await dialog.getByRole("checkbox", { name: secondTeam.name }).click();
  const teamsStartedAt = await page.evaluate(() => Date.now());
  await dialog.getByRole("button", { name: "Save teams" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, director.email)).toContainText(secondTeam.name);
  await expect(memberRow(page, director.email)).not.toContainText(team.name);
  const afterTeams = await cachedQueries(page);
  for (const [label, match] of [
    ["members directory", (query: { key: unknown[] }) => query.key[0] === "members" && query.key[1] === "directory"],
    ["teams", (query: { key: unknown[] }) => query.key[0] === "teams"],
    ["projects", (query: { key: unknown[] }) => query.key[0] === "projects"],
  ] as const) {
    const queries = afterTeams.filter(match);
    expect(queries.length, `${label} queries cached after edit teams`).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.isInvalidated || query.dataUpdatedAt >= teamsStartedAt, `${JSON.stringify(query.key)} refreshed`).toBe(true);
    }
  }

  // The CTO now owns the project: leaving its only team is refused inline, naming it.
  await openMemberAction(page, cto.name, "Edit teams");
  dialog = page.getByRole("dialog", { name: `Edit teams of ${cto.name}` });
  await dialog.getByRole("checkbox", { name: team.name }).click();
  const refused = page.waitForResponse((response) => response.request().method() === "DELETE");
  await dialog.getByRole("button", { name: "Save teams" }).click();
  expect((await refused).status()).toBe(422);
  const notice = dialog.locator("[data-notice=refusal]");
  await expect(notice).toContainText("Team changes not saved");
  await expect(notice).toContainText(project.name);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, cto.email)).toContainText(team.name);
  await owner.dispose();
  expect(errors).toEqual([]);
});

test("a role change from another context turns an open suspend dialog into an inline conflict; saving again applies", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const member = await createInvitedMember("staff");
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);
  const suspends = recordRequests(page, "POST", commandPath("suspend"));

  await openMemberAction(page, member.name, "Suspend");
  const dialog = page.getByRole("dialog", { name: `Suspend ${member.name}` });
  await expect(dialog).toContainText(`${member.name} owns no open projects.`);
  await dialog.getByRole("textbox", { name: "Reason" }).fill("Synthetic TASK-047 conflict suspension.");
  const owner = await openPersonaApi(OWNER_PERSONA);
  await changeRoleThroughApi(owner, member, "cto");
  await owner.dispose();

  const conflict = page.waitForResponse((response) => commandPath("suspend")(new URL(response.url()).pathname));
  await dialog.getByRole("button", { name: "Suspend member" }).click();
  expect((await conflict).status()).toBe(409);
  const notice = dialog.locator("[data-notice=conflict]");
  await expect(notice).toContainText("This member changed");
  await expect(notice).toContainText("Suspend again to apply it to the latest version");
  await expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveValue("Synthetic TASK-047 conflict suspension.");
  await snapshot(page, testInfo, "offboarding-conflict", GATE_VIEWPORTS);
  await page.setViewportSize(DESKTOP);

  await dialog.getByRole("button", { name: "Suspend member" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(memberRow(page, member.email)).toContainText("Suspended");
  await expect(memberRow(page, member.email)).toContainText("CTO");
  expect(suspends).toHaveLength(2);
  expect(suspends[0]?.idempotencyKey).toBe(suspends[1]?.idempotencyKey);
  expect(JSON.parse(suspends[1]?.body ?? "{}").expectedVersion).toBeGreaterThan(
    JSON.parse(suspends[0]?.body ?? "{}").expectedVersion,
  );
  expect(errors).toEqual([]);
});

test("too many owned projects are refused honestly: no confirm button, the API's refusal shown inline", async ({ page }) => {
  const errors = collectUnexpectedPageErrors(page);
  const member = await createInvitedMember("staff");
  await signIn(page.context(), OWNER_PERSONA);
  await openMembersPage(page);

  // The owned-projects read says the member owns more than one command can move.
  const ownedMatcher = (url: URL) => url.pathname.startsWith(`${MEMBERS_API}/`) && url.pathname.endsWith("/owned-projects");
  await page.route(ownedMatcher, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        items: Array.from({ length: 49 }, (_, index) => ({
          id: `synthetic-project-${index}`,
          name: `Synthetic Owned Project ${String(index).padStart(2, "0")}`,
          lifecycle: "draft",
          needsOwner: false,
          version: 1,
          teamIds: [],
        })),
        truncated: true,
      }),
    }),
  );
  await openMemberAction(page, member.name, "Suspend");
  let dialog = page.getByRole("dialog", { name: `Suspend ${member.name}` });
  await expect(dialog.locator("[data-notice=refusal]")).toContainText("Too many projects for one suspension");
  await expect(dialog.getByRole("button", { name: "Suspend member" })).toHaveCount(0);
  await expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.unroute(ownedMatcher);

  // The API's 422 TOO_MANY_OWNED_PROJECTS on removal stays inline and ends the dialog's retries.
  await page.route(
    (url) => commandPath("remove")(url.pathname),
    (route) =>
      route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: "VALIDATION_FAILED",
          message: "The request is invalid.",
          requestId: "synthetic-request-id",
          reason: "TOO_MANY_OWNED_PROJECTS",
          fieldErrors: {
            transfers: ["This member owns more than 49 open projects. Reassign some through the project owner change first."],
          },
        }),
      }),
  );
  await openMemberAction(page, member.name, "Remove");
  dialog = page.getByRole("dialog", { name: `Remove ${member.name}` });
  await expect(dialog).toContainText(`${member.name} owns no open projects.`);
  await dialog.getByRole("textbox", { name: "Reason" }).fill("Synthetic TASK-047 refused removal.");
  await dialog.getByRole("button", { name: "Remove member" }).click();
  const notice = dialog.locator("[data-notice=refusal]");
  await expect(notice).toContainText("Not removed");
  await expect(notice).toContainText("owns more than 49 open projects");
  await expect(dialog.getByRole("button", { name: "Remove member" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(memberRow(page, member.email)).toContainText("Active");
  expect(errors).toEqual([]);
});
