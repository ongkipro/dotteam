import {
  CONVERSATION_RATE_LIMITS,
  MESSAGE_MENTIONS_MAX,
  MESSAGE_MENTIONS_TOO_MANY_MESSAGE,
  messageTextSchema,
} from "@dotteam/shared/contracts/conversations";
import { ApiError } from "../../api/client";
import {
  mentionedIds,
  mentionsAfterEdit,
  shiftMentions,
  withMention,
  type Mention,
  type Person,
} from "./message-mentions";

// The unsent text of one room and what happened to the messages sent from it
// (`ui.messages`, TASK-114, UI-11). One model per person and room, changed
// only by `draftReducer`; `draft-store.ts` keeps the models and sends.
//
// Sending moves the text out of the field into the outbox, so what is typed
// meanwhile is a new message and is never touched by the answer. One message
// is under way at a time. A message whose answer was lost waits in the outbox;
// trying again sends the same key, so it is stored at most once. A refused
// message goes back into the field, or waits in the outbox when newer text is
// there. No event drops text that is not confirmed as stored.
//
// Mentions (TASK-193) are part of the text they stand in and go wherever it
// goes. Who is in the room is asked when a message leaves the field; a message
// with a key that may be stored is repeated exactly as it was.

/** A text with the Idempotency-Key that every attempt to send it uses. */
export interface Attempt {
  key: string;
  text: string;
  /** Absent when nobody is mentioned. */
  mentions?: readonly Mention[];
}

/**
 * `unknown`: it may have been stored. `refused`: it was not. `sent`: stored,
 * shown until the room's history holds its `sequence`.
 */
export type OutboxEntry = Attempt &
  ({ status: "sending" | "unknown" | "refused" } | { status: "sent"; sequence: number });

export type SendFailure =
  /** No answer, an unreadable one, or a 5xx, which can follow a commit. */
  | { kind: "lost" }
  /** The text itself is not accepted. */
  | { kind: "field"; message: string }
  /** A mentioned person is not in the room any more; nothing was stored under the key. */
  | { kind: "mentions" }
  /** The rate window is full; `until` in epoch milliseconds. */
  | { kind: "wait"; until: number }
  /** The channel was archived or the project closed. */
  | { kind: "closed" }
  /** `404`: the room is gone for this person; `403`: they may not post any more. */
  | { kind: "denied"; status: 403 | 404 }
  /** The key belongs to another message: the next attempt needs a new one. */
  | { kind: "conflict" }
  | { kind: "refused" };

export type DraftNotice = Exclude<SendFailure, { kind: "lost" }>;

export interface DraftModel {
  /** The text field. */
  text: string;
  /** People mentioned in it, in order. */
  mentions: readonly Mention[];
  /** Oldest first. Only the last entry can be anything but `sent`. */
  outbox: readonly OutboxEntry[];
  /** Attempts without a confirmed end: the same text sent again keeps its key. */
  unconfirmed: readonly Attempt[];
  notice: DraftNotice | null;
}

export type DraftEvent =
  /** `caret`: where the change ended. */
  | { type: "typed"; text: string; caret?: number }
  /** A person was picked for the `@…` at `[start, end)`; only `memberIds` count towards the limit. */
  | { type: "mentioned"; person: Person; start: number; end: number; memberIds: ReadonlySet<string> }
  | { type: "invalid"; message: string }
  /** A new message from the field, or the waiting one again. */
  | { type: "sending"; attempt: Attempt }
  | { type: "delivered"; key: string; sequence: number }
  | { type: "failed"; key: string; failure: SendFailure }
  /** The waiting message goes back into the field, before newer text. */
  | { type: "taken-back" }
  /** The room's history was read; `sequence` of its newest message. */
  | { type: "synced"; sequence: number }
  | { type: "wait-over"; now: number }
  /** The room was opened again: what a past refusal said about it no longer counts. */
  | { type: "opened"; now: number };

export const EMPTY_DRAFT: DraftModel = { text: "", mentions: [], outbox: [], unconfirmed: [], notice: null };

/** The message that is under way or waits for a decision. */
export function openEntry(model: DraftModel): OutboxEntry | null {
  const last = model.outbox.at(-1);
  return last === undefined || last.status === "sent" ? null : last;
}

