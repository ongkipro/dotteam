import { useEffect, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Button } from "@/components/ui/button";
import { useAnchor, useEarlierMessages } from "../../api/conversations";
import { STILL_LOADING_STATE } from "./messages-page";

/** A linked message further back than this many loads is not reached by scrolling. */
const LOADS_MAX = 10; // lazy: a window around the message instead of one run to the newest, when rooms get that long

export type LinkedMessage =
  /** There is no link, or its message is on the screen. */
  | { state: "ready" }
  | { state: "loading" }
  | { state: "unavailable" }
  | { state: "far" }
  | { state: "failed"; retry: () => void };

/**
 * Brings the message that a link names into the messages held of a room, or of
 * the thread `rootId`. It never puts another message in its place.
 */
export function useLinkedMessage(
  place: { conversationId: string; rootId?: string },
  messageId: string | undefined,
  run: { items: readonly { id: string; sequence: number }[]; olderCursor: string | null },
  /** False under oversight: each load is a recorded read, which only the person starts. */
  mayLoad: boolean,
  /** Reads the newest messages again; `failed` when that does not happen by itself. */
  refresh: { failed: boolean; again: () => void },
): LinkedMessage {
  const { conversationId, rootId } = place;
  const held = messageId === undefined || messageId === rootId || run.items.some(({ id }) => id === messageId);
  const anchor = useAnchor(conversationId, rootId, held ? undefined : messageId);
  const { mutate: loadEarlier, reset, isPending, isPaused, isError } = useEarlierMessages(conversationId, rootId, { waits: true });
  const [loads, setLoads] = useState<{ messageId: string | undefined; count: number }>({ messageId, count: 0 });
  const count = loads.messageId === messageId ? loads.count : 0;
  // What failed for one link says nothing about the next one.
  const loadFailed = isError && loads.messageId === messageId;
  const { olderCursor } = run;
  // Written after the last refresh, which is the way to it, not the earlier pages.
  const isNewer = anchor.data?.state === "found" && anchor.data.sequence > (run.items.at(-1)?.sequence ?? 0);
  const goOn =
    mayLoad && !held && anchor.data?.state === "found" && !isNewer && olderCursor !== null && count < LOADS_MAX && !loadFailed;
  useEffect(() => {
    if (!goOn || isPending || olderCursor === null) return;
    setLoads({ messageId, count: count + 1 });
    loadEarlier(olderCursor);
  }, [goOn, isPending, olderCursor, loadEarlier, messageId, count]);

  if (held) return { state: "ready" };
  if (anchor.data?.state === "unavailable") return { state: "unavailable" };
  // Without a connection the question waits, but the room must not.
  if (anchor.isError || anchor.fetchStatus === "paused") return { state: "failed", retry: () => void anchor.refetch() };
  if (isNewer) return refresh.failed ? { state: "failed", retry: refresh.again } : { state: "loading" };
  // Not held back either; a paused load goes on by itself once the connection is back.
  if (loadFailed || (isPaused && loads.messageId === messageId)) {
    const retry = () => {
      reset();
      setLoads({ messageId, count: count - 1 });
    };
    return { state: "failed", retry };
  }
  if (anchor.data === undefined || goOn) return { state: "loading" };
  return { state: "far" };
}

/** Holds the first look at the messages back until the linked one is there or is known not to come. */
export function UntilLinked({ linked, children }: { linked: LinkedMessage; children: ReactNode }) {
  const waiting = linked.state === "loading";
  const [shown, setShown] = useState(!waiting);
  if (!shown && !waiting) setShown(true);
  if (shown || !waiting) return children;
  return (
    <div className="min-h-0 flex-1">
      <DataState state="loading" label="Loading the linked message…" rows={5} className={`px-4 md:px-6 ${STILL_LOADING_STATE}`} />
    </div>
  );
}

/** Says why the linked message is not on the screen. `openAlone` opens one that is far back without the messages between. */
export function LinkedMessageNotice({ linked, openAlone }: { linked: LinkedMessage; openAlone?: ReactNode }) {
  if (linked.state === "ready" || linked.state === "loading") return null;
  return (
    <div
      role="status"
      data-slot="linked-message"
      data-state={linked.state}
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface px-4 py-2 text-sm text-foreground md:px-6"
    >
      {linked.state === "unavailable" ? (
        <p>The linked message is not available. It may not exist, or you may not have access to it.</p>
      ) : linked.state === "far" ? (
        <>
          <p>The linked message is further back than the messages shown here.</p>
          {openAlone}
        </>
      ) : (
        <>
          <p>The linked message could not be loaded.</p>
          <Button type="button" variant="outline" className="h-11 md:h-9" onClick={linked.retry}>
            Try again
          </Button>
        </>
      )}
    </div>
  );
}
