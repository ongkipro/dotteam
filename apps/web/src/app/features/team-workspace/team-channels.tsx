import { useId } from "react";
import { Link } from "@tanstack/react-router";
import { DataState } from "@/components/data-state/data-state";
import { attentionState, FAILED_STATE_CLASS } from "../workspace-overview/attention-state";
import { ConversationLinks, useAttentionRooms } from "../workspace-overview/conversation-links";
import { StaleNotice } from "../workspace-overview/overview-section";
import { WorkspaceSection } from "./team-workspace-sections";

// "Channels" of one Team Workspace (`ui.attention`, TASK-118, UI-07): the
// team's channels from the reader's room list. The `owner` outside the team
// sees that they exist, without a preview or a count; opening one is recorded
// and only their click does it (`DEC-036`).

/** Channels that show before the link to Messages. */
const CHANNELS_LIMIT = 5;

/** Rendered only while `rooms` is on (`HM-R5`). */
export function TeamChannelsSection({ teamId }: { teamId: string }) {
  const listId = useId();
  const list = useAttentionRooms();
  if (list === null) return null;
  const channels = list.rooms.filter((room) => room.kind === "team" && room.team.id === teamId);
  // Latest activity first, as listed; archived ones after the open ones.
  const ordered = [
    ...channels.filter(({ readOnlyReason }) => readOnlyReason === null),
    ...channels.filter(({ readOnlyReason }) => readOnlyReason !== null),
  ];
  const state = attentionState(list.read, channels.length);
  const retrying = list.read.fetchStatus === "fetching";
  return (
    <WorkspaceSection section="channels" title="Channels" state={state} headingId={listId}>
      {state === "loading" ? (
        <DataState
          state="loading"
          label="Loading channels…"
          rows={2}
          className="py-0 [&_[data-slot=skeleton]]:animate-none"
        />
      ) : state === "error" ? (
        <DataState
          state="error"
          title="The channels of this team could not be loaded."
          onRetry={list.refetch}
          retrying={retrying}
          className={FAILED_STATE_CLASS}
        />
      ) : (
        <>
          {channels.length === 0 ? (
            <DataState
              state="empty"
              title="No channels yet"
              description="Channels opened for this team in Messages appear here."
              className="py-0"
            />
          ) : (
            <ConversationLinks rooms={ordered.slice(0, CHANNELS_LIMIT)} labelledBy={listId} withTeam={false} />
          )}
          {state === "stale" ? (
            <StaleNotice onRetry={list.refetch} retrying={retrying}>
              Could not refresh. This list may be out of date.
            </StaleNotice>
          ) : null}
          {channels.length > CHANNELS_LIMIT ? (
            <Link
              to="/app/messages"
              data-slot="open-messages"
              className="inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
            >
              {`Showing ${CHANNELS_LIMIT} of ${channels.length}. Open Messages to see all`}
            </Link>
          ) : null}
        </>
      )}
    </WorkspaceSection>
  );
}