/** Text that is lost when the page closes. */
export function hasUnsentText(model: DraftModel): boolean {
  return model.text.trim() !== "" || openEntry(model) !== null;
}

/** All text not confirmed as sent, for a room that takes no message any more. */
export function unsentText(model: DraftModel): string {
  const waiting = openEntry(model);
  return waiting === null ? model.text.trim() : joinTexts(waiting.text, model.text).trim();
}

function joinTexts(first: string, second: string): string {
  return second.trim() === "" ? first : `${first}\n\n${second}`;
}

/** Why the field cannot be sent now; `null` when it can. */
export function sendBlock(model: DraftModel): "empty" | "sending" | "unsettled" | "waiting" | null {
  const waiting = openEntry(model);
  if (waiting !== null) return waiting.status === "sending" ? "sending" : "unsettled";
  if (model.notice?.kind === "wait") return "waiting";
  return model.text.trim() === "" ? "empty" : null;
}

function withMentions(mentions: readonly Mention[]): { mentions?: readonly Mention[] } {
  return mentions.length === 0 ? {} : { mentions };
}

function membersOnly(mentions: readonly Mention[] = [], memberIds: ReadonlySet<string> | undefined): readonly Mention[] {
  return memberIds === undefined ? mentions : mentions.filter(({ userId }) => memberIds.has(userId));
}

/** The same request to the server: the text and the people, in order. */
function isSameMessage(attempt: Attempt, text: string, mentions: readonly Mention[]): boolean {
  return attempt.text === text && mentionedIds(attempt.mentions ?? []).join("\n") === mentionedIds(mentions).join("\n");
}

/**
 * The attempt for the field, or what is wrong with its text. Mentions of
 * people who are not in `memberIds` are left out of a new message, never of
 * one that may be stored already.
 */
export function nextAttempt(
  model: DraftModel,
  newKey: () => string = () => crypto.randomUUID(),
  memberIds?: ReadonlySet<string>,
): { ok: true; attempt: Attempt } | { ok: false; message: string } {
  const parsed = messageTextSchema.safeParse(model.text);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the text." };
  const text = parsed.data;
  const all = shiftMentions(model.mentions, model.text.trimStart().length - model.text.length);
  const mentions = membersOnly(all, memberIds);
  const earlier =
    model.unconfirmed.find((attempt) => isSameMessage(attempt, text, all)) ??
    model.unconfirmed.find((attempt) => isSameMessage(attempt, text, mentions));
  if (earlier !== undefined) return { ok: true, attempt: earlier };
  // Two messages put together can name more people than one may.
  if (mentionedIds(mentions).length > MESSAGE_MENTIONS_MAX) return { ok: false, message: MESSAGE_MENTIONS_TOO_MANY_MESSAGE };
  return { ok: true, attempt: { key: newKey(), text, ...withMentions(mentions) } };
}

/**
 * The waiting message once more: with its own key, or with a new one when the
 * server gave the old key to another message or refused a mention under it.
 * `null` when it cannot go now.
 */
export function retryAttempt(
  model: DraftModel,
  newKey: () => string = () => crypto.randomUUID(),
  memberIds?: ReadonlySet<string>,
): Attempt | null {
  const waiting = openEntry(model);
  if (waiting === null || waiting.status === "sending" || model.notice?.kind === "wait") return null;
  const { key, text, mentions } = waiting;
  if (model.unconfirmed.some((attempt) => attempt.key === key)) return { key, text, ...withMentions(mentions ?? []) };
  return { key: newKey(), text, ...withMentions(membersOnly(mentions, memberIds)) };
}

export function sendFailure(error: unknown, now: number): SendFailure {
  if (!(error instanceof ApiError)) return { kind: "lost" };
  const { status, code } = error;
  if (status === 0 || status >= 500 || (status >= 200 && status < 300)) return { kind: "lost" };
  if (status === 403 || status === 404) return { kind: "denied", status };
  if (status === 429) {
    const seconds = error.retryAfterSeconds ?? CONVERSATION_RATE_LIMITS.message_send.windowSeconds;
    return { kind: "wait", until: now + seconds * 1000 };
  }
  if (code === "IDEMPOTENCY_CONFLICT") return { kind: "conflict" };
  if (code === "TRANSITION_REJECTED") return { kind: "closed" };
  const textError = error.fieldErrors.text?.[0];
  if (textError !== undefined) return { kind: "field", message: textError };
  return error.fieldErrors.mentionUserIds === undefined ? { kind: "refused" } : { kind: "mentions" };
}

