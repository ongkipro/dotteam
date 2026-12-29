import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { TeamWorkspace, TeamWorkspaceListItem } from "@dotteam/shared/contracts/coordination";
import { expect, test, type APIRequestContext, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { SEED_E2E_PERSONAS } from "./helpers/seed-personas";
import { collectUnexpectedPageErrors, holdNextRequest } from "./helpers/session-page-checks";
import { OWNER_PERSONA, openPersonaApi, signInPersona, useSyntheticClientIp, type Persona } from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-088: the Team Workspace screens (`/app/teams`, `/app/teams/$teamId`,
// UI-07, `B03-L2-01`, `B03-L2-01a`) over the synthetic seed v3 (TASK-085).
// `owner` sees every team, the Delivery Director and the Ops Staff member only
// their own: a team outside the reader's scope is the same neutral not-found
// as an unknown id. Every row and count on the page is compared with the
// reader's own API answer, so the page shows exactly the server's scope.
// Workload says `Capacity: Unknown` with the non-hours, non-performance basis
// and never ranks people. Loading, error and empty states are produced with
// held or fulfilled requests (never with writes to the shared seed).
// `gate:team-workspace` gates the snapshots this suite writes to
// `design/compare/ui-gate/team-workspace`; with `TEAM_WORKSPACE_EVIDENCE_DIR`
// set (for example `docs/evidence/task-088`), the narrow and wide PNGs are
// written there too, so an ordinary run never rewrites tracked evidence.

const GATE_GROUP = "team-workspace";
const EVIDENCE_DIR = process.env.TEAM_WORKSPACE_EVIDENCE_DIR;
const TABS = { width: 390, height: 844 } as const;
const DESKTOP = { width: 1366, height: 768 } as const;
const WIDE = { width: 1536, height: 864 } as const;
/** DEC-031 (7) gate widths. */
const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
const TEAMS_ROUTE_ID = "/app/teams/";
const TEAM_ROUTE_ID = "/app/teams/$teamId";
const CAPACITY_LABEL = "Capacity: Unknown";
const WORKLOAD_BASIS =
  "Counts of open tasks assigned to each member on projects you can see. Not hours, not capacity and not an employee performance measure.";
const WORKLOAD_HEADERS = ["Member", "Role", "Open tasks", "In progress", "In review", "Overdue", "Projects"];
/** Words that would turn coordination counts into a capacity or performance claim. */
const PERFORMANCE_WORDS = /\b(utili[sz]ation|productivity|efficiency|score|ranking|hours? (logged|worked|available)|% capacity|capacity: \d)/i;
const UNAVAILABLE = '{"ok":false,"error":"TEMPORARILY_UNAVAILABLE"}';

const DIRECTOR = SEED_E2E_PERSONAS.directorDelivery;
const OPS_STAFF = SEED_E2E_PERSONAS.staffOps;

type Viewport = { width: number; height: number };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Only this run's snapshots may reach the gate.
  await rm(path.join(UI_GATE_DIR, GATE_GROUP), { recursive: true, force: true });
  if (EVIDENCE_DIR) await mkdir(EVIDENCE_DIR, { recursive: true });
});

async function teamsOf(api: APIRequestContext): Promise<TeamWorkspaceListItem[]> {
  const response = await api.get("/api/v1/team-workspaces");
  expect(response.status(), "team workspace list").toBe(200);
  return ((await response.json()) as { items: TeamWorkspaceListItem[] }).items;
}

async function workspaceOf(api: APIRequestContext, teamId: string): Promise<TeamWorkspace> {
  const response = await api.get(`/api/v1/team-workspaces/${encodeURIComponent(teamId)}`);
  expect(response.status(), "team workspace").toBe(200);
  return ((await response.json()) as { workspace: TeamWorkspace }).workspace;
}

