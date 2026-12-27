import { CONVERSATION_READ_ONLY_REASONS } from "@dotteam/shared/contracts/conversations";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  draftReducer,
  EMPTY_DRAFT,
  hasUnsentText,
  nextAttempt,
  openEntry,
  retryAttempt,
  sendBlock,
  sendFailure,
  unsentText,
  type DraftEvent,
  type DraftModel,
  type SendFailure,
} from "../../src/app/features/messages/message-draft";

// TASK-114: what happens to unsent text. Every event of a send is played
// against text typed before, during and after it; no order may lose text that
// is not confirmed as stored, or send one message under two keys.

const NOW = 1_800_000_000_000;

function play(events: readonly DraftEvent[], from: DraftModel = EMPTY_DRAFT): DraftModel {
  return events.reduce(draftReducer, from);
}

/** Types `text`, sends it as `key` and, when given, types `newer` before the answer. */
function sending(text: string, key: string, newer = ""): DraftModel {
  const typed = play([{ type: "typed", text }]);
  const next = nextAttempt(typed, () => key);
  if (!next.ok) throw new Error(next.message);
  const sent = play([{ type: "sending", attempt: next.attempt }], typed);
  return newer === "" ? sent : play([{ type: "typed", text: newer }], sent);
}

const fail = (key: string, failure: SendFailure): DraftEvent => ({ type: "failed", key, failure });
const WAIT: SendFailure = { kind: "wait", until: NOW + 40_000 };

function refusal(status: number, code: ApiError["code"], more: { reason?: string; text?: string; retryAfterSeconds?: number } = {}) {
  return new ApiError({
    status,
    code,
    message: "Refused",
    requestId: null,
    reason: more.reason,
    fieldErrors: more.text === undefined ? {} : { text: [more.text] },
    retryAfterSeconds: more.retryAfterSeconds,
  });
}

describe("sending", () => {
  it("moves the trimmed text into the outbox and leaves the field free for newer text", () => {
    const model = sending("  First  ", "k1", "Second");
    expect(model).toMatchObject({ text: "Second", outbox: [{ key: "k1", text: "First", status: "sending" }], notice: null });
    expect(sendBlock(model)).toBe("sending");
  });

  it("sends nothing for a blank field and names what is wrong with a text over the limit", () => {
    expect(sendBlock(play([{ type: "typed", text: " \n " }]))).toBe("empty");
    const long = play([{ type: "typed", text: "x".repeat(4001) }]);
    const next = nextAttempt(long);
    expect(next).toEqual({ ok: false, message: "Use at most 4000 characters." });
    const invalid = play([{ type: "invalid", message: "Use at most 4000 characters." }], long);
    expect(invalid.text).toHaveLength(4001);
    expect(invalid.notice).toEqual({ kind: "field", message: "Use at most 4000 characters." });
    expect(play([{ type: "typed", text: "short" }], invalid).notice).toBeNull();
  });

  it("takes no second message while one is under way", () => {
    const model = sending("First", "k1", "Second");
    expect(play([{ type: "sending", attempt: { key: "k2", text: "Second" } }], model)).toBe(model);
  });

  it("shows a stored message until the history holds it, and never touches newer text", () => {
    const delivered = play([{ type: "delivered", key: "k1", sequence: 7 }], sending("First", "k1", "Second"));
    expect(delivered).toMatchObject({ text: "Second", outbox: [{ key: "k1", status: "sent", sequence: 7 }] });
    expect(sendBlock(delivered)).toBeNull();
    expect(play([{ type: "synced", sequence: 6 }], delivered)).toBe(delivered);
    expect(play([{ type: "synced", sequence: 7 }], delivered)).toMatchObject({ text: "Second", outbox: [] });
  });

  it("keeps the order of two messages when the history is late", () => {
    const first = play([{ type: "delivered", key: "k1", sequence: 7 }], sending("First", "k1", "Second"));
    const both = play([{ type: "sending", attempt: { key: "k2", text: "Second" } }], first);
    expect(both.outbox.map(({ key, status }) => [key, status])).toEqual([
      ["k1", "sent"],
      ["k2", "sending"],
    ]);
  });

  it("gives the same words a new key once a message was stored", () => {
    const done = play([{ type: "delivered", key: "k1", sequence: 7 }, { type: "typed", text: "First" }], sending("First", "k1"));
    expect(nextAttempt(done, () => "k2")).toEqual({ ok: true, attempt: { key: "k2", text: "First" } });
  });
});

