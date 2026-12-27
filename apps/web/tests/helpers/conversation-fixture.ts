import { messageHistoryResponseSchema, type MessageHistoryResponse } from "@dotteam/shared/contracts/conversations";
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { expectApiError } from "./api-envelope";
import { resetConversationTables } from "./db-conversation-reset";
import { callWorker } from "./integrations-security-fixture";

// Rooms and messages of TASK-112, written with direct SQL (synthetic data
// only), on top of the TASK-084 people: the `owner` is in no team, so every
// team channel is under oversight for them. Rooms, all created on 2026-12-01:
// a channel each for Delivery and Design, an archived Delivery channel, the
// discussions of the Shared (Delivery + Design), Design Private and closed
// Archive projects, and two direct messages that nobody may read.

export const ROOMS = Object.freeze({
  delivery: "conv-room-delivery",
  design: "conv-room-design",
  archived: "conv-room-archived",
  shared: "conv-room-shared",
  designPrivate: "conv-room-design-private",
  closed: "conv-room-closed",
  dmStaff: "conv-room-dm-staff",
  dmOwner: "conv-room-dm-owner",
});

export const messagesPath = (roomId: string, query = "") => `/api/v1/conversations/${roomId}/messages${query}`;

export interface MessageSeed {
  id: string;
  room: string;
  sequence: number;
  root?: string;
  sender?: string;
  body?: string;
  at?: string;
}

function messageInsert(seed: MessageSeed): D1PreparedStatement {
  const { id, room, sequence, root = null, sender = COORD_USERS.deliveryStaff, body = `Text of ${id}`, at = "2026-12-02T03:00:00Z" } = seed;
  return env.DB.prepare(
    `INSERT INTO message (id, conversation_id, sequence, root_message_id, sender_user_id, body, body_normalized, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, lower(?6), ?7, ?7)`,
  ).bind(id, room, sequence, root, sender, body, at);
}

export async function insertMessages(seeds: readonly MessageSeed[]): Promise<void> {
  await env.DB.batch(seeds.map(messageInsert));
}

export async function setupConversationFixture(): Promise<CoordinationApiFixture> {
  await resetConversationTables();
  return setupCoordinationApiFixture();
}

/** The seeded people, teams and empty rooms, and no audit row. */
export async function resetConversationRows({ owner }: CoordinationApiFixture): Promise<void> {
  await resetConversationTables();
  await env.DB.prepare("DELETE FROM audit_event").run();
  await resetCoordinationRows();
  await env.DB.prepare("UPDATE member SET role = 'owner', status = 'active' WHERE user_id = ?").bind(owner.userId).run();
  const at = "2026-12-01T03:00:00Z";
  const channel = (id: string, teamId: string, name: string, archivedAt: string | null = null) =>
    env.DB.prepare(
      `INSERT INTO conversation (id, kind, team_id, name, name_normalized, archived_at, archived_by_user_id, created_by_user_id, created_at, updated_at)
       VALUES (?1, 'team', ?2, ?3, lower(?3), ?4, CASE WHEN ?4 IS NULL THEN NULL ELSE ?5 END, ?5, ?6, ?6)`,
    ).bind(id, teamId, name, archivedAt, owner.userId, at);
  const discussion = (id: string, projectId: string) =>
    env.DB.prepare(
      "INSERT INTO conversation (id, kind, project_id, created_by_user_id, created_at, updated_at) VALUES (?1, 'project', ?2, ?3, ?4, ?4)",
    ).bind(id, projectId, owner.userId, at);
  const direct = (id: string, pair: [string, string]) =>
    env.DB.prepare(
      "INSERT INTO conversation (id, kind, dm_first_user_id, dm_second_user_id, created_by_user_id, created_at, updated_at) VALUES (?1, 'dm', ?2, ?3, ?2, ?4, ?4)",
    ).bind(id, ...pair.sort(), at);
  await env.DB.batch([
    channel(ROOMS.delivery, COORD_TEAMS.delivery, "Delivery channel"),
    channel(ROOMS.design, COORD_TEAMS.design, "Design channel"),
    channel(ROOMS.archived, COORD_TEAMS.delivery, "Archived channel", at),
    discussion(ROOMS.shared, COORD_PROJECTS.shared),
    discussion(ROOMS.designPrivate, COORD_PROJECTS.designPrivate),
    discussion(ROOMS.closed, COORD_PROJECTS.archive),
    direct(ROOMS.dmStaff, [COORD_USERS.deliveryStaff, COORD_USERS.opsStaff]),
    direct(ROOMS.dmOwner, [COORD_USERS.deliveryStaff, owner.userId]),
  ]);
}

/** A GET as `member`; `overrides` replace bindings of the Worker. */
export function conversationApi(
  member: CoordinationApiMember,
  path: string,
  overrides: Partial<Env> = {},
): Promise<Response> {
  return callWorker(path, { headers: { Cookie: member.cookie }, workerEnv: { ...env, ...overrides } });
}

/** One window that must be readable. */
export async function readHistory(member: CoordinationApiMember, roomId: string, query = ""): Promise<MessageHistoryResponse> {
  const response = await conversationApi(member, messagesPath(roomId, query));
  const text = await response.text();
  expect(response.status, text.slice(0, 300)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return messageHistoryResponseSchema.parse(JSON.parse(text));
}

/** The body of a neutral `404` without its request ID: two refusals are the same answer only when these are equal. */
export async function neutral404(response: Response): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { ...(await expectApiError(response, 404, "NOT_FOUND")) };
  delete body.requestId;
  return body;
}

export interface OversightRow {
  actor_id: string;
  transport: string;
  resource_type: string;
  resource_id: string;
  resource_version: number;
  payload_json: string;
  occurred_at: string;
}

export async function oversightRows(): Promise<OversightRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT actor_id, transport, resource_type, resource_id, resource_version, payload_json, occurred_at
     FROM audit_event WHERE action = 'conversation.oversight_read' ORDER BY occurred_at`,
  ).all<OversightRow>();
  return results;
}

/**
 * The real D1, and in `calls` everything the request did with it from its
 * first room statement on: `prepare`, `batch <statements>` or another method.
 */
export function watchRoomRead(): { DB: D1Database; calls: string[] } {
  const calls: string[] = [];
  const DB = new Proxy(env.DB, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const [first] = args;
        if (calls.length > 0 || (typeof first === "string" && first.includes('"conversation"'))) {
          calls.push(Array.isArray(first) ? `${String(property)} ${first.length}` : String(property));
        }
        return (value as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { DB, calls };
}

/**
 * The real D1, but `change` commits right before the first batch that reads a
 * room, which is after the session gate judged the request. `fired()` tells
 * whether it did.
 */
export function changeBeforeRoomRead(change: () => Promise<unknown>): { DB: D1Database; fired: () => boolean } {
  let pending = false;
  let done = false;
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          pending ||= query.includes('"conversation"');
          return target.prepare(query);
        };
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (pending && !done) {
            done = true;
            await change();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { DB, fired: () => done };
}
