import { CONVERSATION_ID_MAX_LENGTH, type ConversationDetail } from "@dotteam/shared/contracts/conversations";

// The search part of the Messages URLs (`ui.message-thread`, TASK-190): the
// open thread, a linked message, the way back and the Unread filter. The router
// keeps keys that its validation dropped, so a screen reads the search through
// these functions and never as it stands in the address.

/** The tabs a project discussion can be opened from, by the path segment of the tab. */
export const PROJECT_RETURN_TABS = {
  "": { from: "project-overview", label: "Overview", to: "/app/projects/$projectId" },
  tasks: { from: "project-tasks", label: "Tasks", to: "/app/projects/$projectId/tasks" },
  updates: { from: "project-updates", label: "Updates", to: "/app/projects/$projectId/updates" },
  timeline: { from: "project-timeline", label: "Timeline", to: "/app/projects/$projectId/timeline" },
  handovers: { from: "project-handovers", label: "Handovers", to: "/app/projects/$projectId/handovers" },
  client: { from: "project-client", label: "Client", to: "/app/projects/$projectId/client" },
} as const;
type ProjectReturnTab = (typeof PROJECT_RETURN_TABS)[keyof typeof PROJECT_RETURN_TABS];

/** Where a room was opened from: a name out of this list, never an address. */
export type MessagesOrigin = "inbox" | "inbox-messages" | "saved" | ProjectReturnTab["from"];

const PROJECT_TABS_BY_ORIGIN = new Map<string, ProjectReturnTab>(
  Object.values(PROJECT_RETURN_TABS).map((tab) => [tab.from, tab]),
);

/** The name of an origin; anything else, an address above all, is none. */
export function messagesOriginOf(value: unknown): MessagesOrigin | undefined {
  if (value === "inbox" || value === "inbox-messages" || value === "saved") return value;
  return typeof value === "string" ? PROJECT_TABS_BY_ORIGIN.get(value)?.from : undefined;
}

/** An id that the server would look up; anything else names nothing. */
export function idOf(value: unknown): string | undefined {
  return typeof value === "string" && /\S/.test(value) && value.length <= CONVERSATION_ID_MAX_LENGTH ? value : undefined;
}

/** `/app/messages`: `unread` leaves only rooms with something new in the list. */
export interface RoomListSearch {
  unread?: true;
}

export function roomListSearchOf(search: { unread?: unknown }): RoomListSearch {
  return search.unread === true ? { unread: true } : {};
}

/** `/app/messages/$conversationId`: `at` is a message of the thread, or without one of the room. */
export interface RoomSearch {
  thread?: string;
  at?: string;
  from?: MessagesOrigin;
}

export function roomSearchOf(search: { thread?: unknown; at?: unknown; from?: unknown }): RoomSearch {
  const thread = idOf(search.thread);
  const at = idOf(search.at);
  const from = messagesOriginOf(search.from);
  return { ...(thread && { thread }), ...(at && { at }), ...(from && { from }) };
}

export type ReturnTarget =
  | { kind: "inbox"; onlyMessages: boolean }
  | { kind: "saved" }
  | { kind: "project"; projectId: string; tab: ProjectReturnTab };

/** The way back of an open room. A project comes from the room itself; without one there is only the room list. */
export function returnTargetOf(from: MessagesOrigin | undefined, room: ConversationDetail | undefined): ReturnTarget | null {
  if (from === undefined) return null;
  if (from === "inbox" || from === "inbox-messages") return { kind: "inbox", onlyMessages: from === "inbox-messages" };
  if (from === "saved") return { kind: "saved" };
  const tab = PROJECT_TABS_BY_ORIGIN.get(from);
  return tab === undefined || room?.kind !== "project" ? null : { kind: "project", projectId: room.project.id, tab };
}

/** `/app/projects/$projectId/updates` opened by Record decision: the message to return to, never its text. */
export interface DecisionSearch {
  discussion?: string;
  message?: string;
  thread?: string;
  from?: MessagesOrigin;
}

/** Empty unless both the room and the message are named. */
export function decisionSearchOf(search: { discussion?: unknown; message?: unknown; thread?: unknown; from?: unknown }): DecisionSearch {
  const discussion = idOf(search.discussion);
  const message = idOf(search.message);
  if (discussion === undefined || message === undefined) return {};
  const { thread, from } = roomSearchOf(search);
  return { discussion, message, ...(thread && { thread }), ...(from && { from }) };
}
