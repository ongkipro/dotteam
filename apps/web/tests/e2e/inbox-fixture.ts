import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import {
  createInvitedMember,
  OWNER_PERSONA,
  openPersonaApi,
  userIdOf,
  type Persona,
} from "./helpers/session-personas";

// TASK-070 `inbox-*` fixture: builds one recipient's inbox through the
// Worker's own HTTP routes (TASK-040 teams, TASK-039 projects, TASK-058 tasks
// and transitions, TASK-060 evidence, TASK-062 comments, TASK-063 updates), so
// every notification is written by the real guarded commands. Each call uses
// a fresh team, project and invited Staff members, so it never touches a
// seeded record, the owner's inbox or another suite's data.
//
// - Team T: Staff `recipient` (the task's designated reviewer) and Staff
//   `assignee`. Project P on T, owned by `owner`.
// - Task K on P: assigned to `assignee`, reviewer `recipient`; `assignee`
//   starts it, adds URL evidence and submits it, so `recipient` gets one
//   "Review requested" (Action needed).
// - `assignee` comments on K and on a posted project update of P, mentioning
//   `recipient` each time: two "Mentioned you" items (Updates).

/** Unsafe `/api/v1/*` methods need the serving `Origin` and one idempotency key. */
function commandHeaders(): Record<string, string> {
  return { Origin: E2E_ORIGIN, "Idempotency-Key": randomUUID() };
}

interface TaskRow {
  id: string;
  title: string;
  status: string;
  version: number;
}

export interface InboxFixture {
  /** Staff member whose inbox the suite reads. */
  recipient: Persona;
  recipientId: string;
  /** Staff member who submits the task and writes the mentions. */
  assignee: Persona;
  teamId: string;
  /** The team's version after the fixture's last membership change. */
  teamVersion: number;
  project: { id: string; name: string };
  task: { id: string; title: string };
  update: { id: string };
}

/** Today's calendar date in WIB (`Asia/Jakarta`), as `YYYY-MM-DD`. */
export function wibTodayDate(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
}

