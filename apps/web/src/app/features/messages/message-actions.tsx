import type { Message } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openThreadAnew } from "../../api/conversations";
import type { MessagesOrigin } from "./messages-search";

// What a person can do with one message (`ui.message-thread`, TASK-190): open
// its thread, copy a link to it, and in a project discussion record a decision.
// TASK-116 adds Save and Create task to the same menu.

/** The heading of the open thread; it takes focus when a thread opens. */
export const THREAD_HEADING_ID = "messages-thread-heading";

/** What the rows of a room, or of its thread `rootId`, share. */
export interface MessagePlace {
  conversationId: string;
  roomName: string;
  rootId?: string;
  from: MessagesOrigin | undefined;
  /** Nobody replies in a closed room, and not this person under oversight. */
  canPost: boolean;
  /** Set in a project discussion where the person can post. */
  decisionProjectId: string | null;
  /** Root of the thread beside the room; opening another one takes its place in the history. */
  openThread: string | undefined;
  threadFromRoom: boolean;
}

function threadLink(place: MessagePlace, rootId: string) {
  return {
    to: "/app/messages/$conversationId",
    params: { conversationId: place.conversationId },
    search: { thread: rootId, from: place.from },
    state: { threadFromRoom: place.openThread === undefined || place.threadFromRoom },
    replace: place.openThread !== undefined,
  } as const;
}

/** The replies of a message in the room, as the way into its thread. */
export function RepliesLink({ message, place }: { message: Message; place: MessagePlace }) {
  const queryClient = useQueryClient();
  if (place.rootId !== undefined || !message.replyCount) return null;
  return (
    <Link
      {...threadLink(place, message.id)}
      data-slot="message-replies"
      onClick={() => openThreadAnew(queryClient, place.conversationId, message.id)}
      className="inline-flex min-h-11 items-center self-start rounded-sm text-sm font-medium text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring md:min-h-6"
    >
      {message.replyCount} {message.replyCount === 1 ? "reply" : "replies"}
    </Link>
  );
}

const ITEM_CLASS = "min-h-11 md:min-h-8";

export function MessageActions({ message, sender, place }: { message: Message; sender: string; place: MessagePlace }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  /** An action that opened something else keeps the focus from coming back here. */
  const left = useRef(false);
  const { conversationId, rootId, decisionProjectId } = place;

  async function copyLink() {
    const { href } = router.buildLocation({
      to: "/app/messages/$conversationId",
      params: { conversationId },
      // Written out, so nothing of this screen, a filter for example, goes along.
      search: { thread: message.rootId ?? undefined, at: message.id, from: undefined, unread: undefined },
    });
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      toast.success("Link copied. Only people in this conversation can open it.");
    } catch {
      toast.error("The link could not be copied. Your browser did not allow it.");
    }
  }

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) left.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-slot="message-actions"
          aria-label={`Actions for the message of ${sender}`}
          className="size-11 text-text-secondary md:size-8 [@media(hover:hover)]:md:opacity-0 [@media(hover:hover)]:md:group-focus-within/message:opacity-100 [@media(hover:hover)]:md:group-hover/message:opacity-100 [@media(hover:hover)]:md:data-[state=open]:opacity-100"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!left.current) return;
          event.preventDefault();
          document.getElementById(THREAD_HEADING_ID)?.focus();
        }}
      >
        {rootId === undefined && place.canPost ? (
          <DropdownMenuItem
            className={ITEM_CLASS}
            onSelect={() => {
              left.current = true;
              openThreadAnew(queryClient, conversationId, message.id);
              void navigate(threadLink(place, message.id));
            }}
          >
            Reply in thread
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className={ITEM_CLASS} onSelect={() => void copyLink()}>
          Copy link
        </DropdownMenuItem>
        {decisionProjectId === null ? null : (
          <DropdownMenuItem
            className={ITEM_CLASS}
            onSelect={() => {
              left.current = true;
              void navigate({
                to: "/app/projects/$projectId/updates",
                params: { projectId: decisionProjectId },
                search: { discussion: conversationId, message: message.id, thread: rootId, from: place.from },
              });
            }}
          >
            Record decision
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
