import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  signInPersona,
  useSyntheticClientIp,
  type Persona,
  type PersonaRole,
} from "./helpers/session-personas";
import { saveUiGateSnapshot, UI_GATE_DIR } from "./helpers/ui-gate-snapshot";

// TASK-047 `member-admin-*` fixture and probes for the owner-only Members
// settings screen (`ui.member-admin`). Every member, team and project a suite
// changes is one this fixture created through the Worker's HTTP API as
// `owner` (TASK-008 invitations, TASK-040 teams, TASK-039 projects); seeded
// personas, teams and projects are only read. All addresses are synthetic
// (`example.test`).

export const MEMBERS_PAGE = "/app/settings/members";
export const MEMBERS_API = "/api/v1/members";
export const INVITATIONS_API = "/api/v1/invitations";
export const NOT_AVAILABLE = "This page is not available.";
export const GATE_GROUP = "member-admin";

export const TABS = { width: 390, height: 844 } as const;
export const DESKTOP = { width: 1366, height: 768 } as const;
export const WIDE = { width: 1536, height: 864 } as const;
export const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;

export type Viewport = { width: number; height: number };

interface DirectoryRow {
  id: string;
  name: string;
  email?: string;
  version?: number;
  status?: string;
  role: PersonaRole;
  teamIds: string[];
}

export interface FixtureTeam {
  id: string;
  name: string;
  version: number;
}

export interface FixtureProject {
  id: string;
  name: string;
  version: number;
  needsOwner: boolean;
  owner: { id: string; name: string };
}

/** Unsafe `/api/v1/*` methods need the serving `Origin` and one idempotency key. */
export function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

export function shortId(): string {
  return randomUUID().slice(0, 8);
}

/** The `owner` directory row of a synthetic email (id, version, status, teams). */
export async function directoryRow(owner: APIRequestContext, email: string): Promise<Required<DirectoryRow>> {
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
    const response = await owner.get(`${MEMBERS_API}${query}`);
    expect(response.status(), "member directory").toBe(200);
    const body = (await response.json()) as { items: DirectoryRow[]; nextCursor: string | null };
    const match = body.items.find((item) => item.email === email);
    if (match?.email !== undefined && match.version !== undefined && match.status !== undefined) {
      return match as Required<DirectoryRow>;
    }
    cursor = body.nextCursor;
  } while (cursor);
  throw new Error(`no directory row for ${email}`);
}

export async function createTeam(owner: APIRequestContext, name: string): Promise<FixtureTeam> {
  const response = await owner.post("/api/v1/teams", { headers: commandHeaders(), data: { name } });
  expect(response.status(), `team create ${name}`).toBe(201);
  return ((await response.json()) as { team: FixtureTeam }).team;
}

export async function addTeamMember(owner: APIRequestContext, team: FixtureTeam, userId: string): Promise<FixtureTeam> {
  const response = await owner.post(`/api/v1/teams/${encodeURIComponent(team.id)}/members`, {
    headers: commandHeaders(),
    data: { userId, expectedVersion: team.version },
  });
  expect(response.status(), "team member add").toBe(200);
  return ((await response.json()) as { team: FixtureTeam }).team;
}

export async function createProject(
  owner: APIRequestContext,
  input: { name: string; teamIds: string[]; ownerUserId: string },
): Promise<FixtureProject> {
  const response = await owner.post("/api/v1/projects", {
    headers: commandHeaders(),
    data: { ...input, brief: "Synthetic TASK-047 fixture project." },
  });
  expect(response.status(), `project create ${input.name}`).toBe(201);
  return ((await response.json()) as { project: FixtureProject }).project;
}

export async function readProject(owner: APIRequestContext, projectId: string): Promise<FixtureProject> {
  const response = await owner.get(`/api/v1/projects/${encodeURIComponent(projectId)}`);
  expect(response.status(), "project detail").toBe(200);
  return ((await response.json()) as { project: FixtureProject }).project;
}

/** Changes a member's role through the API (a concurrent change behind an open dialog). */
export async function changeRoleThroughApi(
  owner: APIRequestContext,
  persona: Persona,
  role: Exclude<PersonaRole, "owner">,
): Promise<void> {
  const row = await directoryRow(owner, persona.email);
  const response = await owner.put(`${MEMBERS_API}/${encodeURIComponent(row.id)}/role`, {
    headers: commandHeaders(),
    data: { role, expectedVersion: row.version },
  });
  expect(response.status(), `role change of ${persona.email}`).toBe(200);
}

export interface LeaderFixture {
  team: FixtureTeam;
  /** Director who owns `project`; the member the suite acts on. */
  director: Persona;
  directorId: string;
  /** CTO in the same team: an eligible new owner. */
  cto: Persona;
  ctoId: string;
  ownerId: string;
  project: FixtureProject;
}

/**
 * A fresh team with an invited Director and CTO, and one draft project owned
 * by the Director in that team.
 */
