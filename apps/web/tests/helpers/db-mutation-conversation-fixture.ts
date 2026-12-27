import { CONVERSATION_RATE_LIMITS, type ConversationRateBucket } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import type { GuardedChildStatement } from "../../src/db/guarded-columns";
import type { GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import type { GuardedCreateCommand, GuardedMutationCommand, GuardedMutationResult, PreparedGuardedMutation } from "../../src/lib/guarded-mutation";
import { resetConversationTables } from "./db-conversation-reset";
import { EXEC_PROJECTS, EXEC_TEAMS, EXEC_USERS, seedExecutionFixture } from "./db-mutation-execution-fixture";

// Synthetic TASK-188 rooms for the guarded-mutation tests, on top of the
// TASK-057 execution fixture: channels of team X (Director, Staff, reviewer,
// teammate and a suspended Staff) and team Y (CTO), the discussion of project
// P (team X), and a `dm` row that no guarded write could create. Each room has
// a root message; the channel of team X also has a reply.

export const ROOMS = Object.freeze({ x: "room-x", y: "room-y", p: "room-p", dm: "room-dm" });
export const ROOTS = Object.freeze({ x: "root-x", y: "root-y", p: "root-p", dm: "root-dm" });
export const REPLY_X = "reply-x";
export const BODY = "Synthetic confidential body";

export async function run(sql: string, ...params: unknown[]): Promise<void> {
  await env.DB.prepare(sql).bind(...params).run();
}

export async function insertMessage(
  id: string,
  roomId: string,
  sequence: number,
  options: { rootId?: string; senderId?: string } = {},
): Promise<void> {
  await run(
    `INSERT INTO message (id, conversation_id, sequence, root_message_id, sender_user_id, body, body_normalized)
     VALUES (?, ?, ?, ?, ?, 'Seed', 'seed')`,
    id,
    roomId,
    sequence,
    options.rootId ?? null,
    options.senderId ?? EXEC_USERS.director,
  );
}

export async function seedConversationFixture(): Promise<void> {
  await resetConversationTables();
  await seedExecutionFixture();
  const { director, staff, cto, owner } = EXEC_USERS;
  const channel = "INSERT INTO conversation (id, kind, team_id, name, name_normalized, created_by_user_id) VALUES (?, 'team', ?, 'General', 'general', ?)";
  await run(channel, ROOMS.x, EXEC_TEAMS.x, director);
  await run(channel, ROOMS.y, EXEC_TEAMS.y, cto);
  await run("INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES (?, 'project', ?, ?)", ROOMS.p, EXEC_PROJECTS.p, owner);
  await run(
    "INSERT INTO conversation (id, kind, dm_first_user_id, dm_second_user_id, created_by_user_id) VALUES (?, 'dm', ?, ?, ?)",
    ROOMS.dm,
    director,
    staff,
    director,
  );
  for (const key of ["x", "y", "p", "dm"] as const) {
    await insertMessage(ROOTS[key], ROOMS[key], 1);
  }
  await insertMessage(REPLY_X, ROOMS.x, 2, { rootId: ROOTS.x, senderId: EXEC_USERS.teammate });
}

type MessageCreate = GuardedCreateCommand<"message">;

export interface SendOptions {
  roomId?: string;
  rootId?: string;
  mentions?: readonly string[];
  body?: string;
  key?: string;
  rootConditions?: readonly GuardedRootCondition[];
  children?: readonly GuardedChildStatement<"message">[];
}

export const SET_CHILDREN = (["conversation_rate_limit", "notification", "thread_subscription"] as const).map(
  (table) => ({ kind: "set", table }) as const,
);

/** A send as the message service will call it, with every condition and child. */
export function sendCommand(actorId: string, options: SendOptions = {}): MessageCreate {
  const { roomId = ROOMS.x, rootId, mentions = [], body = BODY, key = crypto.randomUUID() } = options;
  return {
    actorId,
    transport: "web",
    idempotencyKey: key,
    operation: "message.synthetic_sent",
    resourceTable: "message",
    values: { conversation_id: roomId, root_message_id: rootId ?? null, body, body_normalized: body.toLowerCase() },
    rootConditions: options.rootConditions ?? [
      { kind: "conversation_readable" },
      { kind: "conversation_member" },
      { kind: "conversation_writable" },
      { kind: "message_reply_root" },
      ...(mentions.length === 0 ? [] : [{ kind: "mentioned_users_in_conversation", userIds: mentions } as const]),
      { kind: "conversation_rate_open" },
    ],
    children: options.children ?? [
      ...SET_CHILDREN,
      ...mentions.map((userId) => ({ kind: "insert", table: "message_mention", values: { user_id: userId } }) as const),
    ],
  };
}

const openCommand = (actorId: string) =>
  ({ actorId, transport: "web", idempotencyKey: crypto.randomUUID(), operation: "conversation.synthetic_opened", resourceTable: "conversation" }) as const;

export function channelCommand(actorId: string, teamId: string, name: string): GuardedCreateCommand<"conversation"> {
  return {
    ...openCommand(actorId),
    values: { kind: "team", team_id: teamId, name, name_normalized: name.toLowerCase() },
    rootConditions: [
      { kind: "conversation_team_administrable" },
      { kind: "conversation_team_exists" },
      { kind: "conversation_rate_open" },
    ],
    children: [{ kind: "set", table: "conversation_rate_limit" }],
  };
}

export function discussionCommand(actorId: string, projectId: string): GuardedCreateCommand<"conversation"> {
  return {
    ...openCommand(actorId),
    values: { kind: "project", project_id: projectId },
    rootConditions: [
      { kind: "conversation_project_visible" },
      { kind: "conversation_project_leader" },
      { kind: "conversation_project_open" },
    ],
  };
}

/** Renames the channel of team X. */
export function renameCommand(
  actorId: string,
  options: Partial<Pick<GuardedMutationCommand<"conversation">, "expectedVersion" | "rootConditions">> = {},
): GuardedMutationCommand<"conversation"> {
  return {
    actorId,
    transport: "web",
    idempotencyKey: crypto.randomUUID(),
    operation: "conversation.synthetic_renamed",
    resourceTable: "conversation",
    resourceId: ROOMS.x,
    expectedVersion: 1,
    changes: { name: "Renamed", name_normalized: "renamed" },
    rootConditions: [
      { kind: "conversation_readable" },
      { kind: "conversation_administrable" },
      { kind: "conversation_writable" },
    ],
    ...options,
  };
}

export function ready(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") {
    throw new Error(`expected ready, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

export function idOf(result: GuardedMutationResult): string {
  if (!result.ok) {
    throw new Error(`expected success, got ${JSON.stringify(result)}`);
  }
  return result.result.resourceId;
}

export const failed = (condition: string) => ({ ok: false, code: "PRECONDITION_FAILED", condition });

/** Every row of every table, to prove that a refusal changed nothing anywhere. */
export async function snapshotDatabase(): Promise<Record<string, unknown[]>> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name",
  ).all<{ name: string }>();
  const rows = await env.DB.batch(tables.map(({ name }) => env.DB.prepare(`SELECT * FROM "${name}" ORDER BY rowid`)));
  return Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]?.results ?? []]));
}

/** Fills the actor's current window of `bucket`, and the next one in case the clock passes its end during the test. */
export async function fillRateWindow(bucket: ConversationRateBucket, actorId: string, scopeId: string): Promise<void> {
  const { max, windowSeconds } = CONVERSATION_RATE_LIMITS[bucket];
  const start = `(unixepoch('now') / ${windowSeconds} + n.value) * ${windowSeconds}`;
  await run(
    `INSERT INTO conversation_rate_limit (bucket_kind, actor_id, scope_id, window_start, request_count, expires_at)
     SELECT ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', ${start}, 'unixepoch'), ?,
       strftime('%Y-%m-%dT%H:%M:%SZ', ${start} + ${windowSeconds}, 'unixepoch') FROM json_each('[0,1]') AS n`,
    bucket,
    actorId,
    scopeId,
    max,
  );
}

/** Repeats a restartable `attempt` until the database clock stayed inside one fixed window throughout. */
export async function withinOneWindow<T>(bucket: ConversationRateBucket, attempt: () => Promise<T>): Promise<T> {
  const windowNow = () =>
    env.DB.prepare(`SELECT unixepoch('now') / ${CONVERSATION_RATE_LIMITS[bucket].windowSeconds} AS n`).first<number>("n");
  for (;;) {
    const before = await windowNow();
    const result = await attempt();
    if ((await windowNow()) === before) {
      return result;
    }
  }
}
