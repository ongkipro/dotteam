import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, userIdOf, type Persona } from "./helpers/session-personas";

// TASK-093 `project-updates-*` fixture: a fresh team, project and members
// built through the Worker's own HTTP routes, so the assigned-comment
// lifecycle and the Weekly summary / Missing check-ins reads never touch a
// seeded project, task or persona membership.
//
// - Team T: Director `lead`, Staff `assignee` and Staff `bystander`.
//   Project P on T, owned by `owner`.
// - `lead` writes and posts one update on P; `assignee` comments on it.

function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

export async function postJson<T>(
  api: APIRequestContext,
  path: string,
  data: unknown,
  label: string,
  status = 200,
): Promise<T> {
  const response = await api.post(path, { headers: commandHeaders(), data });
  expect(response.status(), `${label}: ${await response.text()}`).toBe(status);
  return (await response.json()) as T;
}

/** Today's WIB calendar date, computed independently of the app. */
export function wibTodayDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day) + days * 86_400_000).toISOString().slice(0, 10);
}

export interface UpdatesTeamFixture {
  lead: Persona;
  assignee: Persona;
  bystander: Persona;
  leadId: string;
  assigneeId: string;
  team: { id: string; name: string };
  project: { id: string; name: string };
  update: { id: string; summary: string };
  commentId: string;
}

export async function createUpdatesTeamFixture(): Promise<UpdatesTeamFixture> {
  const suffix = randomUUID().slice(0, 8);
  const lead = await createInvitedMember("director");
  const assignee = await createInvitedMember("staff");
  const bystander = await createInvitedMember("staff");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const leadApi = await openPersonaApi(lead);
  const assigneeApi = await openPersonaApi(assignee);
  const bystanderApi = await openPersonaApi(bystander);
  try {
    const ownerId = await userIdOf(owner);
    const leadId = await userIdOf(leadApi);
    const assigneeId = await userIdOf(assigneeApi);
    const bystanderId = await userIdOf(bystanderApi);
    const teamName = `Updates Fixture ${suffix}`;
    let team = (
      await postJson<{ team: { id: string; version: number } }>(owner, "/api/v1/teams", { name: teamName }, "team create", 201)
    ).team;
    for (const userId of [leadId, assigneeId, bystanderId]) {
      team = (
        await postJson<{ team: { id: string; version: number } }>(
          owner,
          `/api/v1/teams/${encodeURIComponent(team.id)}/members`,
          { userId, expectedVersion: team.version },
          "team member add",
        )
      ).team;
    }
    const project = (
      await postJson<{ project: { id: string; name: string } }>(
        owner,
        "/api/v1/projects",
        {
          name: `Updates Project ${suffix}`,
          brief: `Synthetic TASK-093 updates fixture project ${suffix}.`,
          teamIds: [team.id],
          ownerUserId: ownerId,
        },
        "project create",
        201,
      )
    ).project;

    const today = wibTodayDate();
    const summary = `Synthetic TASK-093 update ${suffix}: the print files are ready.`;
    const draft = (
      await postJson<{ update: { id: string; version: number } }>(
        leadApi,
        `/api/v1/projects/${encodeURIComponent(project.id)}/updates`,
        { periodStart: addDays(today, -6), periodEnd: today, summary },
        "update create",
        201,
      )
    ).update;
    await postJson(leadApi, `/api/v1/updates/${encodeURIComponent(draft.id)}/post`, { expectedVersion: draft.version }, "update post");
    const comment = (
      await postJson<{ comment: { id: string } }>(
        assigneeApi,
        `/api/v1/updates/${encodeURIComponent(draft.id)}/comments`,
        { body: `Synthetic TASK-093 comment ${suffix}: who checks the bleed marks?` },
        "update comment",
        201,
      )
    ).comment;

    return {
      lead,
      assignee,
      bystander,
      leadId,
      assigneeId,
      team: { id: team.id, name: teamName },
      project: { id: project.id, name: project.name },
      update: { id: draft.id, summary },
      commentId: comment.id,
    };
  } finally {
    await Promise.all([owner.dispose(), leadApi.dispose(), assigneeApi.dispose(), bystanderApi.dispose()]);
  }
}

/** The thread of `commentId` on an update, as `api`'s member reads it now. */
export async function readThread(
  api: APIRequestContext,
  updateId: string,
  commentId: string,
): Promise<{
  id: string;
  assignment: { status: string; version: number; reopenReason: string | null; assignee: { id: string } } | null;
  allowedActions: Record<"assign" | "acknowledge" | "resolve" | "reopen", boolean>;
}> {
  const response = await api.get(`/api/v1/updates/${encodeURIComponent(updateId)}/comments?limit=100`);
  expect(response.status(), "update comments").toBe(200);
  const items = ((await response.json()) as { items: { id: string }[] }).items;
  const thread = items.find((item) => item.id === commentId);
  expect(thread, "the fixture comment").toBeDefined();
  return thread as never;
}
