import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ConversationDetail } from "@dotteam/shared/contracts/conversations";
import { expect, type APIRequestContext, type BrowserContext, type Page, type Response } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { E2E_STATE_PATH } from "./helpers/e2e-instance";
import {
  createInvitationUrl,
  handOffToken,
  newPersona,
  openPersonaApi,
  OWNER_PERSONA,
  signInPersona,
  syntheticClientIp,
  useSyntheticClientIp,
  userIdOf,
  type Persona,
  type PersonaRole,
} from "./helpers/session-personas";
import { addTeamMember, commandHeaders, createProject, createTeam, shortId, type FixtureTeam } from "./member-admin-fixture";

// `messages-*` fixture (TASK-114): fresh people, a team and its rooms, written
// through the Worker's own routes, so every room and message passed the real
// guard. Only four things use the local D1 directly, on rows of this fixture:
// message times (to spread a conversation over two days), a closed project, the
// hourly limit of new channels, and counts that no API shows. Everything is synthetic.

export const TABS = { width: 390, height: 844 } as const;
export const DESKTOP = { width: 1366, height: 768 } as const;
export const WIDE = { width: 1536, height: 864 } as const;
export const GATE_VIEWPORTS = [TABS, DESKTOP, WIDE] as const;
export const ROOMS_API = "/api/v1/conversations";
export const MESSAGES_PAGE = "/app/messages";

const execFileAsync = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER_BIN = path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const E2E_STATE_DIR = path.join(WEB_ROOT, E2E_STATE_PATH);

async function executeOnE2eState<Row>(sql: string): Promise<Row[]> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [WRANGLER_BIN, "d1", "execute", "DB", "--local", "--persist-to", E2E_STATE_DIR, "--json", "--command", sql],
    { cwd: WEB_ROOT },
  );
  const [result] = JSON.parse(stdout.slice(stdout.indexOf("["))) as [{ results: Row[] }];
  return result.results;
}

function sqlId(value: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new Error(`messages fixture: refusing SQL value ${value}`);
  return `'${value}'`;
}

export async function withApi<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openPersonaApi(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

/** An invited member with a readable name. */
export async function invite(owner: APIRequestContext, role: Exclude<PersonaRole, "owner">, name: string): Promise<Persona> {
  const persona = { ...newPersona(role), name };
  const acceptUrl = await createInvitationUrl(owner, { email: persona.email, role });
  const accepted = await owner.post("/api/auth/invitation/accept", {
    headers: { Origin: E2E_ORIGIN, "cf-connecting-ip": syntheticClientIp() },
    data: { token: handOffToken(acceptUrl), name, password: persona.password },
  });
  expect(accepted.status(), `acceptance of ${name}`).toBe(200);
  return persona;
}

export async function openRoom(
  api: APIRequestContext,
  data: { kind: "team"; teamId: string; name: string } | { kind: "project"; projectId: string },
): Promise<ConversationDetail> {
  const response = await api.post(ROOMS_API, { headers: commandHeaders(), data });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { conversation: ConversationDetail }).conversation;
}

export async function post(api: APIRequestContext, roomId: string, text: string, rootId?: string): Promise<string> {
  const response = await api.post(`${ROOMS_API}/${roomId}/messages`, { headers: commandHeaders(), data: { text, rootId } });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { messageId: string }).messageId;
}

/** Mentions one person in a top-level message, which reaches their Inbox. */
export async function mention(api: APIRequestContext, roomId: string, text: string, userId: string): Promise<string> {
  const response = await api.post(`${ROOMS_API}/${roomId}/messages`, {
    headers: commandHeaders(),
    data: { text, mentionUserIds: [userId] },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { messageId: string }).messageId;
}

/** A task for one person, which reaches the "Action needed" tab of their Inbox. */
export async function assignTask(owner: APIRequestContext, projectId: string, title: string, assigneeUserId: string): Promise<string> {
  const response = await owner.post(`/api/v1/projects/${projectId}/tasks`, { headers: commandHeaders(), data: { title, assigneeUserId } });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { task: { id: string } }).task.id;
}

