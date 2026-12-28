import { Link, type AnyRouter, type HistoryState } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import type { MouseEvent } from "react";
import type { ReturnTarget } from "./messages-search";

declare module "@tanstack/react-router" {
  /** What a history entry remembers beside its address. */
  interface HistoryState {
    /** The thread was opened from its room, so the entry before is that room. */
    threadFromRoom?: boolean;
    /** The Inbox row to return to: the id of its item or of its message. */
    inboxRow?: string;
    /** The saved message to return to. */
    savedRow?: string;
    /** The message whose task was opened from here, to come back to. */
    openedTaskOf?: string;
    /** The person comes back to a project from its discussion. */
    fromDiscussion?: boolean;
  }
}

const LINK_CLASS =
  "-ms-1 inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-sm text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8";

/** The way back to where a room was opened from, above the room and its thread. `messageId` finds the Inbox row again. */
export function ReturnLink({ target, messageId }: { target: ReturnTarget; messageId: string | undefined }) {
  return (
    <div data-slot="return-link" className="shrink-0 border-b border-border px-4 md:px-6">
      {target.kind === "inbox" ? (
        <Link
          to="/app/inbox"
          search={{ tab: "updates", ...(target.onlyMessages && { filter: "messages" }) }}
          state={{ inboxRow: messageId }}
          className={LINK_CLASS}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Back to Inbox
        </Link>
      ) : target.kind === "saved" ? (
        <Link to="/app/messages/saved" state={{ savedRow: messageId }} className={LINK_CLASS}>
          <ChevronLeft aria-hidden="true" className="size-4" />
          Back to Saved
        </Link>
      ) : (
        <Link
          to={target.tab.to}
          params={{ projectId: target.projectId }}
          state={{ fromDiscussion: true }}
          className={LINK_CLASS}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          Back to project {target.tab.label}
        </Link>
      )}
    </div>
  );
}

/** A click that opens another tab or window: this page stays as it is. */
export function opensElsewhere(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/** Notes in the history entry of this screen where to come back to, before a link adds its own entry. */
export function noteReturn(router: AnyRouter, state: Pick<HistoryState, "savedRow" | "openedTaskOf">): void {
  const { href, state: entry } = router.history.location;
  router.history.replace(href, { ...entry, ...state });
  router.history.flush();
}
