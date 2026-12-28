import { epochMsToInstant } from "@dotteam/shared";
import { SendHorizontal } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { personName } from "@/components/execution/logic/task-labels";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatWibInstantWithSeconds } from "../../lib/format";
import { MentionList, useSameNameHints } from "./mention-list";
import { openEntry, sendBlock, type DraftEvent, type DraftModel, type DraftNotice } from "./message-draft";
import { matchingPeople, mentionedPeople, mentionTokenAt, type MentionToken, type Person } from "./message-mentions";
import { useKeptFocus } from "./use-kept-focus";
import type { Connection } from "./use-connection";

// The text field of a room (`ui.messages`, TASK-114). It renders the draft
// model and reports what the person does; `message-draft.ts` decides the rest.
// It names its destination, because two rooms can be open in two windows.
// Typing `@` offers the people of the room (TASK-193). While that list is open
// it takes Enter, Escape and the arrows first; the field stays a text box, so
// it has the properties of a combobox without `aria-expanded`, which ARIA does
// not allow there.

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
    case "mentions":
      return "Your message was not sent, because it mentions a person who is not in this conversation any more. Your text is kept. Send it again to leave out that alert.";
    case "denied":
    case "conflict":
    case "refused":
      return "Your message was not sent. Your text is kept. Try again.";
  }
}

const NAMES_SHOWN = 3;
const nameList = new Intl.ListFormat("en");

/** “A, B, C and 4 more”, with the hint that tells equal names apart. */
function namesText(people: readonly Person[], hints: ReadonlyMap<string, string>): string {
  const names = people.slice(0, NAMES_SHOWN).map(({ id, name }) => {
    const hint = hints.get(id);
    return hint === undefined ? personName(name) : `${personName(name)} (${hint})`;
  });
  return nameList.format(people.length > NAMES_SHOWN ? [...names, `${people.length - NAMES_SHOWN} more`] : names);
}

