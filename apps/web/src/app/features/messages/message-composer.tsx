import { epochMsToInstant } from "@dotteam/shared";
import { SendHorizontal } from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatWibInstantWithSeconds } from "../../lib/format";
import { openEntry, sendBlock, type DraftEvent, type DraftModel, type DraftNotice } from "./message-draft";
import type { Connection } from "./use-connection";

// The text field of a room (`ui.messages`, TASK-114). It renders the draft
// model and reports what the person does; `message-draft.ts` decides the rest.
// It names its destination, because two rooms can be open in two windows.

/** With a mouse and a keyboard Enter sends; on touch Return adds a line and only Send sends. */
const KEYBOARD_QUERY = "(hover: hover) and (pointer: fine)";
const ACTION_BUTTON_CLASS = "h-11 md:h-9";

/** `09:31:05 WIB`, the end of the one WIB format with seconds. */
function clockTime(epochMs: number): string {
  const full = formatWibInstantWithSeconds(epochMsToInstant(epochMs + 999));
  return /\d{2}:\d{2}:\d{2} WIB$/.exec(full)?.[0] ?? full;
}

function noticeText(notice: DraftNotice): string {
  switch (notice.kind) {
    case "field":
      return notice.message;
    case "wait":
      return `You sent many messages in a short time, so this one was not sent. Your text is kept. You can send again at ${clockTime(notice.until)}.`;
    case "closed":
      return "Nobody can post here any more. Your text was not sent.";
    case "denied":
    case "conflict":
    case "refused":
      return "Your message was not sent. Your text is kept. Try again.";
  }
}

export function MessageComposer({
  label,
  draft,
  connection,
  onChange,
  onSubmit,
  onRetry,
}: {
  /** Names the destination. */
  label: string;
  draft: DraftModel;
  connection: Connection;
  onChange: (event: DraftEvent) => void;
  onSubmit: () => void;
  onRetry: () => void;
}) {
  const fieldId = useId();
  const noticeId = useId();
  const connectionId = useId();
  const blockedId = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const { notice } = draft;
  const entry = openEntry(draft);
  const waiting = entry === null || entry.status === "sending" ? null : entry;
  const waitUntil = notice?.kind === "wait" ? notice.until : null;
  const connected = connection === "online";

  useEffect(() => {
    if (waitUntil === null) return undefined;
    const timer = setTimeout(
      () => onChange({ type: "wait-over", now: Date.now() }),
      // A timer can fire a moment early.
      Math.max(0, waitUntil - Date.now()) + 50,
    );
    return () => clearTimeout(timer);
  }, [waitUntil, onChange]);

  function submit() {
    if (!connected) return;
    onSubmit();
    // Send is disabled while a message is under way and would drop the focus.
    fieldRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // `isComposing`: Enter confirms a word of an input method.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (!window.matchMedia(KEYBOARD_QUERY).matches) return;
    event.preventDefault();
    submit();
  }

  const described = [
    ...(notice !== null || waiting !== null ? [noticeId] : []),
    ...(waiting !== null ? [blockedId] : []),
    ...(connected ? [] : [connectionId]),
  ].join(" ");
  const noticeBlock =
    notice === null && waiting === null ? null : (
      <div id={noticeId} role="alert" data-slot="composer-notice" className="flex flex-col gap-2 text-sm">
        <p className="text-danger-text">
          {waiting?.status === "unknown"
            ? "No answer came back, so your last message may be sent already. Trying again never sends it twice."
            : notice === null
              ? "Your last message was not sent."
              : noticeText(notice)}
        </p>
        {waiting === null ? null : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className={ACTION_BUTTON_CLASS}
              disabled={!connected || waitUntil !== null}
              onClick={() => {
                onRetry();
                fieldRef.current?.focus();
              }}
            >
              Try again
            </Button>
            <Button
              type="button"
              variant="outline"
              className={ACTION_BUTTON_CLASS}
              onClick={() => {
                onChange({ type: "taken-back" });
                fieldRef.current?.focus();
              }}
            >
              Edit
            </Button>
          </div>
        )}
      </div>
    );
  return (
    <form
      noValidate
      data-slot="message-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="shrink-0 border-t border-border bg-background"
    >
      {/* About the last message, so apart from the field for the next one. */}
      {waiting === null ? null : (
        <div data-slot="recovery" className="border-b border-border bg-surface px-4 py-3 md:px-6">
          {noticeBlock}
        </div>
      )}
      <div className="flex flex-col gap-2 px-4 py-3 md:px-6">
        {connected ? null : (
          <p id={connectionId} role="status" data-slot="connection" className="text-sm text-warning-text">
            {connection === "offline"
              ? "You are offline. You cannot send, and new messages do not show."
              : "You are online again. Loading new messages…"}
          </p>
        )}
        {waiting === null ? noticeBlock : null}
        <label htmlFor={fieldId} className="line-clamp-1 text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {label}
        </label>
        <div className="flex items-end gap-2">
          <Textarea
            ref={fieldRef}
            id={fieldId}
            value={draft.text}
            rows={1}
            aria-invalid={notice?.kind === "field" && waiting === null ? true : undefined}
            aria-describedby={described === "" ? undefined : described}
            onChange={(event) => onChange({ type: "typed", text: event.target.value })}
            onKeyDown={onKeyDown}
            className="max-h-40 min-h-11 min-w-0 flex-1 resize-none md:min-h-9 md:py-1.5"
          />
          <Button type="submit" className={ACTION_BUTTON_CLASS} disabled={!connected || sendBlock(draft) !== null}>
            <SendHorizontal aria-hidden="true" />
            Send
          </Button>
        </div>
        {waiting === null ? null : (
          <p id={blockedId} data-slot="send-blocked" className="text-sm text-text-secondary">
            {draft.text.trim() === ""
              ? "You can send the next message after you try the last one again or edit it."
              : "You can send this after the last message. Try that one again, or choose Edit to put it before this text."}
          </p>
        )}
        <p className="hidden text-xs text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:md:block">
          Enter sends. Shift+Enter adds a line.
        </p>
      </div>
    </form>
  );
}