/** The id of the team named `name` in the owner's list (owner sees every team). */
async function teamIdNamed(name: string): Promise<string> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const team = (await teamsOf(owner)).find((candidate) => candidate.name === name);
    if (!team) throw new Error(`no team named ${name}`);
    return team.id;
  } finally {
    await owner.dispose();
  }
}

function teamsMain(page: Page): Locator {
  return page.locator(`main[data-route-id='${TEAMS_ROUTE_ID}']`);
}

function teamMain(page: Page): Locator {
  return page.locator(`main[data-route-id='${TEAM_ROUTE_ID}']`);
}

function section(page: Page, name: "projects" | "handovers" | "members-workload" | "updates"): Locator {
  return teamMain(page).locator(`[data-team-section=${name}]`);
}

async function openAs(page: Page, persona: Persona, viewport: Viewport, appPath: string): Promise<void> {
  await page.setViewportSize(viewport);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), persona);
  await page.goto(appPath);
  await expect(page.getByRole("banner")).toBeVisible();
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

/**
 * Gate snapshot `<name>-<width>.html` at 390, 1366 and 1536 px with no
 * sideways page scroll and no `<header>` inside `main`, a test-output
 * screenshot, and the narrow and wide PNGs as evidence.
 */
async function snapshotScreen(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[] = GATE_VIEWPORTS): Promise<void> {
  const evidenceWidths = new Set([viewports[0]?.width, viewports.at(-1)?.width]);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      `${name} at ${viewport.width} px scrolls sideways`,
    ).toBeLessThanOrEqual(0);
    await expect(page.locator("main header")).toHaveCount(0);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
    if (EVIDENCE_DIR && evidenceWidths.has(viewport.width)) {
      await page.screenshot({ path: path.join(EVIDENCE_DIR, `team-workspace-${name}-${viewport.width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(DESKTOP);
}

/** The teams list shows exactly `expected`, in order, each linking to its workspace. */
async function expectTeamsList(page: Page, expected: readonly TeamWorkspaceListItem[]): Promise<void> {
  await expect(teamsMain(page)).toHaveAttribute("data-teams-state", "ready");
  const rows = teamsMain(page).locator("[data-slot=team-workspace-row]");
  await expect(rows.locator("[data-slot=team-name]")).toHaveText(expected.map((team) => team.name));
  for (const [index, team] of expected.entries()) {
    const row = rows.nth(index);
    await expect(row).toHaveAttribute("data-team-id", team.id);
    await expect(row.getByRole("link")).toHaveAttribute("href", `/app/teams/${team.id}`);
    const counts = `${team.memberCount} ${team.memberCount === 1 ? "member" : "members"} · ${team.openProjectCount} open ${team.openProjectCount === 1 ? "project" : "projects"}`;
    await expect(row.locator("[data-slot=team-counts]")).toHaveText(team.isMember ? `${counts} · You are a member` : counts);
  }
}

/** Every section of the detail page shows exactly the reader's API answer. */
async function expectWorkspaceMatches(page: Page, workspace: TeamWorkspace): Promise<void> {
  const main = teamMain(page);
  await expect(main).toHaveAttribute("data-team-workspace-state", "ready");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(workspace.team.name);
  await expect(main.locator("[data-slot=team-scope] time")).toHaveText(/ WIB$/);

  // Projects: live health and progress from the kit, in the API's order.
  const projects = section(page, "projects").locator("[data-slot=team-project]");
  await expect(projects).toHaveCount(workspace.projects.length);
  for (const [index, project] of workspace.projects.entries()) {
    const row = projects.nth(index);
    await expect(row).toHaveAttribute("data-project-id", project.id);
    await expect(row.locator("[data-slot=team-project-name]")).toHaveText(project.name);
    await expect(row.locator("[data-slot=team-project-name]")).toHaveAttribute("href", `/app/projects/${project.id}`);
    await expect(row.locator("[data-slot=project-health]")).toHaveAttribute(
      "data-health",
      project.health.effective ?? "closed",
    );
    await expect(row.locator("[data-slot=project-progress]")).toHaveAttribute("data-reporting-mode", project.reportingMode);
    if (project.reportingMode === "retainer") {
      // Retainer: no percentage, no bar.
      await expect(row.getByRole("progressbar")).toHaveCount(0);
      await expect(row.locator("[data-slot=project-progress]")).not.toContainText("%");
    }
  }

  // Handovers: status and custody words, sending and receiving team.
  const handovers = section(page, "handovers").locator("[data-slot=team-handover]");
  await expect(handovers).toHaveCount(workspace.handovers.length);
  for (const [index, handover] of workspace.handovers.entries()) {
    const row = handovers.nth(index);
    await expect(row).toHaveAttribute("data-handover-id", handover.id);
    await expect(row.locator("[data-slot=team-handover-title]")).toHaveText(handover.title);
    await expect(row.locator("[data-slot=handover-status]")).toHaveAttribute("data-status", handover.status);
    const side = handover.custodyTeam.id === handover.receivingTeam.id ? "receiving" : "sending";
    await expect(row.locator("[data-slot=handover-custody]")).toHaveText(`Custody: ${handover.custodyTeam.name} (${side} team)`);
    await expect(row).toContainText(`From ${handover.sendingTeam.name} to ${handover.receivingTeam.name}`);
    await expect(row.locator("[data-slot=handover-escalation]")).toHaveCount(handover.escalatedAt === null ? 0 : 1);
  }

  // Members and workload: every active member once, in the API's name order, with its counts.
  const workloadSection = section(page, "members-workload");
  await expect(workloadSection.locator("[data-slot=workload-disclaimer]")).toHaveText(`${CAPACITY_LABEL}. ${WORKLOAD_BASIS}`);
  const members = workloadSection.locator("[data-slot=workload-member]");
  await expect(members).toHaveCount(workspace.workload.members.length);
  for (const [index, member] of workspace.workload.members.entries()) {
    const row = members.nth(index);
    await expect(row).toHaveAttribute("data-user-id", member.user.id);
    await expect(row).toContainText(member.user.name);
    for (const key of ["openTaskCount", "inProgressCount", "inReviewCount", "overdueCount", "projectCount"] as const) {
      await expect(row.locator(`[data-count=${key}]`), `${member.user.name} ${key}`).toHaveText(String(member[key]));
    }
  }
  expect(workspace.workload.members.map((member) => member.user.id)).toEqual(workspace.members.map((member) => member.id));

  // Updates: newest first, each linking to its project's Updates tab.
  const updates = section(page, "updates").locator("[data-slot=team-update]");
  await expect(updates).toHaveCount(workspace.updates.length);
  for (const [index, update] of workspace.updates.entries()) {
    const row = updates.nth(index);
    await expect(row).toHaveAttribute("data-update-id", update.id);
    await expect(row.locator("[data-slot=team-update-project]")).toHaveAttribute("href", `/app/projects/${update.project.id}/updates`);
  }

  // Never hours, utilization or a performance measure.
  expect(await main.innerText()).not.toMatch(PERFORMANCE_WORDS);
}

/** The neutral not-found: no team name, no id, no section, no header title. */
async function expectTeamNotFound(page: Page, teamId: string, hiddenName: string | null): Promise<void> {
  const main = teamMain(page);
  await expect(main).toHaveAttribute("data-team-workspace-state", "not-found");
  await expect(main.getByText("This team is not available.")).toBeVisible();
  await expect(main.locator("[data-team-section]")).toHaveCount(0);
  await expect(main.locator("[data-slot=team-switcher]")).toHaveCount(0);
  await expect(page.locator("[data-slot=shell-title]")).toHaveCount(0);
  const text = await main.innerText();
  expect(text).not.toContain(teamId);
  if (hiddenName !== null) expect(text).not.toContain(hiddenName);
}

test("owner: every team listed; the Design workspace matches the API with Capacity: Unknown; the switcher changes team", async ({
  page,
}, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const teams = await teamsOf(owner);
    expect(teams.map((team) => team.name)).toEqual(expect.arrayContaining(["Delivery", "Design", "Engineering", "Ops"]));
    await openAs(page, OWNER_PERSONA, DESKTOP, "/app/teams");
    await expect(page.locator("[data-slot=shell-title]")).toHaveText("Teams");
    await expect(teamsMain(page).locator("[data-slot=teams-scope]")).toHaveText("All teams in the workspace");
    await expectTeamsList(page, teams);
    await snapshotScreen(page, testInfo, "teams-list");

    // Design: shared and Design-only projects, three health states, a retainer, handovers and updates.
    const design = teams.find((team) => team.name === "Design");
    if (!design) throw new Error("no Design team");
    await teamsMain(page).getByRole("link", { name: /^Design \d+ members?\b/ }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/teams/${design.id}`);
    const workspace = await workspaceOf(owner, design.id);
    expect(workspace.projects.length).toBeGreaterThan(0);
    expect(workspace.handovers.length).toBeGreaterThan(0);
    expect(workspace.projects.some((project) => project.reportingMode === "retainer")).toBe(true);
    expect(workspace.workload.capacityLabel).toBe(CAPACITY_LABEL);
    await expectWorkspaceMatches(page, workspace);
    await expect(section(page, "members-workload").getByRole("columnheader")).toHaveText(WORKLOAD_HEADERS);
    await expect(teamMain(page).locator("[data-slot=team-scope]")).toContainText("You are not a member of this team");
    await snapshotScreen(page, testInfo, "team-populated");

    // 390 px: the workload is a stacked list with the same counts, the disclaimer stays.
    await page.setViewportSize(TABS);
    await expect(section(page, "members-workload").locator("[data-workload-view=list]")).toBeVisible();
    await expect(section(page, "members-workload").locator("[data-slot=workload-disclaimer]")).toContainText(CAPACITY_LABEL);
    await expectWorkspaceMatches(page, workspace);
    await page.setViewportSize(DESKTOP);

    // A project row deep-links to the project.
    const firstProject = workspace.projects[0];
    if (!firstProject) throw new Error("no project");
    await expect(section(page, "projects").getByRole("link", { name: firstProject.name, exact: true })).toHaveAttribute(
      "href",
      `/app/projects/${firstProject.id}`,
    );

    // Switcher: the visible teams; choosing Delivery opens its workspace.
    const delivery = teams.find((team) => team.name === "Delivery");
    if (!delivery) throw new Error("no Delivery team");
    const switcher = teamMain(page).getByRole("combobox", { name: "Team" });
    await expect(switcher).toHaveText("Design");
    await switcher.click();
    await expect(page.getByRole("option")).toHaveText(teams.map((team) => team.name));
    await page.getByRole("option", { name: "Delivery", exact: true }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/teams/${delivery.id}`);
    await expectWorkspaceMatches(page, await workspaceOf(owner, delivery.id));
    await page.goBack();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/teams/${design.id}`);
    await expect(teamMain(page).getByRole("heading", { level: 1 })).toHaveText("Design");
  } finally {
    await owner.dispose();
  }
  expect(errors).toEqual([]);
});

