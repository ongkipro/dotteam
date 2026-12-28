import { epochMsToInstant } from "@dotteam/shared";
import { CONVERSATION_READ_ONLY_REASONS, type ConversationDetail } from "@dotteam/shared/contracts/conversations";
import { useMemo } from "react";
import { formatWibInstant } from "../../lib/format";
import { openEntry, unsentText, type DraftModel, type OutboxEntry } from "./message-draft";

/** Why there is no composer; `null` when the person can post. The one answer for a room and its threads. */
export function noPostReason(room: ConversationDetail): string | null {
  if (room.kind === "team" && room.access === "oversight") {
    return `Only members of ${room.team.name} can post here. Your reading of this channel is recorded.`;
  }
  switch (room.readOnlyReason) {
    case CONVERSATION_READ_ONLY_REASONS.archived:
      return "This channel is archived. You can read it, but nobody can post in it.";
    case CONVERSATION_READ_ONLY_REASONS.projectClosed:
      return "This project is closed. You can read its discussion, but nobody can post in it.";
    case null:
      return room.allowedActions.post ? null : "You cannot post in this conversation.";
  }
}

/** The outbox as the stream lists it: where nobody can post, `NoPost` has the message that is not confirmed. */
export function useStreamOutbox({ outbox }: DraftModel, canPost: boolean): readonly OutboxEntry[] {
  return useMemo(() => (canPost ? outbox : outbox.filter(({ status }) => status === "sent")), [outbox, canPost]);
}

function KeptText({ label, text }: { label: string; text: string }) {
  return (
    <>
      <p className="font-medium text-foreground">{label}</p>
      <p
        tabIndex={0}
        className="max-h-32 overflow-y-auto rounded-md border border-border bg-background px-3 py-2 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {text}
      </p>
    </>
  );
}

/** Takes the place of the composer, with text the person had not sent yet and a message that may be sent. */
export function NoPost({
  reason,
  readAt,
  readAgain,
  draft,
}: {
  reason: string;
  /** Set for a reading that does not refresh by itself. */
  readAt: number | null;
  /** How the person loads newer messages. */
  readAgain: string;
  draft: DraftModel;
}) {
  const waiting = openEntry(draft);
  const unconfirmed = waiting?.status === "unknown" || waiting?.status === "sending" ? waiting.text : "";
  const unsent = unconfirmed === "" ? unsentText(draft) : draft.text.trim();
  return (
    <div className="shrink-0 border-t border-border bg-surface px-4 py-3 text-sm md:px-6">
      <p data-slot="no-post" className="text-foreground">
        {reason}
      </p>
      {readAt === null ? null : (
        <p data-slot="read-at" className="text-text-secondary">
          You see the messages of {formatWibInstant(epochMsToInstant(readAt))}. {readAgain}
        </p>
      )}
      {unsent === "" && unconfirmed === "" ? null : (
        <div data-slot="unsent-text" className="mt-2 flex flex-col gap-1">
          {unconfirmed === "" ? null : (
            <KeptText label="No confirmation came back for this text. It may be sent already:" text={unconfirmed} />
          )}
          {unsent === "" ? null : <KeptText label="You did not send this text:" text={unsent} />}
        </div>
      )}
    </div>
  );
}