function addDays(date: string, days: number): string {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

async function postJson<T>(api: APIRequestContext, path: string, data: unknown, label: string, status = 200): Promise<T> {
  const response = await api.post(path, { headers: commandHeaders(), data });
  expect(response.status(), `${label}: ${await response.text()}`).toBe(status);
  return (await response.json()) as T;
}

export async function readTask(api: APIRequestContext, taskId: string): Promise<TaskRow> {
  const response = await api.get(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  expect(response.status(), "task detail").toBe(200);
  return ((await response.json()) as { task: TaskRow }).task;
}

/** Moves a task to `to` at its current version, as `api`'s member. */
export async function transitionTask(api: APIRequestContext, taskId: string, to: string): Promise<void> {
  const task = await readTask(api, taskId);
  await postJson(
    api,
    `/api/v1/tasks/${encodeURIComponent(taskId)}/transitions`,
    { to, expectedVersion: task.version },
    `transition to ${to}`,
  );
}

/** Builds the fixture above; every name carries a fresh suffix. */
export async function createInboxFixture(): Promise<InboxFixture> {
  const suffix = randomUUID().slice(0, 8);
  const recipient = await createInvitedMember("staff");
  const assignee = await createInvitedMember("staff");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const recipientApi = await openPersonaApi(recipient);
  const assigneeApi = await openPersonaApi(assignee);
  try {
    const ownerId = await userIdOf(owner);
    const recipientId = await userIdOf(recipientApi);
    const assigneeId = await userIdOf(assigneeApi);

    let team = (
      await postJson<{ team: { id: string; version: number } }>(
        owner,
        "/api/v1/teams",
        { name: `Inbox Fixture ${suffix}` },
        "team create",
        201,
      )
    ).team;
    for (const userId of [recipientId, assigneeId]) {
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
          name: `Inbox Project ${suffix}`,
          brief: `Synthetic TASK-070 inbox fixture project ${suffix}.`,
          teamIds: [team.id],
          ownerUserId: ownerId,
        },
        "project create",
        201,
      )
    ).project;

    const task = (
      await postJson<{ task: TaskRow }>(
        owner,
        `/api/v1/projects/${encodeURIComponent(project.id)}/tasks`,
        {
          title: `Check the inbox fixture notes ${suffix}`,
          description: "Synthetic TASK-070 fixture task.",
          assigneeUserId: assigneeId,
          reviewerUserId: recipientId,
        },
        "task create",
        201,
      )
    ).task;
    await transitionTask(owner, task.id, "ready");
    await transitionTask(assigneeApi, task.id, "in_progress");
    await postJson(
      assigneeApi,
      `/api/v1/tasks/${encodeURIComponent(task.id)}/evidence`,
      { kind: "external_url", url: `https://evidence.example.test/inbox-${suffix}`, label: "Fixture notes" },
      "evidence add",
      201,
    );
    await transitionTask(assigneeApi, task.id, "in_review");

    await postJson(
      assigneeApi,
      `/api/v1/tasks/${encodeURIComponent(task.id)}/comments`,
      { body: `@${recipient.name} the notes are ready for your review.`, mentionUserIds: [recipientId] },
      "task comment",
      201,
    );

    const today = wibTodayDate();
    const draft = (
      await postJson<{ update: { id: string; version: number } }>(
        owner,
        `/api/v1/projects/${encodeURIComponent(project.id)}/updates`,
        { periodStart: addDays(today, -6), periodEnd: today, summary: `Synthetic TASK-070 update ${suffix}.` },
        "update create",
        201,
      )
    ).update;
    await postJson(
      owner,
      `/api/v1/updates/${encodeURIComponent(draft.id)}/post`,
      { expectedVersion: draft.version },
      "update post",
    );
    await postJson(
      assigneeApi,
      `/api/v1/updates/${encodeURIComponent(draft.id)}/comments`,
      { body: `@${recipient.name} the update lists the fixture notes.`, mentionUserIds: [recipientId] },
      "update comment",
      201,
    );

    return {
      recipient,
      recipientId,
      assignee,
      teamId: team.id,
      teamVersion: team.version,
      project: { id: project.id, name: project.name },
      task: { id: task.id, title: task.title },
      update: { id: draft.id },
    };
  } finally {
    await Promise.all([owner.dispose(), recipientApi.dispose(), assigneeApi.dispose()]);
  }
}

/** Removes `recipient` from the fixture team as `owner` (TASK-040). */
export async function removeRecipientFromTeam(fixture: InboxFixture): Promise<void> {
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const response = await owner.delete(
      `/api/v1/teams/${encodeURIComponent(fixture.teamId)}/members/${encodeURIComponent(fixture.recipientId)}`,
      { headers: commandHeaders(), data: { expectedVersion: fixture.teamVersion } },
    );
    expect(response.status(), `team member removal: ${await response.text()}`).toBe(200);
  } finally {
    await owner.dispose();
  }
}

/** The recipient's inbox items on one tab, through the API (`GET /api/v1/inbox`). */
export async function inboxItemsOf(
  api: APIRequestContext,
  tab: "action" | "updates",
): Promise<{ id: string; kind: string; readAt: string | null; resolved: boolean | null; task: { id: string } | null }[]> {
  const response = await api.get(`/api/v1/inbox?tab=${tab}&limit=100`);
  expect(response.status(), `inbox ${tab}`).toBe(200);
  return ((await response.json()) as { items: never[] }).items;
}

// TASK-113 `inbox-*` message fixture, on the people, team and project above:
// the owner opens a channel of the team and the discussion of the project. In
// the channel `recipient` posts a question and `assignee` replies, so
// `recipient`, who follows their own thread, gets "Replied in a thread"; in the
// discussion `assignee` mentions them.

export interface MessageInboxFixture extends InboxFixture {
  channel: { id: string; name: string };
}

