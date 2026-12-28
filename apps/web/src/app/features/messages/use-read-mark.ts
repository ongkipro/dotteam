import type { Message } from "@dotteam/shared/contracts/conversations";
import { useCallback, useEffect, useRef, useState } from "react";
import { hasReadToEnd, readStart, seenAfter, type SeenPart, type StreamView } from "./message-history";

/** A pane under an open thread on a phone has a layout and scrolls, but the person sees nothing of it. */
function isShown(headingId: string): boolean {
  return document.getElementById(headingId)?.checkVisibility({ visibilityProperty: true }) === true;
}

/**
 * Tells the server how far the person has read a room or a thread, once they
 * have seen it from its first unread message to its end. Returns what the
 * stream reports its view to.
 */
export function useReadMark({
  reading,
  readerId,
  unread,
  updatedAt,
  headingId,
  covered,
  followed,
  markRead,
}: {
  reading: { items: readonly Message[]; olderCursor: string | null };
  readerId: string;
  /**
   * How many messages of other people are unread; `null` when that is not
   * known. Without a count at opening it may have passed over unread
   * messages, so the whole visit marks nothing; the next one opens at them.
   */
  unread: number | null;
  /** Time of the last refresh, which tries again after a failure. */
  updatedAt: number;
  /** Heading of the pane. While that is hidden, the person sees nothing of it. */
  headingId: string;
  /** Whether something may lie over the pane; a change looks again. */
  covered: boolean;
  /** Whether unread messages are counted here: always in a room, in a thread while the person follows it. */
  followed: boolean;
  markRead: (messageId: string, options: { onError: () => void }) => void;
}): (view: StreamView) => void {
  const [counted] = useState(unread !== null);
  const [seen, setSeen] = useState<SeenPart>({ atEnd: false, from: Infinity });
  /** The same, also between a layout and the render it causes, when the effect below may run. */
  const latest = useRef(seen);
  /** First message in view when the person last saw the pane, and the view it got while it was hidden. */
  const shownFrom = useRef(Infinity);
  const hidden = useRef<StreamView | null>(null);
  const reported = useRef<string | null>(null);
  const newestId = reading.items.at(-1)?.id;
  const start = readStart(reading, readerId, { unread: counted ? unread : null, followed });

  const onView = useCallback(
    (view: StreamView) => {
      // What scrolled by under a cover was passed over, as by a link, however many moves it took.
      const passed = hidden.current?.jumped ?? false;
      if (!isShown(headingId)) {
        hidden.current = { ...view, jumped: view.jumped || passed || view.from !== shownFrom.current };
        return;
      }
      hidden.current = null;
      shownFrom.current = view.from;
      latest.current = seenAfter(latest.current, { ...view, jumped: view.jumped || passed });
      setSeen(latest.current);
    },
    [headingId],
  );

  // Before the mark below: taking the cover away moves nothing, so the stream does not report.
  useEffect(() => {
    if (hidden.current !== null) onView(hidden.current);
  }, [covered, onView]);

  useEffect(() => {
    if (!hasReadToEnd(latest.current, start) || newestId === undefined || reported.current === newestId || document.visibilityState !== "visible") return;
    if (!isShown(headingId)) return;
    reported.current = newestId;
    markRead(newestId, { onError: () => (reported.current = null) });
  }, [seen, start, newestId, updatedAt, headingId, covered, markRead]);

  return onView;
}