export function MessageComposer({
  label,
  members,
  readerId,
  headingId,
  draft,
  connection,
  onChange,
  onSubmit,
  onRetry,
}: {
  /** Names the destination. */
  label: string;
  /** Who is in the room now: the only people who can be mentioned. */
  members: readonly Person[];
  /** The person writing, who is not offered. */
  readerId: string;
  /** The heading of its pane, which gets the focus when the composer goes away with it. */
  headingId: string;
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
  const formRef = useRef<HTMLFormElement>(null);
  useKeptFocus(formRef, headingId);
  const { notice } = draft;
  const entry = openEntry(draft);
  const waiting = entry === null || entry.status === "sending" ? null : entry;
  const waitUntil = notice?.kind === "wait" ? notice.until : null;
  const connected = connection === "online";

  const listId = useId();
  const optionId = (userId: string) => `${listId}-${userId}`;
  /** What is typed of a name, in the text it was typed in: any other text closes the list. */
  const [typing, setTyping] = useState<(MentionToken & { text: string }) | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  /** Escape closed the list for the `@` at this place. */
  const dismissedAt = useRef<number | null>(null);
  const picked = useRef<{ userId: string; start: number; caret: number } | null>(null);
  const token =
    typing?.text === draft.text && !draft.mentions.some(({ start }) => start === typing.start) ? typing : null;
  const matches = token === null ? [] : matchingPeople(members, readerId, token.query);
  const active = matches.find(({ id }) => id === chosenId) ?? matches[0];
  const hints = useSameNameHints(members);
  const mentioned = useMemo(() => mentionedPeople(draft.text, draft.mentions, members), [draft.text, draft.mentions, members]);

  useLayoutEffect(() => {
    const pick = picked.current;
    if (pick === null) return;
    // Every pick changes the draft at once, also one that leaves the text as it was or is refused.
    picked.current = null;
    fieldRef.current!.focus();
    const isTaken = draft.mentions.some(({ userId, start }) => userId === pick.userId && start === pick.start);
    if (isTaken) fieldRef.current!.setSelectionRange(pick.caret, pick.caret);
  }, [draft]);

  /** Typing opens the list; moving the caret only follows or closes it. */
  function lookForName(field: HTMLTextAreaElement, typed: boolean) {
    const { value: text, selectionStart, selectionEnd } = field;
    const found = selectionStart === selectionEnd ? mentionTokenAt(text, selectionStart) : null;
    if (found?.start !== dismissedAt.current) dismissedAt.current = null;
    const follows = found !== null && dismissedAt.current === null && (typed || typing?.start === found.start);
    if (found?.start !== typing?.start) setChosenId(null);
    setTyping(follows ? { ...found, text } : null);
  }

  function pick(person: Person) {
    if (token === null) return;
    const { start, end } = token;
    // The first letter after the name and its space.
    picked.current = { userId: person.id, start, caret: start + personName(person.name).trim().length + 2 };
    onChange({ type: "mentioned", person, start, end, memberIds: new Set(members.map(({ id }) => id)) });
    setTyping(null);
  }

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
    dismissedAt.current = null;
    // Send is disabled while a message is under way and would drop the focus.
    fieldRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // The keys of an input method: Enter confirms its word. Safari sends that one late, with code 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (token !== null && active !== undefined) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        setChosenId(matches[(matches.indexOf(active) + step + matches.length) % matches.length]!.id);
        return;
      }
      if (event.key === "Escape") {
        // The thread around the field leaves a used Escape alone.
        event.preventDefault();
        dismissedAt.current = token.start;
        setTyping(null);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        pick(active);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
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
      ref={formRef}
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
        <div className="relative flex flex-col gap-2">
          {active === undefined ? null : (
            <MentionList
              id={listId}
              people={matches}
              activeId={active.id}
              optionId={optionId}
              hints={hints}
              onPoint={setChosenId}
              onPick={pick}
            />
          )}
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
              aria-autocomplete="list"
              aria-controls={active === undefined ? undefined : listId}
              aria-activedescendant={active === undefined ? undefined : optionId(active.id)}
              onChange={(event) => {
                onChange({ type: "typed", text: event.target.value, caret: event.target.selectionEnd });
                lookForName(event.target, true);
              }}
              onSelect={(event) => {
                if (typing !== null) lookForName(event.currentTarget, false);
              }}
              onBlur={() => setTyping(null)}
              onKeyDown={onKeyDown}
              className="max-h-40 min-h-11 min-w-0 flex-1 resize-none md:min-h-9 md:py-1.5"
            />
            <Button type="submit" className={ACTION_BUTTON_CLASS} disabled={!connected || sendBlock(draft) !== null}>
              <SendHorizontal aria-hidden="true" />
              Send
            </Button>
          </div>
        </div>
        <p role="status" className="sr-only">
          {active === undefined
            ? ""
            : `${matches.length} ${matches.length === 1 ? "person" : "people"} to mention. Use the up and down arrows, Enter to choose.`}
        </p>
        {mentioned.people.length + mentioned.gone.length === 0 ? null : (
          <p role="status" data-slot="mentioned" className="text-sm text-text-secondary [overflow-wrap:anywhere]">
            {mentioned.people.length === 0
              ? null
              : `${namesText(mentioned.people, hints)} ${mentioned.people.length === 1 ? "gets" : "get"} an alert. `}
            {mentioned.gone.length === 0
              ? null
              : `${nameList.format(mentioned.gone)} ${mentioned.gone.length === 1 ? "is" : "are"} not in this conversation any more and will not be alerted.`}
          </p>
        )}
        {waiting === null ? null : (
          <p id={blockedId} data-slot="send-blocked" className="text-sm text-text-secondary">
            {draft.text.trim() === ""
              ? "You can send the next message after you try the last one again or edit it."
              : "You can send this after the last message. Try that one again, or choose Edit to put it before this text."}
          </p>
        )}
        {/* Both texts take their room, so the field stays in its place when the list opens. */}
        <div
          data-slot="key-hint"
          className="hidden text-xs text-text-secondary *:[grid-area:1/1] [@media(hover:hover)_and_(pointer:fine)]:md:grid"
        >
          <p className={active === undefined ? undefined : "invisible"}>
            Enter sends. Shift+Enter adds a line. Type @ to mention someone.
          </p>
          <p className={active === undefined ? "invisible" : undefined}>Enter picks the person. Escape closes the list.</p>
        </div>
      </div>
    </form>
  );
}
