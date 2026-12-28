import { Link } from "@tanstack/react-router";
import { attentionState } from "./attention-state";
import { ConversationLinks, hasNew, useAttentionRooms } from "./conversation-links";
import { DailySection } from "./overview-daily-sections";
import { OVERVIEW_LIST_LIMIT } from "./overview-definitions";

// UI-01 "Recent conversations" (`ui.attention`, TASK-118, docs/spec/04): the
// rooms the reader belongs to, latest activity first, as links without any
// text of a message. A channel under oversight is not the reader's
// conversation, so it is neither listed nor counted. The count of rooms
// stays apart from the Inbox and from the task counts.

/**
 * Rendered only while `rooms` is on (`HM-R5`). `hideEmpty`: the first-run
 * state of the page already says that there is nothing yet.
 */
export function RecentConversationsSection({ hideEmpty }: { hideEmpty: boolean }) {
  const list = useAttentionRooms();
  if (list === null) return null;
  const rooms = list.rooms.filter(({ access }) => access === "member");
  const state = attentionState(list.read, rooms.length);
  if (hideEmpty && state === "empty") return null;
  const withNew = rooms.filter(hasNew).length;
  return (
    <DailySection
      section="conversations"
      title="Recent conversations"
      state={state}
      isEmpty={rooms.length === 0}
      loadingLabel="Loading recent conversations…"
      errorTitle="Your conversations could not be loaded."
      empty={{ title: "No conversations yet", description: "Channels of your teams and discussions of your projects appear here." }}
      onRetry={list.refetch}
      retrying={list.read.fetchStatus === "fetching"}
      viewAll={{ label: "Open Messages", to: "/app/messages" }}
    >
      {withNew === 0 ? null : (
        <Link
          to="/app/messages"
          search={{ unread: true }}
          data-slot="overview-new-conversations"
          className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
        >
          {withNew === 1 ? "1 conversation has something new" : `${withNew} conversations have something new`}
        </Link>
      )}
      <ConversationLinks rooms={rooms.slice(0, OVERVIEW_LIST_LIMIT)} withTeam />
    </DailySection>
  );
}