describe("a lost answer", () => {
  const lost = play([fail("k1", { kind: "lost" })], sending("First", "k1", "Second"));

  it("keeps the message waiting beside newer text and blocks the next one", () => {
    expect(lost).toMatchObject({ text: "Second", outbox: [{ key: "k1", text: "First", status: "unknown" }] });
    expect(sendBlock(lost)).toBe("unsettled");
    expect(hasUnsentText(lost)).toBe(true);
  });

  it("is retried with the same key and leaves the newer text alone", () => {
    const again = play([{ type: "sending", attempt: { key: "k1", text: "First" } }], lost);
    expect(again).toMatchObject({ text: "Second", outbox: [{ key: "k1", text: "First", status: "sending" }] });
    expect(again.outbox).toHaveLength(1);
    expect(play([{ type: "delivered", key: "k1", sequence: 9 }], again).text).toBe("Second");
  });

  it("goes back into the field before newer text, and the same words keep their key", () => {
    const joined = play([{ type: "taken-back" }], lost);
    expect(joined).toMatchObject({ text: "First\n\nSecond", outbox: [] });
    // Sent as it is, without another keystroke: it is not the message of `k1`.
    expect(nextAttempt(joined, () => "k2")).toEqual({ ok: true, attempt: { key: "k2", text: "First\n\nSecond" } });
    const alone = play([fail("k1", { kind: "lost" }), { type: "taken-back" }], sending("First", "k1"));
    expect(alone.text).toBe("First");
    expect(nextAttempt(alone, () => "k2")).toEqual({ ok: true, attempt: { key: "k1", text: "First" } });
    const edited = play([{ type: "typed", text: "First, better" }], alone);
    expect(nextAttempt(edited, () => "k2")).toMatchObject({ attempt: { key: "k2" } });
  });

  it("cannot be taken back while the retry is under way", () => {
    const again = play([{ type: "sending", attempt: { key: "k1", text: "First" } }], lost);
    expect(play([{ type: "taken-back" }], again)).toBe(again);
  });
});

