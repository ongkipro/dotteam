import { expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { emptyClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import {
  addTeamMember,
  browserStateText,
  commandHeaders,
  createTeam,
  directoryRow,
  documentContains,
  queryClientDump,
  shortId,
} from "./member-admin-fixture";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, type Persona } from "./helpers/session-personas";

// `client-sharing-*` fixture (TASK-104): a team with a Director, and projects
// created, published, canceled and shared through the Worker's HTTP API as
// `owner`. Every project belongs to one test; nothing seeded is changed.

export interface SharingFixture {
  owner: APIRequestContext;
  teamId: string;
  director: Persona;
  directorId: string;
}

export interface SharingProject {
  id: string;
  name: string;
}

export async function createSharingFixture(): Promise<SharingFixture> {
  const director = await createInvitedMember("director");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const team = await createTeam(owner, `Client Sharing ${shortId()}`);
  const directorId = (await directoryRow(owner, director.email)).id;
  await addTeamMember(owner, team, directorId);
  return { owner, teamId: team.id, director, directorId };
}

export function apiPath(projectId: string, suffix = ""): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}${suffix}`;
}

export function sharingPath(projectId: string): string {
  return `/app/projects/${encodeURIComponent(projectId)}/client/sharing`;
}

export async function send<Body>(
  api: APIRequestContext,
  method: "POST" | "PUT",
  url: string,
  data: unknown,
): Promise<Body> {
  const response = await api.fetch(url, { method, headers: commandHeaders(), data });
  expect(response.ok(), `${method} ${url}: ${response.status()} ${response.ok() ? "" : await response.text()}`).toBe(true);
  return (await response.json()) as Body;
}

export async function projectVersion(api: APIRequestContext, projectId: string): Promise<number> {
  const response = await api.get(apiPath(projectId));
  expect(response.status()).toBe(200);
  return ((await response.json()) as { project: { version: number } }).project.version;
}

/** Publishes the next version of the synthetic page. */
export async function publish(api: APIRequestContext, projectId: string): Promise<void> {
  const draft = {
    ...emptyClientJourneyDraft(),
    headline: "Synthetic launch",
    latestUpdate: { summary: "Synthetic update.", details: "" },
    contact: { name: "Synthetic Contact", channel: "" },
  };
  const saved = await api.get(apiPath(projectId, "/client"));
  expect(saved.status()).toBe(200);
  const { journey } = (await saved.json()) as { journey: { draftVersion: number | null } };
  await send(api, "PUT", apiPath(projectId, "/client/draft"), { draft, expectedVersion: journey.draftVersion });
  const preview = await api.get(apiPath(projectId, "/client/preview"));
  expect(preview.status(), await preview.text()).toBe(200);
  const { draftVersion, sourceSignature } = (await preview.json()) as { draftVersion: number; sourceSignature: string };
  await send(api, "POST", apiPath(projectId, "/client/publications"), {
    expectedVersion: draftVersion,
    expectedSourceSignature: sourceSignature,
  });
}

export async function createSharingProject(
  fixture: SharingFixture,
  options: { published?: boolean; closed?: boolean; strategic?: boolean } = {},
): Promise<SharingProject> {
  const { project } = await send<{ project: SharingProject }>(fixture.owner, "POST", "/api/v1/projects", {
    name: `Client Sharing Project ${shortId()}`,
    brief: "Synthetic TASK-104 project.",
    teamIds: [fixture.teamId],
    ownerUserId: fixture.directorId,
    ...(options.strategic ? { requiresOwnerApproval: true } : {}),
  });
  if (options.published !== false) await publish(fixture.owner, project.id);
  if (options.closed) {
    await send(fixture.owner, "POST", apiPath(project.id, "/lifecycle"), {
      action: "cancel",
      reason: "Synthetic closing.",
      expectedVersion: await projectVersion(fixture.owner, project.id),
    });
  }
  return project;
}

/** Creates a link through the API and returns its public path. */
export async function createLink(
  api: APIRequestContext,
  projectId: string,
  label: string,
  expiryDays?: number,
): Promise<{ id: string; path: string }> {
  const body = await send<{ link: { id: string }; path: string }>(api, "POST", apiPath(projectId, "/share-links"), {
    label,
    ...(expiryDays === undefined ? {} : { expiryDays }),
  });
  return { id: body.link.id, path: body.path };
}

export async function listLinks(
  api: APIRequestContext,
  projectId: string,
): Promise<{ id: string; label: string; status: string; finalHandover: boolean }[]> {
  const response = await api.get(apiPath(projectId, "/share-links"));
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: { id: string; label: string; status: string; finalHandover: boolean }[] }).items;
}

/** Opens a public address in a fresh context with no session; returns its status and page text. */
export async function openAnonymously(browser: Browser, url: string): Promise<{ status: number; text: string }> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const response = await page.goto(url);
    return { status: response?.status() ?? 0, text: await page.locator("body").innerText() };
  } finally {
    await context.close();
  }
}

/** The neutral page of a revoked, expired or unknown link. */
export async function expectNeutral404(browser: Browser, url: string): Promise<void> {
  const answer = await openAnonymously(browser, url);
  expect(answer.status).toBe(404);
  expect(answer.text).toContain("This link is unavailable");
}

/**
 * The one-time address is nowhere the page can read back: document, query and
 * mutation cache, Web Storage, cookies, address bar, history state, console
 * or any request it sent.
 */
export async function expectAddressDropped(
  page: Page,
  traffic: { console: string[]; requests: string[] },
  url: string,
): Promise<void> {
  const token = new URL(url).pathname.replace("/p/", "");
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await documentContains(page, token), "document").toBe(false);
  const dump = await queryClientDump(page);
  expect(dump, "the dump is the live client").toContain('"client-sharing"');
  expect(dump.includes(token), "query and mutation cache").toBe(false);
  for (const [place, text] of Object.entries(await browserStateText(page))) {
    expect(text.includes(token), place).toBe(false);
  }
  expect(traffic.console.some((line) => line.includes(token)), "console").toBe(false);
  expect(traffic.requests.some((request) => request.includes(token)), "requests").toBe(false);
}
