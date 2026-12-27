import type { Message } from "@dotteam/shared/contracts/conversations";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CommentBodyText } from "@/components/execution/comment-body";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { useEarlierMessages, type OpenRoomReading } from "../../api/conversations";
import { formatCalendarDate } from "../../lib/format";
import { formatWibTime } from "../daily-checkin/checkin-logic";
import { groupMessages } from "./message-history";
import type { OutboxEntry } from "./message-draft";

// The messages of a room (`ui.messages`, TASK-114): one plain column, oldest
// first, in its own scroll area. It follows new messages only while the end is
// in view; otherwise a button counts them, and earlier messages load above the
// row in view without moving it.

/** This close to the end counts as being there. */
const END_TOLERANCE_PX = 48;

const OUTBOX_LABELS: Record<OutboxEntry["status"], string> = {
  sending: "Sending…",
  sent: "Sent",
  unknown: "Not confirmed",
  refused: "Not sent",
};

function Divider({ label, unread = false }: { label: string; unread?: boolean }) {
  return (
    <div
      data-slot={unread ? "unread-divider" : "day-divider"}
      className={`flex items-center gap-3 pb-2 text-sm font-medium ${unread ? "text-brand" : "text-text-secondary"}`}
    >
      <span className="shrink-0">{label}</span>
      <span aria-hidden="true" className={`h-px flex-1 ${unread ? "bg-brand" : "bg-border"}`} />
    </div>
  );
}

function senderLabel(name: string, isReader: boolean): string {
  return `${personName(name)}${isReader ? " (you)" : ""}`;
}

/** One message. TASK-190 and TASK-116 put its actions after the text. */
function MessageRow({ message, isReader, first }: { message: Message; isReader: boolean; first: boolean }) {
  const name = senderLabel(message.sender.name, isReader);
  const time = formatWibTime(message.createdAt);
  return (
    <article data-message-id={message.id} className="flex max-w-3xl min-w-0 flex-col gap-0.5 text-base md:text-sm">
      {first ? (
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span data-slot="message-sender" className="font-semibold text-foreground [overflow-wrap:anywhere]">
            {name}
          </span>
          <time dateTime={message.createdAt} className="text-sm text-text-muted tabular-nums">
            {time}
          </time>
        </p>
      ) : (
        <p className="sr-only">
          {name}, {time}
        </p>
      )}
      <CommentBodyText body={message.text} mentions={message.mentions} />
      {message.replyCount !== null && message.replyCount > 0 ? (
        <p data-slot="message-replies" className="text-sm text-text-secondary">
          {message.replyCount} {message.replyCount === 1 ? "reply" : "replies"}
        </p>
      ) : null}
    </article>
  );
}

export interface MessageStreamProps {
  reading: OpenRoomReading;
  readerId: string;
  readerName: string;
  /** First message that was unread when the room opened. */
  unreadId: string | null;
  outbox: readonly OutboxEntry[];
  canPost: boolean;
  /** Told once the opening position is known, then at every change. Keep its identity stable. */
  onAtEnd: (atEnd: boolean) => void;
}