test("Delivery Director: only Delivery listed; the Design workspace is the neutral not-found; workload over visible projects", async ({
  page,
}) => {
  const errors = collectUnexpectedPageErrors(page);
  const director = await openPersonaApi(DIRECTOR);
  try {
    const teams = await teamsOf(director);
    expect(teams.map((team) => team.name)).toEqual(["Delivery"]);
    await openAs(page, DIRECTOR, DESKTOP, "/app/teams");
    await expect(teamsMain(page).locator("[data-slot=teams-scope]")).toHaveText("Teams you belong to");
    await expectTeamsList(page, teams);

    const delivery = teams[0];
    if (!delivery) throw new Error("no Delivery team");
    await teamsMain(page).getByRole("link", { name: /^Delivery \d+ members?\b/ }).click();
    const workspace = await workspaceOf(director, delivery.id);
    expect(workspace.isMember).toBe(true);
    await expectWorkspaceMatches(page, workspace);
    await expect(teamMain(page).locator("[data-slot=team-scope]")).toContainText("You are a member");
    // The switcher offers the Director's own team only.
    await teamMain(page).getByRole("combobox", { name: "Team" }).click();
    await expect(page.getByRole("option")).toHaveText(["Delivery"]);
    await page.keyboard.press("Escape");

    // Design is outside the Director's teams: same 404 as an unknown id, rendered neutral.
    const designId = await teamIdNamed("Design");
    expect((await director.get(`/api/v1/team-workspaces/${designId}`)).status()).toBe(404);
    await page.goto(`/app/teams/${designId}`);
    await expectTeamNotFound(page, designId, "Design");
    await page.goto("/app/teams/synthetic-team-unknown");
    await expectTeamNotFound(page, "synthetic-team-unknown", null);
    await teamMain(page).getByRole("link", { name: "Teams" }).click();
    await expect(page).toHaveURL(`${E2E_ORIGIN}/app/teams`);
  } finally {
    await director.dispose();
  }
  expect(errors).toEqual([]);
});

