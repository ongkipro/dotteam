import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  type Persona,
} from "./helpers/session-personas";

// TASK-046 `project-overview-*` fixture: looks up seeded projects and builds a
// needs-owner situation of its own through the Worker's HTTP API as `owner`
// (TASK-040 teams, TASK-039 project create, TASK-051 suspension and owner
// reassignment). The fixture uses a fresh team and fresh invited leaders, so
// it never changes a seeded project, team or persona other suites read.

interface ProjectRow {
  id: string;
  name: string;
  version: number;
  needsOwner: boolean;
}

interface DirectoryRow {
  id: string;
  email?: string;
  version?: number;
}

/** Unsafe `/api/v1/*` methods need the serving `Origin` and one idempotency key. */
function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

/** The visible project named exactly `name` (through `owner`, who sees every project). */
export async function findProject(api: APIRequestContext, name: string): Promise<ProjectRow> {
  const response = await api.get(`/api/v1/projects?q=${encodeURIComponent(name)}&limit=100`);
  expect(response.status(), `project search for ${name}`).toBe(200);
  const body = (await response.json()) as { items: ProjectRow[] };
  const match = body.items.find((item) => item.name === name);
  if (!match) {
    throw new Error(`no visible project named ${name}`);
  }
  return match;
}

export async function readProject(api: APIRequestContext, projectId: string): Promise<ProjectRow> {
  const response = await api.get(`/api/v1/projects/${encodeURIComponent(projectId)}`);
  expect(response.status(), "project detail").toBe(200);
  return ((await response.json()) as { project: ProjectRow }).project;
}

/** The `owner` directory row (id and membership version) of a synthetic email. */
async function directoryRow(owner: APIRequestContext, email: string): Promise<Required<DirectoryRow>> {
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
    const response = await owner.get(`/api/v1/members${query}`);
    expect(response.status(), "member directory").toBe(200);
    const body = (await response.json()) as { items: DirectoryRow[]; nextCursor: string | null };
    const match = body.items.find((item) => item.email === email);
    if (match?.email !== undefined && match.version !== undefined) {
      return { id: match.id, email: match.email, version: match.version };
    }
    cursor = body.nextCursor;
  } while (cursor);
  throw new Error(`no directory row for ${email}`);
}

/** Suspends a member as `owner` (TASK-051); their owned open projects then need an owner. */
export async function suspendMember(owner: APIRequestContext, persona: Persona): Promise<void> {
  const row = await directoryRow(owner, persona.email);
  const response = await owner.post(`/api/v1/members/${encodeURIComponent(row.id)}/suspend`, {
    headers: commandHeaders(),
    data: { reason: "Synthetic TASK-046 fixture suspension.", expectedVersion: row.version },
  });
  expect(response.status(), `suspension of ${persona.email}`).toBe(200);
}

/** Reassigns a project as `owner` (TASK-051) at its current version. */
export async function reassignProjectOwner(
  owner: APIRequestContext,
  projectId: string,
  ownerUserId: string,
): Promise<void> {
  const project = await readProject(owner, projectId);
  const response = await owner.put(`/api/v1/projects/${encodeURIComponent(projectId)}/owner`, {
    headers: commandHeaders(),
    data: { ownerUserId, expectedVersion: project.version },
  });
  expect(response.status(), "owner reassignment").toBe(200);
}

export interface NeedsOwnerFixture {
  teamName: string;
  /** Director whose suspension left both projects without an owner. */
  formerOwner: Persona;
  /** Active Director in the team: sees the notice, never the Assign action. */
  director: Persona;
  /** Active CTO in the team: an eligible new owner. */
  cto: Persona;
  directorId: string;
  ctoId: string;
  workspaceOwnerId: string;
  /** Needs-owner project the owner assigns through the dialog. */
  assignProject: ProjectRow;
  /** Second needs-owner project, reassigned behind an open dialog (409). */
  conflictProject: ProjectRow;
}

/**
 * A fresh team with a Director (the former owner), a second Director and a
 * CTO; two projects owned by the first Director, who is then suspended, so
 * both projects need an owner.
 */
