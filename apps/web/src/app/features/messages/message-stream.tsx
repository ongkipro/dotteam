import type { Message } from "@dotteam/shared/contracts/conversations";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CommentBodyText } from "@/components/execution/comment-body";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useEarlierMessages } from "../../api/conversations";
import { formatCalendarDate } from "../../lib/format";
import { formatWibTime } from "../daily-checkin/checkin-logic";
import { MessageActions, MessageMarks, RepliesLink, type MessagePlace } from "./message-actions";
import { groupMessages, type StreamView } from "./message-history";
import type { OutboxEntry } from "./message-draft";

// The messages of a room (`ui.messages`, TASK-114) or the replies of a thread
// (`ui.message-thread`, TASK-190): one plain column, oldest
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

/** One message with its actions. `anchored` marks the one a link led to; the root of the open thread is marked the same way. */
export function MessageRow({
  message,
  isReader,
  first,
  place,
  anchored,
}: {
  message: Message;
  isReader: boolean;
  first: boolean;
  place: MessagePlace;
  anchored: boolean;
}) {
  const name = senderLabel(message.sender.name, isReader);
  const time = formatWibTime(message.createdAt);
  const marked = anchored || (place.rootId === undefined && place.openThread === message.id);
  return (
    <article
      data-message-id={message.id}
      data-sequence={message.sequence}
      aria-current={marked ? "true" : undefined}
      tabIndex={anchored ? -1 : undefined}
      className={cn(
        "group/message flex max-w-3xl min-w-0 items-start gap-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm",
        // Its padding takes no room, so nothing moves with the mark. The bar and the focus ring never show together.
        marked &&
          "relative -mx-2 -my-1 rounded-md bg-soft-indigo px-2 py-1 before:absolute before:inset-y-1 before:start-0 before:w-0.5 before:rounded-full before:bg-brand focus-visible:ring-inset focus-visible:before:hidden",
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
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
        <MessageMarks message={message} place={place} />
        <RepliesLink message={message} place={place} />
      </div>
      <MessageActions message={message} sender={name} place={place} />
    </article>
  );
}

/**
 * Sequences of the first row whose start is in view, of the last one, and of
 * the one above the first; the root of a thread is not among them.
 */
function rowsInView(region: HTMLElement): { above: number; from: number; to: number } {
  const { top, bottom } = region.getBoundingClientRect();
  const rows = region.querySelectorAll<HTMLElement>("ol [data-sequence]");
  // They stand in order, so halving finds a place with a few measurements.
  const firstFrom = (edge: number) => {
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rows[middle]!.getBoundingClientRect().top >= edge) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const first = firstFrom(top - 1);
  const last = firstFrom(bottom) - 1;
  const sequenceAt = (index: number, none: number) => (rows[index] === undefined ? none : Number(rows[index].dataset.sequence));
  return {
    above: sequenceAt(first - 1, -Infinity),
    from: first <= last ? sequenceAt(first, Infinity) : Infinity,
    to: sequenceAt(last, -Infinity),
  };
}

export interface MessageStreamProps {
  reading: { items: readonly Message[]; olderCursor: string | null };
  place: MessagePlace;
  /** Names the scroll area. */
  label: string;
  listLabel: string;
  /** Stands above the messages: the root of a thread. */
  lead?: ReactNode;
  /** Shown in a room without messages. */
  emptyText?: string;
  readerId: string;
  readerName: string;
  /** First message that was unread when the room opened; a line stands before it. */
  unreadId: string | null;
  /** Where to open without such a line. */
  openAtId?: string | null;
  /** The message a link led to, once it is in `reading` or `lead`: it comes into view and gets the focus. */
  anchorId?: string;
  outbox: readonly OutboxEntry[];
  /** Told at opening, then whenever the view or the messages moved. Keep its identity stable. */
  onView: (view: StreamView) => void;
}

export function MessageStream(props: MessageStreamProps) {
  const { reading, place, readerId, readerName, unreadId, openAtId, anchorId, outbox, onView } = props;
  const { items, olderCursor } = reading;
  const earlier = useEarlierMessages(place.conversationId, place.rootId);
  const regionRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  /** Sequence of the lowest message that was in view when the view was last looked at. */
  const lowest = useRef(-Infinity);
  /** The oldest message and where it ended at the last layout. */
  const top = useRef<{ id: string; end: number } | null>(null);
  const newest = items.at(-1);
  const newestSequence = newest?.sequence ?? 0;
  const [openedAt] = useState(newestSequence);
  const [atEnd, setAtEnd] = useState(true);
  /** Newest message when the end was last in view. */
  const [seen, setSeen] = useState(newestSequence);
  if (atEnd && seen !== newestSequence) setSeen(newestSequence);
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

  /** Says what is in view now, and follows new messages when that is the end. */
  const look = useCallback(
    (jumped: boolean) => {
      const region = regionRef.current!;
      const now = region.scrollHeight - region.scrollTop - region.clientHeight < END_TOLERANCE_PX;
      // Following would take the last bit before the first paint, so what counts is the view after it.
      if (jumped && now) toEnd();
      following.current = now;
      setAtEnd(now);
      const { from, to } = rowsInView(region);
      lowest.current = to;
      onView({ atEnd: now, from, jumped });
    },
    [toEnd, onView],
  );

  /**
   * Goes to the end for the person. Messages that never came into view on the
   * way are passed over, as by a link. New rows stand in the layout before they
   * were ever painted, so the view before them counts, not a measurement now.
   */
  const showEnd = useCallback(() => {
    toEnd();
    look(rowsInView(regionRef.current!).above > lowest.current);
  }, [toEnd, look]);

  // Opening: at the first unread message, otherwise at the end.
  const [openAt] = useState(openAtId);
  useLayoutEffect(() => {
    const region = regionRef.current!;
    const mark =
      region.querySelector("[data-slot=unread-divider]") ??
      (openAt ? region.querySelector(`[data-message-id="${CSS.escape(openAt)}"]`) : null);
    if (mark === null) toEnd();
    else region.scrollTop += mark.getBoundingClientRect().top - region.getBoundingClientRect().top - 16;
    look(true);
  }, [toEnd, look, openAt]);

  // The button for earlier messages goes away with the last page, and the focus with it.
  const askedEarlier = useRef(false);
  useEffect(() => {
    if (olderCursor !== null || !askedEarlier.current) return;
    askedEarlier.current = false;
    if (document.activeElement === document.body) regionRef.current!.focus({ preventScroll: true });
  }, [olderCursor]);

  const sendingKey = outbox.find(({ status }) => status === "sending")?.key;
  useLayoutEffect(() => {
    // One's own message is always shown.
    if (sendingKey !== undefined) showEnd();
  }, [sendingKey, showEnd]);

  const firstId = items[0]?.id;
  useLayoutEffect(() => {
    const region = regionRef.current!;
    const before = top.current;
    const end = before === null || before.id === firstId ? null : endOf(before.id);
    if (before !== null && end !== null) region.scrollTop += end - before.end;
    else if (following.current) showEnd();
    top.current = firstId === undefined ? null : { id: firstId, end: endOf(firstId) ?? 0 };
    // Without this a message that needs no scrolling would never count as seen.
    look(false);
  }, [firstId, items, outbox, endOf, showEnd, look]);

  // A growing composer, a keyboard or a new width changes the layout without a new message.
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (following.current) toEnd();
      if (top.current !== null) top.current.end = endOf(top.current.id) ?? top.current.end;
      look(false);
    });
    observer.observe(regionRef.current!);
    observer.observe(contentRef.current!);
    return () => observer.disconnect();
  }, [endOf, toEnd, look]);

  // Last, so that it wins over the opening position. Once for each link: the
  // room keeps its place when a thread that was opened over it closes.
  const reached = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (anchorId === undefined || reached.current === anchorId) return;
    const region = regionRef.current!;
    const row = region.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchorId)}"]`);
    if (row === null) return;
    reached.current = anchorId;
    region.scrollTop += row.getBoundingClientRect().top - region.getBoundingClientRect().top - region.clientHeight / 4;
    row.focus({ preventScroll: true });
    look(true);
  }, [anchorId, look]);

  const arrived = newest !== undefined && newest.sequence > openedAt && newest.sender.id !== readerId;
  const missedText = `${missed} new ${missed === 1 ? "message" : "messages"}`;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={regionRef}
        role="region"
        aria-label={props.label}
        tabIndex={0}
        data-slot="message-stream"
        data-at-end={atEnd}
        onScroll={() => look(false)}
        // `relative`: the hidden texts of the rows (`sr-only`, absolute) belong to the scroller, so they never lengthen the page.
        className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div ref={contentRef} className="flex flex-col gap-4 px-4 py-4 md:px-6 [@media(height<30rem)]:pb-1">
          {props.lead}
          {olderCursor === null ? null : (
            <div className="flex flex-col items-start gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                aria-disabled={earlier.isPending}
                onClick={() => {
                  if (earlier.isPending) return;
                  askedEarlier.current = true;
                  earlier.mutate(olderCursor);
                }}
              >
                {earlier.isPending ? "Loading…" : `Show earlier ${place.rootId === undefined ? "messages" : "replies"}`}
              </Button>
              {earlier.isError ? (
                <p role="alert" className="text-sm text-danger-text">
                  Earlier {place.rootId === undefined ? "messages" : "replies"} could not be loaded. Try again.
                </p>
              ) : null}
            </div>
          )}
          {items.length === 0 && outbox.length === 0 && props.emptyText !== undefined ? (
            <p data-slot="room-empty" className="text-text-secondary">
              {props.emptyText}
            </p>
          ) : null}
          <ol aria-label={props.listLabel} className="flex flex-col gap-4 empty:hidden">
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
                    place={place}
                    anchored={message.id === anchorId}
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
            showEnd();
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