/** Mentions one person in a comment on a task: an item of the "Updates" tab that is no message. */
export async function mentionOnTask(api: APIRequestContext, taskId: string, userId: string): Promise<void> {
  const response = await api.post(`/api/v1/tasks/${taskId}/comments`, {
    headers: commandHeaders(),
    data: { body: "Please look at the notes.", mentionUserIds: [userId] },
  });
  expect(response.status(), await response.text()).toBe(201);
}

/** Starts the hourly window for new channels of a leader over. */
export async function forgetChannelLimit(userId: string): Promise<void> {
  await executeOnE2eState(`DELETE FROM conversation_rate_limit WHERE bucket_kind = 'team_room_create' AND actor_id = ${sqlId(userId)}`);
}

/** Starts the window for new messages of a person over. */
export async function forgetSendLimit(userId: string): Promise<void> {
  await executeOnE2eState(`DELETE FROM conversation_rate_limit WHERE bucket_kind = 'message_send' AND actor_id = ${sqlId(userId)}`);
}

/** A project discussion put into the store, for the profile in which the Worker opens none. */
export async function storeDiscussion(projectId: string, creatorId: string): Promise<void> {
  await executeOnE2eState(
    `INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES ('${randomUUID()}', 'project', ${sqlId(projectId)}, ${sqlId(creatorId)})`,
  );
}

/** A message in the discussion of a project as the source of a task, for the profile in which the Worker links none. */
export async function storeTaskSource(projectId: string, creatorId: string, taskId: string): Promise<void> {
  const [roomId, messageId] = [randomUUID(), randomUUID()];
  await executeOnE2eState(
    `INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES ('${roomId}', 'project', ${sqlId(projectId)}, ${sqlId(creatorId)});
     INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized) VALUES ('${messageId}', '${roomId}', 1, ${sqlId(creatorId)}, 'An old message.', 'an old message.');
     INSERT INTO message_task_source (task_id, message_id) VALUES (${sqlId(taskId)}, '${messageId}')`,
  );
}

export interface StoredTask {
  id: string;
  title: string;
  description: string;
  project_id: string;
}

/** The tasks made from a message, straight from the store. */
export function storedTasksOf(messageId: string): Promise<StoredTask[]> {
  return executeOnE2eState<StoredTask>(
    `SELECT task.id, task.title, task.description, task.project_id FROM message_task_source INNER JOIN task ON task.id = message_task_source.task_id WHERE message_task_source.message_id = ${sqlId(messageId)} ORDER BY task.created_at, task.id`,
  );
}

/** How many tasks a project has. */
export async function taskCount(projectId: string): Promise<number> {
  const [row] = await executeOnE2eState<{ tasks: number }>(`SELECT COUNT(*) AS tasks FROM task WHERE project_id = ${sqlId(projectId)}`);
  return row!.tasks;
}

/** Who saved a message. */
export async function storedSavers(messageId: string): Promise<string[]> {
  const rows = await executeOnE2eState<{ actor_id: string }>(`SELECT actor_id FROM message_save WHERE message_id = ${sqlId(messageId)}`);
  return rows.map(({ actor_id }) => actor_id);
}

/** Spreads the saves of a person over time, in the order given, the last one the latest. */
export async function orderSaves(actorId: string, messageIds: readonly string[]): Promise<void> {
  const cases = messageIds.map((id, index) => `WHEN ${sqlId(id)} THEN '-${messageIds.length - index} minutes'`).join(" ");
  await executeOnE2eState(
    `UPDATE message_save SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', CASE message_id ${cases} END) WHERE actor_id = ${sqlId(actorId)} AND message_id IN (${messageIds.map(sqlId).join(", ")})`,
  );
}

/** Closes a project, straight in the store. */
export async function closeProject(projectId: string): Promise<void> {
  await executeOnE2eState(`UPDATE project SET lifecycle = 'canceled' WHERE id = ${sqlId(projectId)}`);
}

/** Bodies of a room in order, straight from the store. */
export async function storedTexts(roomId: string): Promise<string[]> {
  const rows = await executeOnE2eState<{ body: string }>(
    `SELECT body FROM message WHERE conversation_id = ${sqlId(roomId)} ORDER BY sequence`,
  );
  return rows.map(({ body }) => body);
}