export async function createLeaderFixture(label: string): Promise<LeaderFixture> {
  const suffix = shortId();
  const director = await createInvitedMember("director");
  const cto = await createInvitedMember("cto");
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    let team = await createTeam(owner, `Members Fixture ${label} ${suffix}`);
    const directorRow = await directoryRow(owner, director.email);
    const ctoRow = await directoryRow(owner, cto.email);
    team = await addTeamMember(owner, team, directorRow.id);
    team = await addTeamMember(owner, team, ctoRow.id);
    const project = await createProject(owner, {
      name: `Members ${label} Project ${suffix}`,
      teamIds: [team.id],
      ownerUserId: directorRow.id,
    });
    const me = (await (await owner.get("/api/v1/me")).json()) as { user: { id: string } };
    return {
      team,
      director,
      directorId: directorRow.id,
      cto,
      ctoId: ctoRow.id,
      ownerId: me.user.id,
      project,
    };
  } finally {
    await owner.dispose();
  }
}

export async function signIn(context: BrowserContext, persona: Persona): Promise<void> {
  await useSyntheticClientIp(context);
  await signInPersona(context, persona);
}

export async function openMembersPage(page: Page, viewport: Viewport = DESKTOP): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(MEMBERS_PAGE);
  await expect(page.getByRole("heading", { level: 1, name: "Members" })).toBeVisible();
  await loadAllMembers(page);
}

/**
 * A full suite run fills the name-sorted directory past its first page, and a fresh
 * fixture member's random suffix may sort onto a later page: load every page.
 */
export async function loadAllMembers(page: Page): Promise<void> {
  // The heading renders before the members and teams queries settle; the table (and its button) after.
  await expect(membersTable(page)).toBeVisible();
  const loadMore = page.getByRole("button", { name: "Load more members" });
  while (await loadMore.isVisible()) {
    const before = await membersTable(page).getByRole("row").count();
    await loadMore.click();
    await expect.poll(() => membersTable(page).getByRole("row").count()).toBeGreaterThan(before);
  }
}

export function membersTable(page: Page): Locator {
  return page.getByRole("table", { name: "Members" });
}

export function invitationsTable(page: Page): Locator {
  return page.getByRole("table", { name: "Invitations" });
}

/** The member row whose email cell text is exactly `email`. */
export function memberRow(page: Page, email: string): Locator {
  return membersTable(page)
    .getByRole("row")
    .filter({ has: page.getByText(email, { exact: true }) });
}

export function invitationRow(page: Page, email: string): Locator {
  return invitationsTable(page)
    .getByRole("row")
    .filter({ has: page.getByText(email, { exact: true }) });
}

export function actionsButton(page: Page, name: string): Locator {
  return page.getByRole("button", { name: `Actions for ${name}`, exact: true });
}

export type MemberMenuItem =
  | "Change role"
  | "Edit teams"
  | "Issue recovery link"
  | "Suspend"
  | "Reinstate"
  | "Remove";

/**
 * Opens a member's row action. A full suite run fills the directory past its
 * first page, so this pages with "Load more members" until the row renders.
 */
export async function openMemberAction(page: Page, name: string, item: MemberMenuItem): Promise<void> {
  const button = actionsButton(page, name);
  const loadMore = page.getByRole("button", { name: "Load more members" });
  await expect(loadMore.or(button).first()).toBeVisible();
  while ((await button.count()) === 0) {
    await expect(loadMore).toBeEnabled();
    await loadMore.click();
    await expect(loadMore.or(button).first()).toBeVisible();
  }
  await button.click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Collects every request the page sends to `pathname` with `method`. */
export function recordRequests(page: Page, method: string, matches: (pathname: string) => boolean) {
  const seen: { pathname: string; idempotencyKey: string | undefined; body: string | null }[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === method && matches(pathname)) {
      seen.push({ pathname, idempotencyKey: request.headers()["idempotency-key"], body: request.postData() });
    }
  });
  return seen;
}

/** Waits until no transition runs, so a snapshot and screenshot show the settled layout. */
export async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(async () => {
    await document.fonts.ready;
    // A loading skeleton pulses forever; only finite transitions are awaited.
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });
}

/**
 * Removes this spec's earlier gate snapshots (names starting with `prefix`),
 * so only this run's snapshots reach the gate; the other member-admin specs
 * keep theirs.
 */
export async function clearGateSnapshots(prefix: string): Promise<void> {
  const dir = path.join(UI_GATE_DIR, GATE_GROUP);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries
      .filter((entry) => entry.startsWith(prefix) && entry.endsWith(".html"))
      .map((entry) => rm(path.join(dir, entry), { force: true })),
  );
}

/** Saves `<name>-<width>.html` gate snapshots and screenshots of the current page at each viewport. */
export async function snapshot(page: Page, testInfo: TestInfo, name: string, viewports: readonly Viewport[]) {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await settle(page);
    await saveUiGateSnapshot(page, GATE_GROUP, name);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
  }
}

/**
 * JSON dump of the page's TanStack Query client: every query (key and state)
 * and every mutation (key, variables and state). The client is read from the
 * `QueryClientProvider` fiber above `<main>`, so the app exposes no test hook.
 */