export async function createMessageInboxFixture(): Promise<MessageInboxFixture> {
  const fixture = await createInboxFixture();
  const owner = await openPersonaApi(OWNER_PERSONA);
  const recipientApi = await openPersonaApi(fixture.recipient);
  const assigneeApi = await openPersonaApi(fixture.assignee);
  try {
    const open = async (data: object, label: string) =>
      (await postJson<{ conversation: { id: string; name: string } }>(owner, "/api/v1/conversations", data, label, 201)).conversation;
    const channel = await open({ kind: "team", teamId: fixture.teamId, name: "Print questions" }, "channel open");
    const discussion = await open({ kind: "project", projectId: fixture.project.id }, "discussion open");
    const send = (api: APIRequestContext, roomId: string, data: object) =>
      postJson<{ messageId: string }>(api, `/api/v1/conversations/${encodeURIComponent(roomId)}/messages`, data, "message send", 201);
    const question = await send(recipientApi, channel.id, { text: "Which paper do we use?" });
    await send(assigneeApi, channel.id, { text: "The matte one.", rootId: question.messageId });
    await send(assigneeApi, discussion.id, { text: "The proof is ready.", mentionUserIds: [fixture.recipientId] });
    return { ...fixture, channel: { id: channel.id, name: channel.name } };
  } finally {
    await Promise.all([owner.dispose(), recipientApi.dispose(), assigneeApi.dispose()]);
  }
}

// TASK-093 `inbox-*` coordination fixture: the Batch 03 kinds written by the
// real handover and assigned-comment commands on a fresh project shared by
// two fresh teams, so no seeded handover, task or membership changes.
//
// - Team S (sending): Director `senderLead`. Team R (receiving): Director
//   `receiverLead`. Project P on S and R, owned by `owner`; task K on P.
// - `senderLead` comments on K and assigns the comment to `receiverLead`:
//   one "Comment assigned to you" (Action needed) for `receiverLead`.
// - `senderLead` drafts handover H (S → R) and offers it: `receiverLead` gets
//   offer 1. `receiverLead` requests changes: offer 1 resolves and
//   `senderLead` gets "Handover changes requested". `senderLead` renames H
//   and offers again: that item resolves and `receiverLead` gets offer 2,
//   still waiting for Acknowledge. Both offers show H's current title.

export interface CoordinationInboxFixture {
  senderLead: Persona;
  receiverLead: Persona;
  project: { id: string; name: string };
  task: { id: string; title: string };
  commentId: string;
  handover: { id: string; title: string; version: number };
}

interface HandoverCommand {
  handover: { id: string; title: string; version: number };
}

