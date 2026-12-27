import type { Message } from "@dotteam/shared/contracts/conversations";
import { toWibCalendarDate } from "@dotteam/shared";

// How the messages of a room are laid out (`ui.messages`, TASK-114, docs/spec/03
// "Conversation surfaces"): one column, oldest first, by day, person and minute.

/** The first message the reader has not seen: the `unread`-th last one of other people. */
export function firstUnreadId(items: readonly Message[], readerId: string, unread: number): string | null {
  if (unread <= 0) return null;
  const others = items.filter(({ sender }) => sender.id !== readerId);
  return others.at(-unread)?.id ?? others[0]?.id ?? null;
}

export interface MessageGroup {
  /** Id of its first message. */
  id: string;
  /** WIB calendar date, set on the first group of a day. */
  day: string | null;
  /** The unread part starts here. */
  startsUnread: boolean;
  messages: Message[];
}

/**
 * Messages in a row by one person in the same minute share one name and time,
 * so the time of every message stays visible. A new day and the unread mark
 * start a new group.
 */
export function groupMessages(items: readonly Message[], unreadId: string | null): MessageGroup[] {
  const groups: MessageGroup[] = [];
  let day: string | null = null;
  for (const message of items) {
    const messageDay = toWibCalendarDate(message.createdAt);
    const startsUnread = message.id === unreadId;
    const previous = groups.at(-1)?.messages[0];
    const minute = "YYYY-MM-DDTHH:MM".length;
    if (
      previous !== undefined &&
      messageDay === day &&
      !startsUnread &&
      previous.sender.id === message.sender.id &&
      previous.createdAt.slice(0, minute) === message.createdAt.slice(0, minute)
    ) {
      groups.at(-1)!.messages.push(message);
    } else {
      groups.push({ id: message.id, day: messageDay === day ? null : messageDay, startsUnread, messages: [message] });
    }
    day = messageDay;
  }
  return groups;
}