export async function queryClientDump(page: Page): Promise<string> {
  return page.evaluate(() => {
    type Fiber = { memoizedProps?: { client?: unknown } | null; return: Fiber | null };
    type QueryLike = { queryKey: unknown; state: unknown };
    type MutationLike = { options: { mutationKey?: unknown }; state: unknown };
    type ClientLike = {
      getQueryCache(): { getAll(): QueryLike[] };
      getMutationCache(): { getAll(): MutationLike[] };
    };
    const start = document.querySelector("main");
    if (start === null) throw new Error("no <main> on the page");
    const fiberKey = Object.keys(start).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("no React fiber on <main>");
    let fiber = (start as unknown as Record<string, Fiber>)[fiberKey] ?? null;
    while (fiber !== null) {
      const client = fiber.memoizedProps?.client as Partial<ClientLike> | undefined;
      if (client && typeof client.getQueryCache === "function" && typeof client.getMutationCache === "function") {
        const full = client as ClientLike;
        return JSON.stringify({
          queries: full.getQueryCache().getAll().map((query) => ({ key: query.queryKey, state: query.state })),
          mutations: full
            .getMutationCache()
            .getAll()
            .map((mutation) => ({ key: mutation.options.mutationKey, state: mutation.state })),
        });
      }
      fiber = fiber.return;
    }
    throw new Error("no QueryClientProvider above <main>");
  });
}

export interface CachedQuery {
  key: unknown[];
  isInvalidated: boolean;
  dataUpdatedAt: number;
}

/** Key, invalidation flag and last data time of every cached query. */
export async function cachedQueries(page: Page): Promise<CachedQuery[]> {
  const dump = JSON.parse(await queryClientDump(page)) as {
    queries: { key: unknown[]; state: { isInvalidated: boolean; dataUpdatedAt: number } }[];
  };
  return dump.queries.map((query) => ({
    key: query.key,
    isInvalidated: query.state.isInvalidated,
    dataUpdatedAt: query.state.dataUpdatedAt,
  }));
}

/** Whether `value` appears anywhere in the rendered document, including form field values. */
export async function documentContains(page: Page, value: string): Promise<boolean> {
  return page.evaluate((needle) => {
    if (document.documentElement.outerHTML.includes(needle)) return true;
    if (document.body.innerText.includes(needle)) return true;
    return Array.from(document.querySelectorAll("input, textarea")).some((field) =>
      (field as HTMLInputElement | HTMLTextAreaElement).value.includes(needle),
    );
  }, value);
}

/** Web Storage, script-readable cookies, address bar and history state, joined for a substring check. */
export async function browserStateText(page: Page): Promise<{
  localStorage: string;
  sessionStorage: string;
  cookie: string;
  location: string;
  historyState: string;
}> {
  return page.evaluate(() => {
    const dumpStorage = (store: Storage) =>
      Array.from({ length: store.length }, (_, index) => {
        const key = store.key(index) ?? "";
        return `${key}=${store.getItem(key) ?? ""}`;
      }).join("\n");
    return {
      localStorage: dumpStorage(window.localStorage),
      sessionStorage: dumpStorage(window.sessionStorage),
      cookie: document.cookie,
      location: window.location.href,
      historyState: JSON.stringify(window.history.state ?? null),
    };
  });
}

/** Console lines and every request (URL, headers, body) the page sends, for a token exposure check. */
export function recordTraffic(page: Page): { console: string[]; requests: string[] } {
  const traffic = { console: [] as string[], requests: [] as string[] };
  page.on("console", (message) => traffic.console.push(message.text()));
  page.on("request", (request) => {
    traffic.requests.push(
      [request.url(), JSON.stringify(request.headers()), request.postData() ?? ""].join("\n"),
    );
  });
  return traffic;
}

/**
 * Asserts a one-time URL (and its token) is gone after its dialog closed: not
 * in the document, the query client, Web Storage, cookies, the address bar,
 * history state, console output or any request the page sent.
 */
export async function expectOneTimeUrlDropped(
  page: Page,
  traffic: { console: string[]; requests: string[] },
  url: string,
): Promise<void> {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
  if (!token) throw new Error("one-time URL has no #token fragment");
  const needles = [url, token, encodeURIComponent(token)];
  const leaks = (value: string) => needles.some((needle) => value.includes(needle));

  for (const needle of needles) {
    expect(await documentContains(page, needle), "document").toBe(false);
  }
  const dump = await queryClientDump(page);
  // The dump is the real client: it holds the member directory query.
  expect(dump).toContain('"members"');
  expect(leaks(dump), "query and mutation cache").toBe(false);
  const state = await browserStateText(page);
  expect(leaks(state.localStorage), "localStorage").toBe(false);
  expect(leaks(state.sessionStorage), "sessionStorage").toBe(false);
  expect(leaks(state.cookie), "document.cookie").toBe(false);
  expect(leaks(state.location), "address bar").toBe(false);
  expect(leaks(state.historyState), "history.state").toBe(false);
  expect(traffic.console.filter(leaks), "console output").toEqual([]);
  expect(traffic.requests.filter(leaks), "requests sent by the page").toEqual([]);
}