export async function createCoordinationInboxFixture(): Promise<CoordinationInboxFixture> {
  const suffix = randomUUID().slice(0, 8);
  const senderLead = await createInvitedMember("director");
  const receiverLead = await createInvitedMember("director");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const senderApi = await openPersonaApi(senderLead);
  const receiverApi = await openPersonaApi(receiverLead);
  try {
    const ownerId = await userIdOf(owner);
    const senderId = await userIdOf(senderApi);
    const receiverId = await userIdOf(receiverApi);

    const teamIds: string[] = [];
    for (const [label, userId] of [
      ["Send", senderId],
      ["Receive", receiverId],
    ] as const) {
      const team = (
        await postJson<{ team: { id: string; version: number } }>(
          owner,
          "/api/v1/teams",
          { name: `Inbox ${label} ${suffix}` },
          "team create",
          201,
        )
      ).team;
      await postJson(
        owner,
        `/api/v1/teams/${encodeURIComponent(team.id)}/members`,
        { userId, expectedVersion: team.version },
        "team member add",
      );
      teamIds.push(team.id);
    }
    const [sendingTeamId, receivingTeamId] = teamIds as [string, string];

    const project = (
      await postJson<{ project: { id: string; name: string } }>(
        owner,
        "/api/v1/projects",
        {
          name: `Inbox Handover Project ${suffix}`,
          brief: `Synthetic TASK-093 inbox coordination fixture ${suffix}.`,
          teamIds,
          ownerUserId: ownerId,
        },
        "project create",
        201,
      )
    ).project;
    const task = (
      await postJson<{ task: TaskRow }>(
        owner,
        `/api/v1/projects/${encodeURIComponent(project.id)}/tasks`,
        { title: `Confirm the print vendor ${suffix}`, description: "Synthetic TASK-093 fixture task." },
        "task create",
        201,
      )
    ).task;

    const comment = (
      await postJson<{ comment: { id: string } }>(
        senderApi,
        `/api/v1/tasks/${encodeURIComponent(task.id)}/comments`,
        { body: "Can the receiving team confirm the vendor slot?", mentionUserIds: [] },
        "task comment",
        201,
      )
    ).comment;
    await postJson(
      senderApi,
      `/api/v1/comments/${encodeURIComponent(comment.id)}/assign`,
      { assigneeUserId: receiverId },
      "comment assign",
      201,
    );

    let handover = (
      await postJson<HandoverCommand>(
        senderApi,
        `/api/v1/projects/${encodeURIComponent(project.id)}/handovers`,
        {
          title: `Print files ${suffix}`,
          sendingTeamId,
          receivingTeamId,
          deliverables: "Synthetic e2e: print-ready files.",
          acceptanceCriteria: "Synthetic e2e: the receiving team can start without a call.",
        },
        "handover create",
        201,
      )
    ).handover;
    const handoverPath = `/api/v1/handovers/${encodeURIComponent(handover.id)}`;
    handover = (
      await postJson<HandoverCommand>(senderApi, `${handoverPath}/offer`, { expectedVersion: handover.version }, "offer 1")
    ).handover;
    handover = (
      await postJson<HandoverCommand>(
        receiverApi,
        `${handoverPath}/request-changes`,
        { expectedVersion: handover.version, reason: "Synthetic e2e: add the bleed marks." },
        "request changes",
      )
    ).handover;
    const renamed = await senderApi.patch(handoverPath, {
      headers: commandHeaders(),
      data: { expectedVersion: handover.version, title: `Print files with bleed ${suffix}` },
    });
    expect(renamed.status(), `handover rename: ${await renamed.text()}`).toBe(200);
    handover = ((await renamed.json()) as HandoverCommand).handover;
    handover = (
      await postJson<HandoverCommand>(senderApi, `${handoverPath}/offer`, { expectedVersion: handover.version }, "offer 2")
    ).handover;

    return {
      senderLead,
      receiverLead,
      project: { id: project.id, name: project.name },
      task: { id: task.id, title: task.title },
      commentId: comment.id,
      handover: { id: handover.id, title: handover.title, version: handover.version },
    };
  } finally {
    await Promise.all([owner.dispose(), senderApi.dispose(), receiverApi.dispose()]);
  }
}

/** Acknowledges the fixture handover as `receiverLead` (custody moves; `senderLead` is told). */
export async function acknowledgeFixtureHandover(fixture: CoordinationInboxFixture): Promise<void> {
  const receiverApi = await openPersonaApi(fixture.receiverLead);
  try {
    await postJson(
      receiverApi,
      `/api/v1/handovers/${encodeURIComponent(fixture.handover.id)}/acknowledge`,
      { expectedVersion: fixture.handover.version },
      "acknowledge",
    );
  } finally {
    await receiverApi.dispose();
  }
}

/** One inbox item as the e2e suites read it from `GET /api/v1/inbox`. */
export interface InboxApiItem {
  id: string;
  kind: string;
  readAt: string | null;
  resolved: boolean | null;
  actor: { id: string; name: string } | null;
  project: { id: string; name: string };
  task: { id: string; title: string } | null;
  update: { id: string } | null;
  handover: { id: string; title: string; escalatedAt: string | null } | null;
  commentId: string | null;
}

/** Every item of one tab the reader sees now, following the cursor. */
export async function allInboxItemsOf(api: APIRequestContext, tab: "action" | "updates"): Promise<InboxApiItem[]> {
  const items: InboxApiItem[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const response = await api.get(`/api/v1/inbox?tab=${tab}&limit=100${query}`);
    expect(response.status(), `inbox ${tab}`).toBe(200);
    const page = (await response.json()) as { items: InboxApiItem[]; nextCursor: string | null };
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return items;
}
