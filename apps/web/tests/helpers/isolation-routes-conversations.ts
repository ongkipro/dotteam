import { env } from "cloudflare:workers";
import { COORD_PROJECTS } from "./coordination-fixture";
import type { IsolationTargets } from "./isolation-fixture";
import { V1, enc, route, version, type IsolationRoute } from "./isolation-routes-core";

// `worker/conversations.ts` (`conversationsApi`, TASK-112, TASK-194, TASK-189, TASK-113, TASK-115). The room of a
// target is the discussion of its project, so its readers are the project's.
// Only the suites that call `seedIsolationRooms()` have the rooms; without
// them each id is absent. Team channels, threads and oversight are in
// `conversation-api*.test.ts`, the room commands in `conversation-rooms*.test.ts`, sending in
// `conversation-send*.test.ts`, progress and follow in `conversation-inbox*.test.ts`,
// saves in `message-task-bridge*.test.ts`.

/** The one message in the discussion of the target's project. */
export const messageOf = ({ projectId }: Pick<IsolationTargets, "projectId">) => `iso-message-${projectId}`;
const roomOf = ({ projectId }: Pick<IsolationTargets, "projectId">) => `iso-room-${projectId}`;

export const CONVERSATIONS_ISOLATION_ROUTES: readonly IsolationRoute[] = [
  route("GET", `${V1}/conversations/capabilities`, "collection", () => `${V1}/conversations/capabilities`),
  route("GET", `${V1}/conversations`, "collection", () => `${V1}/conversations`),
  // Opening names its project in the body.
  route("POST", `${V1}/conversations`, "write", () => `${V1}/conversations`, (t) => ({ kind: "project", projectId: t.projectId })),
  route("GET", `${V1}/conversations/:conversationId`, "detail", (t) => `${V1}/conversations/${enc(roomOf(t))}`),
  route("PATCH", `${V1}/conversations/:conversationId`, "write", (t) => `${V1}/conversations/${enc(roomOf(t))}`, () => ({ name: "Isolation channel", ...version() })),
  route("POST", `${V1}/conversations/:conversationId/archive`, "write", (t) => `${V1}/conversations/${enc(roomOf(t))}/archive`, version),
  route("GET", `${V1}/conversations/:conversationId/messages`, "detail", (t) => `${V1}/conversations/${enc(roomOf(t))}/messages`),
  route("POST", `${V1}/conversations/:conversationId/messages`, "write", (t) => `${V1}/conversations/${enc(roomOf(t))}/messages`, () => ({ text: "Isolation message" })),
  route("POST", `${V1}/conversations/:conversationId/read`, "write", (t) => `${V1}/conversations/${enc(roomOf(t))}/read`, (t) => ({ messageId: messageOf(t) })),
  route("POST", `${V1}/messages/:rootId/read`, "write", (t) => `${V1}/messages/${enc(messageOf(t))}/read`, (t) => ({ messageId: messageOf(t) })),
  route("POST", `${V1}/messages/:rootId/subscription`, "write", (t) => `${V1}/messages/${enc(messageOf(t))}/subscription`, () => ({ choice: "follow", expectedVersion: 0 })),
  route("GET", `${V1}/messages/saved`, "collection", () => `${V1}/messages/saved`),
  route("PUT", `${V1}/messages/:messageId/save`, "write", (t) => `${V1}/messages/${enc(messageOf(t))}/save`, () => ({})),
  // No refusal to compare: it succeeds for a hidden and an absent message alike (`message-task-bridge-links.test.ts`).
  route("DELETE", `${V1}/messages/:messageId/save`, "collection", (t) => `${V1}/messages/${enc(messageOf(t))}/save`, () => ({})),
];

/** The discussions of the Shared and the Design Private project, one message in each. */
export async function seedIsolationRooms(ownerUserId: string): Promise<void> {
  await env.DB.batch(
    [COORD_PROJECTS.shared, COORD_PROJECTS.designPrivate].flatMap((projectId) => [
      env.DB.prepare("INSERT INTO conversation (id, kind, project_id, created_by_user_id) VALUES (?, 'project', ?, ?)").bind(
        roomOf({ projectId }),
        projectId,
        ownerUserId,
      ),
      env.DB.prepare(
        `INSERT INTO message (id, conversation_id, sequence, sender_user_id, body, body_normalized)
         VALUES (?, ?, 1, ?, 'Isolation message', 'isolation message')`,
      ).bind(messageOf({ projectId }), roomOf({ projectId }), ownerUserId),
    ]),
  );
}