/** Recorded oversight reads of the given rooms. */
export async function oversightReads(roomIds: readonly string[]): Promise<number> {
  const [row] = await executeOnE2eState<{ reads: number }>(
    `SELECT COUNT(*) AS reads FROM audit_event WHERE action = 'conversation.oversight_read' AND resource_id IN (${roomIds.map(sqlId).join(", ")})`,
  );
  return row!.reads;
}

/** Spreads the messages of a room back in time, `minutes` apart, the newest `minutes` ago. */
async function spreadTimes(roomId: string, minutes: number): Promise<void> {
  const room = sqlId(roomId);
  await executeOnE2eState(
    `UPDATE message SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-' || (${minutes} * (1 + (SELECT MAX(newest.sequence) FROM message AS newest WHERE newest.conversation_id = ${room}) - sequence)) || ' minutes') WHERE conversation_id = ${room}`,
  );
}

export const LONG_CHANNEL_NAME = `Campaign planning for the quarterly regional rollout ${"Verylongunbrokenchannelword".repeat(2)}`;
export const HISTORY_LENGTH = 45;

export interface MessagesFixture {
  team: FixtureTeam;
  director: Persona;
  directorId: string;
  staff: Persona;
  staffId: string;
  /** A second Staff member who writes from another place. */
  colleague: Persona;
  colleagueId: string;
  /** Another team of the Staff member, whose leader opens the rooms of the unread tests: a leader opens at most 10 an hour. */
  news: { team: FixtureTeam; lead: Persona };
  /** 45 messages over more than one day, one with replies. */
  review: { id: string; name: string };
  handoff: { id: string; name: string };
  long: { id: string; name: string };
  archived: { id: string; name: string };
  project: { id: string; name: string; roomId: string };
  closedProject: { id: string; name: string; roomId: string };
}

const LINES = [
  "The new header is ready for review. Please look at the spacing on small screens.",
  "Checked on a small phone. The title wraps to two lines, which is fine.",
  "Can we keep the old icon until the client answers?",
  "Yes. I will ask on Monday and write the answer here.",
  "The export is in the project files.",
];

export async function createMessagesFixture(): Promise<MessagesFixture> {
  const suffix = shortId();
  return withApi(OWNER_PERSONA, async (owner) => {
    const director = await invite(owner, "director", "Dewi Director");
    const staff = await invite(owner, "staff", "Sari Staff");
    const colleague = await invite(owner, "staff", "Bima Builder");
    const [directorId, staffId, colleagueId] = await Promise.all(
      [director, staff, colleague].map((persona) => withApi(persona, userIdOf)),
    );
    let team = await createTeam(owner, `Design ${suffix}`);
    for (const userId of [directorId!, staffId!, colleagueId!]) team = await addTeamMember(owner, team, userId);
    const lead = await invite(owner, "director", "Nadia News");
    let newsTeam = await createTeam(owner, `News ${suffix}`);
    for (const userId of [await withApi(lead, userIdOf), staffId!]) newsTeam = await addTeamMember(owner, newsTeam, userId);
    const project = await createProject(owner, { name: `Website refresh ${suffix}`, teamIds: [team.id], ownerUserId: directorId! });
    const closed = await createProject(owner, { name: `Old campaign ${suffix}`, teamIds: [team.id], ownerUserId: directorId! });

    return withApi(director, (directorApi) =>
      withApi(staff, (staffApi) =>
        withApi(colleague, async (colleagueApi) => {
          const channel = (name: string) => openRoom(directorApi, { kind: "team", teamId: team.id, name });
          const archived = await channel("Old brand");
          await post(staffApi, archived.id, "The last file is archived.");
          const archiving = await directorApi.post(`${ROOMS_API}/${archived.id}/archive`, {
            headers: commandHeaders(),
            data: { expectedVersion: archived.version },
          });
          expect(archiving.status()).toBe(200);
          const closedRoom = await openRoom(directorApi, { kind: "project", projectId: closed.id });
          await post(directorApi, closedRoom.id, "We stop here. Thank you all.");
          await closeProject(closed.id);
          const projectRoom = await openRoom(directorApi, { kind: "project", projectId: project.id });
          await post(colleagueApi, projectRoom.id, "The first draft of the home page is online.");
          const long = await channel(LONG_CHANNEL_NAME);
          await post(colleagueApi, long.id, `A link without a break: https://example.test/${"segment".repeat(40)}`);
          const handoff = await channel("Handoff");
          await post(directorApi, handoff.id, "Write here what the next person needs to know.");

          const review = await channel("Design review");
          const writers = [directorApi, staffApi, colleagueApi];
          let root = "";
          for (let index = 0; index < HISTORY_LENGTH; index += 1) {
            // Runs of two by one person, so names repeat as in a real talk.
            const writer = writers[Math.floor(index / 2) % writers.length]!;
            root = await post(writer, review.id, `${LINES[index % LINES.length]!} (${index + 1})`);
          }
          await post(staffApi, review.id, "Looks good to me.", root);
          await post(directorApi, review.id, "Approved.", root);
          await spreadTimes(review.id, 35);
          for (const room of [archived, closedRoom, projectRoom, long, handoff]) await spreadTimes(room.id, 60);
          const ref = ({ id, name }: ConversationDetail) => ({ id, name });
          return {
            team,
            director,
            directorId: directorId!,
            staff,
            staffId: staffId!,
            colleague,
            colleagueId: colleagueId!,
            news: { team: newsTeam, lead },
            review: ref(review),
            handoff: ref(handoff),
            long: ref(long),
            archived: ref(archived),
            project: { id: project.id, name: project.name, roomId: projectRoom.id },
            closedProject: { id: closed.id, name: closed.name, roomId: closedRoom.id },
          };
        }),
      ),
    );
  });
}