export function MessageStream({ reading, readerId, readerName, unreadId, outbox, canPost, onAtEnd }: MessageStreamProps) {
  const { room, items, olderCursor } = reading;
  const earlier = useEarlierMessages(room.id);
  const regionRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  /** The oldest message and where it ended at the last layout. */
  const top = useRef<{ id: string; end: number } | null>(null);
  const newest = items.at(-1);
  const newestSequence = newest?.sequence ?? 0;
  const [openedAt] = useState(newestSequence);
  const [atEnd, setAtEnd] = useState(true);
  /** Newest message when the end was last in view. */
  const [seen, setSeen] = useState(newestSequence);
  const missed = atEnd ? 0 : items.filter(({ sequence, sender }) => sequence > seen && sender.id !== readerId).length;

  const endOf = useCallback((messageId: string): number | null => {
    const row = regionRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (!row) return null;
    return row.getBoundingClientRect().bottom - contentRef.current!.getBoundingClientRect().top;
  }, []);

  const toEnd = useCallback(() => {
    const region = regionRef.current!;
    region.scrollTop = region.scrollHeight;
  }, []);

  // Opening: at the first unread message, otherwise at the end.
  useLayoutEffect(() => {
    const region = regionRef.current!;
    const mark = region.querySelector("[data-slot=unread-divider]");
    if (mark === null) toEnd();
    else region.scrollTop += mark.getBoundingClientRect().top - region.getBoundingClientRect().top - 16;
    const now = region.scrollHeight - region.scrollTop - region.clientHeight < END_TOLERANCE_PX;
    following.current = now;
    setAtEnd(now);
    onAtEnd(now);
  }, [toEnd, onAtEnd]);

  const sendingKey = outbox.find(({ status }) => status === "sending")?.key;
  useLayoutEffect(() => {
    // One's own message is always shown.
    if (sendingKey !== undefined) toEnd();
  }, [sendingKey, toEnd]);

  const firstId = items[0]?.id;
  useLayoutEffect(() => {
    const region = regionRef.current!;
    const before = top.current;
    const end = before === null || before.id === firstId ? null : endOf(before.id);
    if (before !== null && end !== null) region.scrollTop += end - before.end;
    else if (following.current) toEnd();
    top.current = firstId === undefined ? null : { id: firstId, end: endOf(firstId) ?? 0 };
  }, [firstId, items, outbox, endOf, toEnd]);

  // A growing composer, a keyboard or a new width changes the layout without a new message.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (following.current) toEnd();
      if (top.current !== null) top.current.end = endOf(top.current.id) ?? top.current.end;
    });
    observer.observe(regionRef.current!);
    observer.observe(contentRef.current!);
    return () => observer.disconnect();
  }, [endOf, toEnd]);

  function follow() {
    const region = regionRef.current!;
    const now = region.scrollHeight - region.scrollTop - region.clientHeight < END_TOLERANCE_PX;
    if (now === following.current) return;
    following.current = now;
    if (!now) setSeen(newestSequence);
    setAtEnd(now);
    onAtEnd(now);
  }

  const arrived = newest !== undefined && newest.sequence > openedAt && newest.sender.id !== readerId;
  const missedText = `${missed} new ${missed === 1 ? "message" : "messages"}`;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={regionRef}
        role="region"
        aria-label={`Messages in ${room.name}`}
        tabIndex={0}
        data-slot="message-stream"
        data-at-end={atEnd}
        onScroll={follow}
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div ref={contentRef} className="flex flex-col gap-4 px-4 py-4 md:px-6">
          {olderCursor === null ? null : (
            <div className="flex flex-col items-start gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                aria-disabled={earlier.isPending}
                onClick={() => {
                  if (earlier.isPending) return;
                  earlier.mutate(olderCursor, {
                    // The button goes away with the last page.
                    onSuccess: () => {
                      requestAnimationFrame(() => {
                        if (document.activeElement === document.body) regionRef.current?.focus({ preventScroll: true });
                      });
                    },
                  });
                }}
              >
                {earlier.isPending ? "Loading…" : "Show earlier messages"}
              </Button>
              {earlier.isError ? (
                <p role="alert" className="text-sm text-danger-text">
                  Earlier messages could not be loaded. Try again.
                </p>
              ) : null}
            </div>
          )}
          {items.length === 0 && outbox.length === 0 ? (
            <p data-slot="room-empty" className="text-text-secondary">
              {canPost ? "No messages yet. Write the first one." : "No messages yet."}
            </p>
          ) : null}
          <ol aria-label="Messages" className="flex flex-col gap-4 empty:hidden">
            {groupMessages(items, unreadId).map((group) => (
              <li key={group.id} className="flex min-w-0 flex-col gap-1">
                {group.day === null ? null : <Divider label={formatCalendarDate(group.day)} />}
                {group.startsUnread ? <Divider label="New" unread /> : null}
                {group.messages.map((message, index) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    isReader={message.sender.id === readerId}
                    first={index === 0}
                  />
                ))}
              </li>
            ))}
          </ol>
          {outbox.length === 0 ? null : (
            <ul aria-label="Your latest messages" className="flex flex-col gap-3">
              {outbox.map((entry) => (
                <li
                  key={entry.key}
                  data-slot="outbox-entry"
                  data-status={entry.status}
                  className="flex max-w-3xl min-w-0 flex-col gap-0.5 text-base md:text-sm"
                >
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold text-foreground [overflow-wrap:anywhere]">
                      {senderLabel(readerName, true)}
                    </span>
                    <span
                      className={`text-sm font-medium ${entry.status === "unknown" || entry.status === "refused" ? "text-danger-text" : "text-text-secondary"}`}
                    >
                      {OUTBOX_LABELS[entry.status]}
                    </span>
                  </p>
                  <p className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{entry.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {missed > 0 ? (
        <Button
          type="button"
          data-slot="new-messages"
          className="absolute bottom-3 left-1/2 h-11 -translate-x-1/2 md:h-9"
          onClick={() => {
            toEnd();
            regionRef.current?.focus({ preventScroll: true });
          }}
        >
          <ArrowDown aria-hidden="true" />
          {missedText}
        </Button>
      ) : null}
      <p role="status" className="sr-only">
        {missed > 0 ? missedText : arrived ? `New message from ${personName(newest.sender.name)}` : ""}
      </p>
    </div>
  );
}
