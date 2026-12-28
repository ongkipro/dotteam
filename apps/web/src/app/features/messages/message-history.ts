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

/**
 * Sequence of the first of `unread` messages of other people: how far up the
 * reader must have looked. `-Infinity` when it is further back than the held
 * messages, `Infinity` when nobody else wrote any of them.
 */
export function unreadStart(
  reading: { items: readonly Message[]; olderCursor: string | null },
  readerId: string,
  unread: number,
): number {
  const others = reading.items.filter(({ sender }) => sender.id !== readerId);
  if (others.length < unread && reading.olderCursor !== null) return -Infinity;
  return (others.at(-unread) ?? others[0])?.sequence ?? Infinity;
}

/**
 * How far up the reader must have looked before the end counts as read. Nothing
 * does without a count (`-Infinity`). In a thread that is not followed nothing
 * is counted as unread, so the end in view is enough (`Infinity`); otherwise
 * following it later would make every reply unread that was on the screen.
 */
export function readStart(
  reading: { items: readonly Message[]; olderCursor: string | null },
  readerId: string,
  { unread, followed }: { unread: number | null; followed: boolean },
): number {
  if (unread === null) return -Infinity;
  if (!followed) return Infinity;
  return unread === 0 ? -Infinity : unreadStart(reading, readerId, unread);
}

/** What a stream shows after it moved. */
export interface StreamView {
  atEnd: boolean;
  /** Sequence of the first message whose start is in view; `Infinity` without one. */
  from: number;
  /** The screen went there by itself, at opening or to a linked message, so what lies between was not seen. */
  jumped: boolean;
}

/** How far up the reader has looked since the last jump, and whether the end is in view. */
export interface SeenPart {
  atEnd: boolean;
  from: number;
}

export function seenAfter(seen: SeenPart, { atEnd, from, jumped }: StreamView): SeenPart {
  const next = jumped ? from : Math.min(seen.from, from);
  return next === seen.from && atEnd === seen.atEnd ? seen : { atEnd, from: next };
}

/** The one rule for a room and a thread: read to the end, and no unread message passed over on the way. */
export function hasReadToEnd(seen: SeenPart, start: number): boolean {
  return seen.atEnd && start >= seen.from;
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