describe("a refusal", () => {
  const refusals: SendFailure[] = [
    { kind: "field", message: "Write a message." },
    WAIT,
    { kind: "closed" },
    { kind: "denied", status: 403 },
    { kind: "denied", status: 404 },
    { kind: "conflict" },
    { kind: "refused" },
  ];

  it.each(refusals)("$kind puts the text back into an empty field and says why", (failure) => {
    const model = play([fail("k1", failure)], sending("First", "k1"));
    expect(model).toMatchObject({ text: "First", outbox: [], notice: failure });
  });

  it.each(refusals)("$kind keeps both texts when newer text is in the field", (failure) => {
    const model = play([fail("k1", failure)], sending("First", "k1", "Second"));
    expect(model).toMatchObject({ text: "Second", outbox: [{ key: "k1", text: "First", status: "refused" }], notice: failure });
    expect(unsentText(model)).toBe("First\n\nSecond");
  });

  it("holds the next message until the rate window ends, also over typing and taking back", () => {
    const waiting = play([fail("k1", WAIT), { type: "typed", text: "First, longer" }], sending("First", "k1"));
    expect(sendBlock(waiting)).toBe("waiting");
    expect(play([{ type: "wait-over", now: NOW + 39_999 }], waiting)).toBe(waiting);
    const over = play([{ type: "wait-over", now: NOW + 40_000 }], waiting);
    expect(over).toMatchObject({ text: "First, longer", notice: null });
    expect(sendBlock(over)).toBeNull();
    const beside = play([fail("k1", WAIT), { type: "taken-back" }], sending("First", "k1", "Second"));
    expect(beside).toMatchObject({ text: "First\n\nSecond", notice: WAIT });
  });

  it("uses a new key after the old one turned out to belong to another message", () => {
    const model = play([fail("k1", { kind: "conflict" })], sending("First", "k1"));
    expect(nextAttempt(model, () => "k2")).toEqual({ ok: true, attempt: { key: "k2", text: "First" } });
  });

  it("retries a conflicted message beside newer text with a new key, any other one with its own", () => {
    const conflicted = play([fail("k1", { kind: "conflict" })], sending("First", "k1", "Second"));
    const attempt = retryAttempt(conflicted, () => "k2");
    expect(attempt).toEqual({ key: "k2", text: "First" });
    const again = play([{ type: "sending", attempt: attempt! }], conflicted);
    expect(again).toMatchObject({ text: "Second", outbox: [{ key: "k2", text: "First", status: "sending" }], notice: null });
    expect(again.outbox).toHaveLength(1);
    // A lost answer to the retry keeps the new key.
    expect(retryAttempt(play([fail("k2", { kind: "lost" })], again), () => "k3")).toEqual({ key: "k2", text: "First" });
    const refused = play([fail("k1", { kind: "refused" })], sending("First", "k1", "Second"));
    expect(retryAttempt(refused, () => "k2")).toEqual({ key: "k1", text: "First" });
  });

  it("lets nothing overtake a refused message, and retries it only after the wait", () => {
    const beside = play([fail("k1", WAIT)], sending("First", "k1", "Second"));
    expect(sendBlock(beside)).toBe("unsettled");
    expect(retryAttempt(beside)).toBeNull();
    const over = play([{ type: "wait-over", now: NOW + 40_000 }], beside);
    expect(over).toMatchObject({ text: "Second", outbox: [{ key: "k1", status: "refused" }], notice: null });
    expect(sendBlock(over)).toBe("unsettled");
    expect(play([{ type: "sending", attempt: { key: "k2", text: "Second" } }], over)).toBe(over);
    const again = play([{ type: "sending", attempt: retryAttempt(over)! }], over);
    expect(again).toMatchObject({ text: "Second", outbox: [{ key: "k1", text: "First", status: "sending" }] });
    expect(retryAttempt(again)).toBeNull();
  });

  it("ignores an answer for a message that is not under way", () => {
    const model = sending("First", "k1");
    expect(play([fail("other", { kind: "refused" })], model)).toBe(model);
  });
});

describe("a stored message that the history does not hold yet, and the next one", () => {
  const stored = play([{ type: "delivered", key: "k1", sequence: 7 }], sending("First", "k1", "Second"));
  const both = play([{ type: "sending", attempt: { key: "k2", text: "Second" } }], stored);

  it("a refresh takes away the stored one only", () => {
    const model = play([{ type: "synced", sequence: 7 }], both);
    expect(model.outbox).toEqual([{ key: "k2", text: "Second", status: "sending" }]);
  });

  it("a refusal, a lost answer and taking back touch the next one only", () => {
    const refused = play([fail("k2", WAIT)], both);
    expect(refused).toMatchObject({ text: "Second", outbox: [{ key: "k1", status: "sent" }], notice: WAIT });
    expect(refused.outbox).toHaveLength(1);
    const lost = play([fail("k2", { kind: "lost" })], both);
    expect(lost.outbox.map(({ key, status }) => [key, status])).toEqual([
      ["k1", "sent"],
      ["k2", "unknown"],
    ]);
    expect(unsentText(lost)).toBe("Second");
    const back = play([{ type: "taken-back" }], lost);
    expect(back).toMatchObject({ text: "Second", outbox: [{ key: "k1", status: "sent" }] });
    expect(back.outbox).toHaveLength(1);
  });
});