export async function createNeedsOwnerFixture(): Promise<NeedsOwnerFixture> {
  const suffix = randomUUID().slice(0, 8);
  const [formerOwner, director, cto] = [
    await createInvitedMember("director"),
    await createInvitedMember("director"),
    await createInvitedMember("cto"),
  ];
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const teamName = `Overview Fixture ${suffix}`;
    const created = await owner.post("/api/v1/teams", { headers: commandHeaders(), data: { name: teamName } });
    expect(created.status(), "team create").toBe(201);
    let team = ((await created.json()) as { team: { id: string; version: number } }).team;

    const ids = new Map<string, string>();
    for (const persona of [formerOwner, director, cto]) {
      const row = await directoryRow(owner, persona.email);
      ids.set(persona.email, row.id);
      const added = await owner.post(`/api/v1/teams/${encodeURIComponent(team.id)}/members`, {
        headers: commandHeaders(),
        data: { userId: row.id, expectedVersion: team.version },
      });
      expect(added.status(), `team member ${persona.email}`).toBe(200);
      team = ((await added.json()) as { team: { id: string; version: number } }).team;
    }

    const createProject = async (name: string): Promise<ProjectRow> => {
      const response = await owner.post("/api/v1/projects", {
        headers: commandHeaders(),
        data: {
          name,
          brief: `Synthetic TASK-046 fixture project ${suffix}.`,
          teamIds: [team.id],
          ownerUserId: ids.get(formerOwner.email),
        },
      });
      expect(response.status(), `project create ${name}`).toBe(201);
      return ((await response.json()) as { project: ProjectRow }).project;
    };
    const assignProject = await createProject(`Overview Needs Owner ${suffix}`);
    const conflictProject = await createProject(`Overview Owner Conflict ${suffix}`);

    await suspendMember(owner, formerOwner);
    const meResponse = await owner.get("/api/v1/me");
    const workspaceOwnerId = ((await meResponse.json()) as { user: { id: string } }).user.id;

    return {
      teamName,
      formerOwner,
      director,
      cto,
      directorId: ids.get(director.email)!,
      ctoId: ids.get(cto.email)!,
      workspaceOwnerId,
      assignProject: await readProject(owner, assignProject.id),
      conflictProject: await readProject(owner, conflictProject.id),
    };
  } finally {
    await owner.dispose();
  }
}

// TASK-092: projects of its own for every UI-03 write (lifecycle, team
// sharing, health override), created through the owner's API in the seeded
// teams with a seeded leader as accountable owner. The seeded projects, tasks
// and team memberships are only read.

export interface FixtureProject {
  id: string;
  name: string;
  version: number;
  lifecycle: string;
}

/** Seeded team ids by name (`GET /api/v1/teams`, every page). */
export async function teamIdsByName(api: APIRequestContext): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
    const response = await api.get(`/api/v1/teams${query}`);
    expect(response.status(), "team list").toBe(200);
    const body = (await response.json()) as { items: { id: string; name: string }[]; nextCursor: string | null };
    for (const item of body.items) ids.set(item.name, item.id);
    cursor = body.nextCursor;
  } while (cursor);
  return ids;
}

/** A fresh `draft` project created by `owner` (the workspace owner sees and may create in every team). */
export async function createFixtureProject(
  owner: APIRequestContext,
  input: {
    name: string;
    teamIds: string[];
    ownerUserId: string;
    brief?: string;
    reportingMode?: "finite" | "retainer";
  },
): Promise<FixtureProject> {
  const response = await owner.post("/api/v1/projects", {
    headers: commandHeaders(),
    data: {
      name: input.name,
      brief: input.brief ?? `Synthetic TASK-092 fixture project ${input.name}.`,
      teamIds: input.teamIds,
      ownerUserId: input.ownerUserId,
      reportingMode: input.reportingMode ?? "finite",
    },
  });
  expect(response.status(), `project create ${input.name}`).toBe(201);
  return ((await response.json()) as { project: FixtureProject }).project;
}

/** `POST .../lifecycle` at the project's current version. */
export async function changeLifecycle(
  api: APIRequestContext,
  projectId: string,
  body: { action: string; reason?: string; nextReviewDate?: string; deliverablesAccepted?: boolean },
): Promise<number> {
  const project = await readProject(api, projectId);
  const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/lifecycle`, {
    headers: commandHeaders(),
    data: { ...body, expectedVersion: project.version },
  });
  return response.status();
}

/** `PUT .../teams` at the project's current version; returns the status. */
export async function changeTeams(api: APIRequestContext, projectId: string, teamIds: string[]): Promise<number> {
  const project = await readProject(api, projectId);
  const response = await api.put(`/api/v1/projects/${encodeURIComponent(projectId)}/teams`, {
    headers: commandHeaders(),
    data: { teamIds, expectedVersion: project.version },
  });
  return response.status();
}

/** `POST .../health/override` at the project's current version; returns the status. */
export async function overrideHealth(
  api: APIRequestContext,
  projectId: string,
  health: "on_track" | "at_risk" | "off_track",
  reason: string,
): Promise<number> {
  const project = await readProject(api, projectId);
  const response = await api.post(`/api/v1/projects/${encodeURIComponent(projectId)}/health/override`, {
    headers: commandHeaders(),
    data: { health, reason, expectedVersion: project.version },
  });
  return response.status();
}
