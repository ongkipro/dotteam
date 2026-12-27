import {
  CONVERSATION_RATE_LIMITS,
  messageTextSchema,
} from "@dotteam/shared/contracts/conversations";
import { ApiError } from "../../api/client";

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

/** A text with the Idempotency-Key that every attempt to send it uses. */
export interface Attempt {
  key: string;
  text: string;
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
  /** Oldest first. Only the last entry can be anything but `sent`. */
  outbox: readonly OutboxEntry[];
  /** Attempts without a confirmed end: the same text sent again keeps its key. */
  unconfirmed: readonly Attempt[];
  notice: DraftNotice | null;
}

export type DraftEvent =
  | { type: "typed"; text: string }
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

export const EMPTY_DRAFT: DraftModel = { text: "", outbox: [], unconfirmed: [], notice: null };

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

/** The attempt for the field, or what is wrong with its text. */
export function nextAttempt(
  model: DraftModel,
  newKey: () => string = () => crypto.randomUUID(),
): { ok: true; attempt: Attempt } | { ok: false; message: string } {
  const parsed = messageTextSchema.safeParse(model.text);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the text." };
  const text = parsed.data;
  const attempt = model.unconfirmed.find((earlier) => earlier.text === text) ?? { key: newKey(), text };
  return { ok: true, attempt };
}

/**
 * The waiting message once more: with its own key, or with a new one when the
 * server gave the old key to another message. `null` when it cannot go now.
 */
export function retryAttempt(model: DraftModel, newKey: () => string = () => crypto.randomUUID()): Attempt | null {
  const waiting = openEntry(model);
  if (waiting === null || waiting.status === "sending" || model.notice?.kind === "wait") return null;
  const usable = model.unconfirmed.some(({ key }) => key === waiting.key);
  return { key: usable ? waiting.key : newKey(), text: waiting.text };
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
  return textError === undefined ? { kind: "refused" } : { kind: "field", message: textError };
}

function withoutEntry(model: DraftModel, key: string): readonly OutboxEntry[] {
  return model.outbox.filter((entry) => entry.key !== key);
}

function failed(model: DraftModel, key: string, failure: SendFailure): DraftModel {
  const entry = openEntry(model);
  if (entry?.key !== key) return model;
  const mark = (status: "unknown" | "refused") => [...withoutEntry(model, key), { key, text: entry.text, status }];
  if (failure.kind === "lost") return { ...model, outbox: mark("unknown"), notice: null };
  const next = {
    ...model,
    notice: failure,
    unconfirmed: failure.kind === "conflict" ? model.unconfirmed.filter((earlier) => earlier.key !== key) : model.unconfirmed,
  };
  // Newer text keeps the field; the refused message waits beside it.
  return model.text.trim() === ""
    ? { ...next, text: entry.text, outbox: withoutEntry(model, key) }
    : { ...next, outbox: mark("refused") };
}

export function draftReducer(model: DraftModel, event: DraftEvent): DraftModel {
  switch (event.type) {
    case "typed":
      // A `field` notice speaks about the text that just changed.
      return { ...model, text: event.text, notice: model.notice?.kind === "field" ? null : model.notice };
    case "invalid":
      return { ...model, notice: { kind: "field", message: event.message } };
    case "sending": {
      const { attempt } = event;
      const waiting = openEntry(model);
      const isRetry = waiting?.text === attempt.text && (waiting.key === attempt.key || waiting.status === "refused");
      if (waiting !== null && !isRetry) return model;
      return {
        text: waiting === null ? "" : model.text,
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
        outbox: model.outbox.map(({ key, text, ...entry }) =>
          key === event.key ? { key, text, status: "sent", sequence: event.sequence } : { key, text, ...entry },
        ),
        // The conversation moved on: the same words later are a new message.
        unconfirmed: [],
      };
    case "failed":
      return failed(model, event.key, event.failure);
    case "taken-back": {
      const waiting = openEntry(model);
      if (waiting === null || waiting.status === "sending") return model;
      return {
        ...model,
        text: joinTexts(waiting.text, model.text),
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