function withoutEntry(model: DraftModel, key: string): readonly OutboxEntry[] {
  return model.outbox.filter((entry) => entry.key !== key);
}

function failed(model: DraftModel, key: string, failure: SendFailure): DraftModel {
  const entry = openEntry(model);
  if (entry?.key !== key) return model;
  const { text, mentions = [] } = entry;
  const mark = (status: "unknown" | "refused") => [...withoutEntry(model, key), { key, text, ...withMentions(mentions), status }];
  if (failure.kind === "lost") return { ...model, outbox: mark("unknown"), notice: null };
  const isSpent = failure.kind === "conflict" || failure.kind === "mentions";
  const next = {
    ...model,
    notice: failure,
    unconfirmed: isSpent ? model.unconfirmed.filter((earlier) => earlier.key !== key) : model.unconfirmed,
  };
  // Newer text keeps the field; the refused message waits beside it.
  return model.text.trim() === ""
    ? { ...next, text, mentions, outbox: withoutEntry(model, key) }
    : { ...next, outbox: mark("refused") };
}

export function draftReducer(model: DraftModel, event: DraftEvent): DraftModel {
  switch (event.type) {
    case "typed":
      // A `field` notice speaks about the text that just changed.
      return {
        ...model,
        text: event.text,
        mentions: mentionsAfterEdit(model.mentions, model.text, event.text, event.caret),
        notice: model.notice?.kind === "field" ? null : model.notice,
      };
    case "mentioned": {
      const { person, memberIds } = event;
      const ids = mentionedIds(membersOnly(model.mentions, memberIds));
      if (!ids.includes(person.id) && ids.length >= MESSAGE_MENTIONS_MAX) {
        return { ...model, notice: { kind: "field", message: MESSAGE_MENTIONS_TOO_MANY_MESSAGE } };
      }
      const { text, mentions } = withMention(model.text, model.mentions, event, person);
      return { ...model, text, mentions, notice: model.notice?.kind === "field" ? null : model.notice };
    }
    case "invalid":
      return { ...model, notice: { kind: "field", message: event.message } };
    case "sending": {
      const { attempt } = event;
      const waiting = openEntry(model);
      const isRetry = waiting?.text === attempt.text && (waiting.key === attempt.key || waiting.status === "refused");
      if (waiting !== null && !isRetry) return model;
      return {
        text: waiting === null ? "" : model.text,
        mentions: waiting === null ? [] : model.mentions,
        outbox: [...withoutEntry(model, waiting?.key ?? attempt.key), { ...attempt, status: "sending" }],
        unconfirmed: model.unconfirmed.some(({ key }) => key === attempt.key)
          ? model.unconfirmed
          : [...model.unconfirmed, attempt],
        notice: null,
      };
    }
    case "delivered":
      return {
        ...model,
        outbox: model.outbox.map((entry) =>
          entry.key === event.key ? { key: entry.key, text: entry.text, status: "sent", sequence: event.sequence } : entry,
        ),
        // The conversation moved on: the same words later are a new message.
        unconfirmed: [],
      };
    case "failed":
      return failed(model, event.key, event.failure);
    case "taken-back": {
      const waiting = openEntry(model);
      if (waiting === null || waiting.status === "sending") return model;
      const text = joinTexts(waiting.text, model.text);
      return {
        ...model,
        text,
        // Newer text stands at the end.
        mentions: [...(waiting.mentions ?? []), ...shiftMentions(model.mentions, text.length - model.text.length)],
        outbox: withoutEntry(model, waiting.key),
        notice: model.notice?.kind === "wait" ? model.notice : null,
      };
    }
    case "synced": {
      const outbox = model.outbox.filter((entry) => entry.status !== "sent" || entry.sequence > event.sequence);
      return outbox.length === model.outbox.length ? model : { ...model, outbox };
    }
    case "wait-over":
      return model.notice?.kind === "wait" && model.notice.until <= event.now ? { ...model, notice: null } : model;
    case "opened": {
      const stale =
        model.notice?.kind === "denied" ||
        model.notice?.kind === "closed" ||
        (model.notice?.kind === "wait" && model.notice.until <= event.now);
      return stale ? { ...model, notice: null } : model;
    }
  }
}
