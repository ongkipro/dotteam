import type { Message } from "@dotteam/shared/contracts/conversations";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Bookmark, Ellipsis } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { TaskStatusLabel } from "@/components/execution/task-labels";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openThreadAnew, useSaveMessage } from "../../api/conversations";
import { ApiError } from "../../api/client";
import type { TaskOrigin } from "./create-task-dialog";
import type { MessagesOrigin } from "./messages-search";
import { noteReturn, opensElsewhere } from "./return-link";

// What a person can do with one message (`ui.message-thread`, TASK-190): open
// its thread, copy a link to it, and in a project discussion record a decision.
// TASK-116 adds Save and Create task, and under a message its private Saved mark
// and the tasks made from it.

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
  /** `saves` is on and the person is a member, also of a closed room. */
  canSave: boolean;
  /** Opens the form for a task from a message; `null` without `taskLinking` and under oversight, where no linked task shows either. */
  createTask: ((origin: TaskOrigin) => void) | null;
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

/** The private Saved mark and the tasks made from a message; the reader gets only tasks they see. */
export function MessageMarks({ message, place }: { message: Message; place: MessagePlace }) {
  const router = useRouter();
  const isSaved = place.canSave && message.saved;
  const tasks = place.createTask === null ? [] : message.tasks;
  if (!isSaved && tasks.length === 0) return null;
  return (
    // The space below keeps them with their own message, not with the next one.
    <div className="flex flex-col items-start gap-1 pt-0.5 pb-4 text-sm">
      {isSaved ? (
        <p data-slot="message-saved" className="inline-flex items-center gap-1 text-text-secondary">
          <Bookmark aria-hidden="true" className="size-4 shrink-0" />
          Saved
        </p>
      ) : null}
      {tasks.length === 0 ? null : (
        <ul aria-label="Tasks from this message" className="flex max-w-full flex-wrap gap-2">
          {tasks.map((task) => (
            <li key={task.id} className="max-w-full">
              <Link
                to="/app/tasks/$taskId"
                params={{ taskId: task.id }}
                data-slot="message-task"
                onClick={(event) => {
                  // Beside an open thread the room has no linked message to come back to.
                  const isInOpenPane = place.rootId !== undefined || place.openThread === undefined;
                  if (isInOpenPane && !opensElsewhere(event)) noteReturn(router, { openedTaskOf: message.id });
                }}
                className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-2 rounded-md border border-border bg-background px-2 py-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring md:min-h-7"
              >
                <span className="sr-only">Task: </span>
                <span className="line-clamp-2 min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">{task.title}</span>
                <TaskStatusLabel status={task.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ITEM_CLASS = "min-h-11 md:min-h-8";

export function MessageActions({ message, sender, place }: { message: Message; sender: string; place: MessagePlace }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  /** An action that opened something else keeps the focus from coming back here. */
  const left = useRef(false);
  /** The task form has the focus; it gives it back itself. */
  const formOpened = useRef(false);
  const save = useSaveMessage();
  const { conversationId, rootId, decisionProjectId, createTask } = place;

  async function changeSave() {
    if (save.isPending) return;
    const saved = !message.saved;
    try {
      await save.mutateAsync({ conversationId, messageId: message.id, saved });
      toast.success(saved ? "Saved. Only you see it, under Saved." : "Removed from Saved.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      const isRefused = error instanceof ApiError && error.status >= 400 && error.status < 500;
      toast.error(
        isRefused
          ? `The message was not ${saved ? "saved" : "removed from Saved"}.`
          : "No confirmation came back. Try again; a repeat changes nothing more.",
      );
    }
  }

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
        if (!open) return;
        left.current = false;
        formOpened.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-slot="message-actions"
          aria-label={`Actions for the message of ${sender}`}
          // Below 30rem the stream holds the last row but not 4 px of ring above and below it, so the ring is drawn inside, as in the headers.
          className="size-11 text-text-secondary md:size-8 [@media(height<30rem)]:focus-visible:ring-inset [@media(hover:hover)]:md:opacity-0 [@media(hover:hover)]:md:group-focus-within/message:opacity-100 [@media(hover:hover)]:md:group-hover/message:opacity-100 [@media(hover:hover)]:md:data-[state=open]:opacity-100"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (formOpened.current) event.preventDefault();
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
        {place.canSave ? (
          <DropdownMenuItem className={ITEM_CLASS} disabled={save.isPending} onSelect={() => void changeSave()}>
            {message.saved ? "Remove from Saved" : "Save"}
          </DropdownMenuItem>
        ) : null}
        {createTask === null ? null : (
          <DropdownMenuItem
            className={ITEM_CLASS}
            onSelect={() => {
              formOpened.current = true;
              createTask({ messageId: message.id, rootId });
            }}
          >
            Create task
          </DropdownMenuItem>
        )}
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