test("Ops Staff: only Ops listed; the Delivery workspace is the neutral not-found with no Delivery data", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const staff = await openPersonaApi(OPS_STAFF);
  try {
    const teams = await teamsOf(staff);
    expect(teams.map((team) => team.name)).toEqual(["Ops"]);
    await openAs(page, OPS_STAFF, DESKTOP, "/app/teams");
    await expectTeamsList(page, teams);
    await expect(teamsMain(page)).not.toContainText("Delivery");

    const ops = teams[0];
    if (!ops) throw new Error("no Ops team");
    await teamsMain(page).getByRole("link", { name: /^Ops \d+ members?\b/ }).click();
    const opsWorkspace = await workspaceOf(staff, ops.id);
    await expectWorkspaceMatches(page, opsWorkspace);

    const deliveryId = await teamIdNamed("Delivery");
    expect((await staff.get(`/api/v1/team-workspaces/${deliveryId}`)).status()).toBe(404);
    const deliveryRead = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1/team-workspaces/${deliveryId}`);
    await page.goto(`/app/teams/${deliveryId}`);
    expect((await deliveryRead).status()).toBe(404);
    await expectTeamNotFound(page, deliveryId, "Delivery");
    // No Delivery project, member or handover reaches the page.
    const owner = await openPersonaApi(OWNER_PERSONA);
    try {
      const delivery = await workspaceOf(owner, deliveryId);
      const text = await teamMain(page).innerText();
      for (const name of [...delivery.projects.map((project) => project.name), ...delivery.members.map((member) => member.name)]) {
        expect(text).not.toContain(name);
      }
    } finally {
      await owner.dispose();
    }
    await snapshotScreen(page, testInfo, "team-not-found");
  } finally {
    await staff.dispose();
  }
  expect(errors).toEqual([]);
});

test("loading, error with retry, empty sections and an escalated handover", async ({ page }, testInfo) => {
  const errors = collectUnexpectedPageErrors(page);
  const designId = await teamIdNamed("Design");
  const teamPath = `/api/v1/team-workspaces/${designId}`;

  // Loading: the workspace request is held; a skeleton, no fabricated rows.
  await page.setViewportSize(DESKTOP);
  await useSyntheticClientIp(page.context());
  await signInPersona(page.context(), OWNER_PERSONA);
  const held = await holdNextRequest(page, teamPath);
  await page.goto(`/app/teams/${designId}`);
  await held.arrived;
  await expect(teamMain(page)).toHaveAttribute("data-team-workspace-state", "loading");
  await expect(teamMain(page).locator("[aria-busy=true]")).toHaveCount(1);
  await expect(teamMain(page).locator("[data-team-section]")).toHaveCount(0);
  await snapshotScreen(page, testInfo, "team-loading");
  await held.release();
  await expect(teamMain(page)).toHaveAttribute("data-team-workspace-state", "ready");

  // Error: every workspace request fails (after the client's own retries); Retry recovers.
  const workspaceRoute = (url: URL) => url.pathname === teamPath;
  await page.route(workspaceRoute, (route) => route.fulfill({ status: 503, contentType: "application/json", body: UNAVAILABLE }));
  await page.reload();
  await expect(teamMain(page)).toHaveAttribute("data-team-workspace-state", "error", { timeout: 20_000 });
  await expect(teamMain(page).getByRole("alert")).toContainText("This team could not be loaded.");
  await snapshotScreen(page, testInfo, "team-error");
  await page.unroute(workspaceRoute);
  await teamMain(page).getByRole("button", { name: "Retry" }).click();
  await expect(teamMain(page)).toHaveAttribute("data-team-workspace-state", "ready");

  // Empty sections: the real answer with no projects, handovers, members or updates.
  const emptyRoute = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { ok: true; workspace: TeamWorkspace };
    body.workspace = {
      ...body.workspace,
      members: [],
      projects: [],
      handovers: [],
      updates: [],
      workload: { ...body.workspace.workload, members: [] },
    };
    await route.fulfill({ response, json: body });
  };
  await page.route(workspaceRoute, emptyRoute);
  await page.reload();
  await expect(teamMain(page)).toHaveAttribute("data-team-workspace-state", "ready");
  for (const [name, title] of [
    ["projects", "No open projects"],
    ["handovers", "No open handovers"],
    ["members-workload", "No active members"],
    ["updates", "No posted updates yet"],
  ] as const) {
    await expect(section(page, name).locator("[data-slot=data-state][data-status=empty]")).toContainText(title);
  }
  await expect(section(page, "members-workload").locator("[data-slot=workload-disclaimer]")).toContainText(CAPACITY_LABEL);
  await snapshotScreen(page, testInfo, "team-empty");
  await page.unroute(workspaceRoute, emptyRoute);

  // An escalated handover shows its escalation flag in words with the WIB time. The other
  // rows are pinned unescalated: other suites may run the escalation job on seeded offers.
  const escalatedRoute = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { ok: true; workspace: TeamWorkspace };
    const [first, ...rest] = body.workspace.handovers;
    if (!first) throw new Error("no handover to escalate");
    body.workspace = {
      ...body.workspace,
      handovers: [
        { ...first, escalatedAt: "2027-01-11T02:30:00Z" },
        ...rest.map((handover) => ({ ...handover, escalatedAt: null })),
      ],
    };
    await route.fulfill({ response, json: body });
  };
  await page.route(workspaceRoute, escalatedRoute);
  await page.reload();
  const escalation = section(page, "handovers").locator("[data-slot=handover-escalation]");
  await expect(escalation).toHaveCount(1);
  await expect(escalation).toHaveText("Escalated Jan 11, 2027, 09:30 WIB");
  await page.unroute(workspaceRoute, escalatedRoute);

  // An empty teams list (first run): what will appear and where teams come from.
  const listRoute = (url: URL) => url.pathname === "/api/v1/team-workspaces";
  await page.route(listRoute, (route) => route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true,"items":[]}' }));
  await page.goto("/app/teams");
  await expect(teamsMain(page)).toHaveAttribute("data-teams-state", "empty");
  await expect(teamsMain(page)).toContainText("No teams yet");
  await expect(teamsMain(page).getByRole("link", { name: "Open team settings" })).toHaveAttribute("href", "/app/settings/teams");
  await snapshotScreen(page, testInfo, "teams-empty");
  await page.unroute(listRoute);
  expect(errors).toEqual([]);
});