describe("hasUnsentText", () => {
  const sent = sending("First", "k1");
  it.each([
    ["an untouched room", EMPTY_DRAFT, false],
    ["blanks", play([{ type: "typed", text: " \n " }]), false],
    ["typed text", play([{ type: "typed", text: "First" }]), true],
    ["a message under way", sent, true],
    ["a message without an answer", play([fail("k1", { kind: "lost" })], sent), true],
    ["a refused message, the newer text deleted", play([fail("k1", { kind: "refused" }), { type: "typed", text: "" }], sending("First", "k1", "Second")), true],
    ["a stored message", play([{ type: "delivered", key: "k1", sequence: 7 }], sent), false],
  ])("%s", (_name, model, expected) => {
    expect(hasUnsentText(model)).toBe(expected);
  });
});

describe("opening the room again", () => {
  it("drops what a past denial or a closed room said, and keeps the text", () => {
    for (const failure of [{ kind: "closed" }, { kind: "denied", status: 404 }] as const) {
      const model = play([fail("k1", failure), { type: "opened", now: NOW }], sending("First", "k1"));
      expect(model).toMatchObject({ text: "First", notice: null });
    }
  });

  it("keeps a wait that still runs and a lost message", () => {
    const waiting = play([fail("k1", WAIT)], sending("First", "k1"));
    expect(play([{ type: "opened", now: NOW }], waiting)).toBe(waiting);
    expect(play([{ type: "opened", now: NOW + 40_000 }], waiting).notice).toBeNull();
    const lost = play([fail("k1", { kind: "lost" }), { type: "opened", now: NOW }], sending("First", "k1"));
    expect(openEntry(lost)).toMatchObject({ key: "k1", status: "unknown" });
  });
});

describe("sendFailure", () => {
  it("keeps the text of a message that the end of the session refused", () => {
    const failure = sendFailure(refusal(401, "AUTH_REQUIRED"), NOW);
    expect(play([fail("k1", failure)], sending("First", "k1"))).toMatchObject({ text: "First", outbox: [], notice: { kind: "refused" } });
  });

  it.each([
    ["no connection", refusal(0, "TEMPORARILY_UNAVAILABLE"), { kind: "lost" }],
    ["an unreadable success", refusal(201, "TEMPORARILY_UNAVAILABLE"), { kind: "lost" }],
    ["a 500", refusal(500, "TEMPORARILY_UNAVAILABLE"), { kind: "lost" }],
    ["a 503", refusal(503, "TEMPORARILY_UNAVAILABLE"), { kind: "lost" }],
    ["another error", new TypeError("x"), { kind: "lost" }],
    ["a 403", refusal(403, "FORBIDDEN"), { kind: "denied", status: 403 }],
    ["a 404", refusal(404, "NOT_FOUND"), { kind: "denied", status: 404 }],
    ["a 409", refusal(409, "IDEMPOTENCY_CONFLICT"), { kind: "conflict" }],
    ["a closed room", refusal(422, "TRANSITION_REJECTED", { reason: CONVERSATION_READ_ONLY_REASONS.archived }), { kind: "closed" }],
    ["a closed project", refusal(422, "TRANSITION_REJECTED", { reason: CONVERSATION_READ_ONLY_REASONS.projectClosed }), { kind: "closed" }],
    ["the end of the session", refusal(401, "AUTH_REQUIRED"), { kind: "refused" }],
    ["a refused text", refusal(422, "VALIDATION_FAILED", { text: "Write a message." }), { kind: "field", message: "Write a message." }],
    ["another 422", refusal(422, "VALIDATION_FAILED"), { kind: "refused" }],
    ["a 429", refusal(429, "RATE_LIMITED", { retryAfterSeconds: 12 }), { kind: "wait", until: NOW + 12_000 }],
    ["a 429 without a time", refusal(429, "RATE_LIMITED"), { kind: "wait", until: NOW + 60_000 }],
    ["a 429 that names another code", refusal(429, "TEMPORARILY_UNAVAILABLE", { retryAfterSeconds: 7 }), { kind: "wait", until: NOW + 7_000 }],
  ])("reads %s", (_name, error, expected) => {
    expect(sendFailure(error, NOW)).toEqual(expected);
  });
});