/** Removes a person from the team, as an administrator does in Settings. */
export async function removeFromTeam(team: FixtureTeam, userId: string): Promise<FixtureTeam> {
  return withApi(OWNER_PERSONA, async (owner) => {
    const response = await owner.delete(`/api/v1/teams/${team.id}/members/${userId}`, {
      headers: commandHeaders(),
      data: { expectedVersion: team.version },
    });
    expect(response.status(), await response.text()).toBe(200);
    return ((await response.json()) as { team: FixtureTeam }).team;
  });
}

export async function signIn(context: BrowserContext, persona: Persona): Promise<void> {
  await useSyntheticClientIp(context);
  await signInPersona(context, persona);
}

/** An error answer in the exact envelope of `worker/api-error.ts`. */
export function errorEnvelope(status: number, error: string, more: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return {
    status,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ ok: false, error, message: "Refused.", requestId: randomUUID(), ...more }),
  };
}

/** Coming back to the page: the client refreshes what it shows. */
export async function comeBack(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

export function capabilitiesAnswer(page: Page): Promise<Response> {
  return page.waitForResponse((response) => new URL(response.url()).pathname === `${ROOMS_API}/capabilities`);
}

/** Waits until the page has the whole answer and has painted what it made of it. */
export async function shown(page: Page, answer: Promise<Response>): Promise<Response> {
  const response = await answer;
  await response.finished();
  await page.evaluate(
    () => new Promise<void>((resolve) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())), 0)),
  );
  return response;
}

/** The network goes and comes back, and the page notices both. */
export async function reconnect(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await page.context().setOffline(false);
}

/** Does something that makes the page read the room list again, and waits until it shows the answer. */
export async function untilListRead(page: Page, cause: () => Promise<unknown>): Promise<void> {
  const answer = page.waitForResponse((response) => new URL(response.url()).pathname === ROOMS_API);
  await cause();
  await shown(page, answer);
}

/** A person's progress in a room, so far that `unread` messages of other people come after it. */
export async function readUntil(persona: Persona, personId: string, roomId: string, unread: number): Promise<void> {
  await withApi(persona, async (api) => {
    const history = await api.get(`${ROOMS_API}/${roomId}/messages?limit=50`);
    const { items } = (await history.json()) as { items: { id: string; sender: { id: string } }[] };
    const others = items.filter(({ sender }) => sender.id !== personId);
    const messageId = others[others.length - 1 - unread]!.id;
    const response = await api.post(`${ROOMS_API}/${roomId}/read`, { headers: { Origin: E2E_ORIGIN }, data: { messageId } });
    expect(response.status(), await response.text()).toBe(200);
  });
}

/** Records `METHOD path` of every request below `/api/v1`. */
export function recordApi(page: Page): string[] {
  const calls: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/v1/")) calls.push(`${request.method()} ${pathname}`);
  });
  return calls;
}
