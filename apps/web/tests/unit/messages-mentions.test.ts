import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  draftReducer,
  EMPTY_DRAFT,
  nextAttempt,
  openEntry,
  retryAttempt,
  sendFailure,
  type DraftEvent,
  type DraftModel,
} from "../../src/app/features/messages/message-draft";
import {
  matchingPeople,
  mentionedIds,
  mentionedPeople,
  mentionsAfterEdit,
  mentionTokenAt,
  sameNameHints,
  withMention,
} from "../../src/app/features/messages/message-mentions";

// TASK-193: who a text mentions. The text is what the person sees, so every
// change of it is played against the ranges: nobody is alerted whose name is
// not there any more, and of two equal names the right one goes.

const ANA = { id: "ana-1", name: "Ana Putri" };
const OTHER_ANA = { id: "ana-2", name: "Ana Putri" };
const BIMA = { id: "bima", name: "Bima" };
const ME = { id: "me", name: "Sari Staff" };
const ROOM = [ANA, OTHER_ANA, BIMA, ME];
const EVERYONE = new Set(ROOM.map(({ id }) => id));

function play(events: readonly DraftEvent[], from: DraftModel = EMPTY_DRAFT): DraftModel {
  return events.reduce(draftReducer, from);
}

/** Types `@` at the end and picks each person in turn. */
function mentioning(...people: readonly { id: string; name: string }[]): DraftModel {
  return people.reduce((model, person) => {
    const start = model.text.length;
    return play(
      [
        { type: "typed", text: `${model.text}@`, caret: start + 1 },
        { type: "mentioned", person, start, end: start + 1, memberIds: new Set([...EVERYONE, ...people.map(({ id }) => id)]) },
      ],
      model,
    );
  }, EMPTY_DRAFT);
}

const edit = (model: DraftModel, text: string, caret?: number) => play([{ type: "typed", text, caret }], model);
const ids = (model: DraftModel) => mentionedIds(model.mentions);
/** What each mention covers. */
const covered = (model: DraftModel) => model.mentions.map(({ start, end }) => model.text.slice(start, end));

describe("the name being typed", () => {
  it.each([
    ["@", 1, { start: 0, end: 1, query: "" }],
    ["Hi @An", 6, { start: 3, end: 6, query: "An" }],
    ["Hi @Ana Pu", 10, { start: 3, end: 10, query: "Ana Pu" }],
    ["(@An", 4, { start: 1, end: 4, query: "An" }],
    ["@An", 2, { start: 0, end: 2, query: "A" }],
    ["one\n@An", 7, { start: 4, end: 7, query: "An" }],
  ])("%j at %i", (text, caret, expected) => {
    expect(mentionTokenAt(text, caret)).toEqual(expected);
  });

  it.each([
    ["mail ana@example.test", 21],
    ["@ Ana", 5],
    ["@Ana\nnext", 9],
    ["@An", 0],
    ["no name", 7],
  ])("none in %j at %i", (text, caret) => {
    expect(mentionTokenAt(text, caret)).toBeNull();
  });

  it("matches the start of each part of a name, in any case, and never the reader", () => {
    expect(matchingPeople(ROOM, ME.id, "")).toEqual([ANA, OTHER_ANA, BIMA]);
    expect(matchingPeople(ROOM, ME.id, "pUT")).toEqual([ANA, OTHER_ANA]);
    expect(matchingPeople(ROOM, ME.id, "ana  pu")).toEqual([ANA, OTHER_ANA]);
    expect(matchingPeople(ROOM, ME.id, "ima")).toEqual([]);
    expect(matchingPeople(ROOM, ME.id, "sari")).toEqual([]);
    expect(matchingPeople([{ id: "x", name: " " }], ME.id, "unn")).toHaveLength(1);
  });
});

describe("picking", () => {
  it("puts the name in, a space after it, and the caret behind both", () => {
    expect(withMention("Hi @an", [], { start: 3, end: 6 }, ANA)).toEqual({
      text: "Hi @Ana Putri ",
      mentions: [{ userId: ANA.id, start: 3, end: 13 }],
      caret: 14,
    });
    expect(withMention("@b, thanks", [], { start: 0, end: 2 }, BIMA)).toMatchObject({ text: "@Bima , thanks", caret: 6 });
    expect(withMention("@b thanks", [], { start: 0, end: 2 }, BIMA)).toMatchObject({ text: "@Bima thanks", caret: 6 });
  });

  it("takes the rest of the name it stands in, and no other word", () => {
    expect(withMention("@Bima", [], { start: 0, end: 3 }, BIMA).text).toBe("@Bima ");
    expect(withMention("@Bifoo", [], { start: 0, end: 3 }, BIMA).text).toBe("@Bima foo");
    expect(withMention("@bima", [], { start: 0, end: 1 }, BIMA).text).toBe("@Bima bima");
    expect(withMention("@Bima x", [], { start: 0, end: 6 }, BIMA).text).toBe("@Bima x");
  });

  it("moves the mentions behind it and keeps them in order", () => {
    const model = edit(mentioning(ANA), "@b @Ana Putri ", 3);
    const picked = play([{ type: "mentioned", person: BIMA, start: 0, end: 2, memberIds: EVERYONE }], model);
    expect(covered(picked)).toEqual(["@Bima", "@Ana Putri"]);
    expect(ids(picked)).toEqual([BIMA.id, ANA.id]);
  });

  it("refuses the 21st person with a message, keeps the text, and takes one of the 20 again", () => {
    const people = Array.from({ length: 21 }, (_, index) => ({ id: `p${index}`, name: `Person ${index}` }));
    const memberIds = new Set(people.map(({ id }) => id));
    const full = mentioning(...people.slice(0, 20));
    expect(ids(full)).toHaveLength(20);
    const start = full.text.length;
    const typed = edit(full, `${full.text}@Per`);
    const refused = play([{ type: "mentioned", person: people[20]!, start, end: start + 4, memberIds }], typed);
    expect(refused).toMatchObject({ text: typed.text, notice: { kind: "field", message: "Mention at most 20 people." } });
    expect(ids(refused)).toHaveLength(20);
    const again = play([{ type: "mentioned", person: people[3]!, start, end: start + 4, memberIds }], typed);
    expect(again.notice).toBeNull();
    expect(again.mentions).toHaveLength(21);
    expect(nextAttempt(again)).toMatchObject({ ok: true });
    // Somebody who left takes no place.
    memberIds.delete("p0");
    const replaced = play([{ type: "mentioned", person: people[20]!, start, end: start + 4, memberIds }], typed);
    expect(ids(replaced)).toHaveLength(21);
    const next = nextAttempt(replaced, () => "k1", memberIds);
    expect(next.ok && next.attempt.mentions?.map(({ userId }) => userId)).toEqual(people.slice(1).map(({ id }) => id));
  });
});

describe("editing the text", () => {
  const both = mentioning(ANA, OTHER_ANA);

  it("moves with text before, between and behind", () => {
    const model = edit(edit(both, `Hello ${both.text}`, 6), `Hello ${both.text}bye`);
    expect(covered(model)).toEqual(["@Ana Putri", "@Ana Putri"]);
    expect(ids(model)).toEqual([ANA.id, OTHER_ANA.id]);
  });

  it("of two equal names the deleted one goes", () => {
    expect(both.text).toBe("@Ana Putri @Ana Putri ");
    expect(ids(edit(both, "@Ana Putri ", 0))).toEqual([OTHER_ANA.id]);
    expect(ids(edit(both, "@Ana Putri ", 11))).toEqual([ANA.id]);
  });

  it("ends with one letter less or more in the name, and the text stays", () => {
    const one = mentioning(BIMA);
    expect(edit(one, "@Bim ", 4)).toMatchObject({ text: "@Bim ", mentions: [] });
    expect(edit(one, "@Bixma ", 4)).toMatchObject({ mentions: [] });
    expect(edit(one, "@Bimas ", 6)).toMatchObject({ mentions: [] });
    expect(edit(one, "Bima ", 0)).toMatchObject({ mentions: [] });
    expect(edit(one, "", 0)).toMatchObject({ mentions: [] });
    // It does not come back by itself.
    expect(ids(edit(edit(one, "@Bim ", 4), "@Bima ", 5))).toEqual([]);
  });

  it("ends with a word directly before it, and stays behind a sign", () => {
    const one = edit(mentioning(BIMA), "hi @Bima ", 3);
    expect(covered(one)).toEqual(["@Bima"]);
    expect(edit(one, "hi@Bima ", 2)).toMatchObject({ text: "hi@Bima ", mentions: [] });
    expect(edit(mentioning(BIMA), "é@Bima ", 1).mentions).toEqual([]);
    expect(covered(edit(one, "hi (@Bima ", 4))).toEqual(["@Bima"]);
  });

  it("stays without the space, before a sign and before a line break", () => {
    const one = mentioning(BIMA);
    for (const text of ["@Bima", "@Bima, hi", "@Bima\nhi", "@Bima’s"]) expect(covered(edit(one, text)), text).toEqual(["@Bima"]);
  });

  it("finds the change without a caret that fits", () => {
    const at = both.mentions;
    expect(mentionsAfterEdit(at, both.text, `x ${both.text}`, 0)).toEqual(at.map((m) => ({ ...m, start: m.start + 2, end: m.end + 2 })));
    expect(mentionsAfterEdit(at, both.text, "", 0)).toEqual([]);
    expect(mentionsAfterEdit(at, both.text, "something else")).toEqual([]);
  });
});

describe("sending", () => {
  /** The attempt for the field, sent as `key`. */
  function sent(model: DraftModel, key = "k1"): DraftModel {
    const next = nextAttempt(model, () => key, EVERYONE);
    if (!next.ok) throw new Error(next.message);
    return play([{ type: "sending", attempt: next.attempt }], model);
  }
  const lost = { kind: "lost" } as const;

  it("takes the people along, with ranges that fit the trimmed text, and leaves none in the field", () => {
    const model = edit(mentioning(BIMA), "  @Bima ", 2);
    const next = nextAttempt(model, () => "k1", EVERYONE);
    expect(next).toEqual({ ok: true, attempt: { key: "k1", text: "@Bima", mentions: [{ userId: BIMA.id, start: 0, end: 5 }] } });
    expect(sent(model)).toMatchObject({ text: "", mentions: [], outbox: [{ status: "sending", mentions: [{ userId: BIMA.id }] }] });
  });

  it("keeps them over a lost answer, a refusal and Edit", () => {
    const waiting = play([{ type: "failed", key: "k1", failure: lost }], sent(mentioning(BIMA)));
    expect(retryAttempt(waiting, () => "k2", EVERYONE)).toMatchObject({ key: "k1", mentions: [{ userId: BIMA.id }] });
    const back = play([{ type: "failed", key: "k1", failure: { kind: "refused" } }], sent(mentioning(BIMA)));
    expect(back).toMatchObject({ text: "@Bima", mentions: [{ userId: BIMA.id, start: 0, end: 5 }] });
    const newer = play([{ type: "failed", key: "k1", failure: lost }], { ...sent(mentioning(BIMA)), ...pickText(mentioning(ANA)) });
    const joined = play([{ type: "taken-back" }], newer);
    expect(joined.text).toBe("@Bima\n\n@Ana Putri ");
    expect(covered(joined)).toEqual(["@Bima", "@Ana Putri"]);
    expect(ids(joined)).toEqual([BIMA.id, ANA.id]);
  });

  it("repeats a message that may be stored exactly, also when a mentioned person left", () => {
    const waiting = play([{ type: "failed", key: "k1", failure: lost }], sent(mentioning(BIMA)));
    const without = new Set([ANA.id]);
    expect(retryAttempt(waiting, () => "k2", without)).toMatchObject({ key: "k1", mentions: [{ userId: BIMA.id }] });
    const back = play([{ type: "taken-back" }], waiting);
    expect(nextAttempt(back, () => "k2", without)).toMatchObject({ attempt: { key: "k1", mentions: [{ userId: BIMA.id }] } });
  });

  it("gives the same words with other people another key", () => {
    const waiting = play([{ type: "failed", key: "k1", failure: lost }, { type: "taken-back" }], sent(mentioning(ANA)));
    const other = { ...waiting, mentions: [{ ...waiting.mentions[0]!, userId: OTHER_ANA.id }] };
    expect(nextAttempt(other, () => "k2", EVERYONE)).toMatchObject({ attempt: { key: "k2", mentions: [{ userId: OTHER_ANA.id }] } });
    expect(nextAttempt({ ...waiting, mentions: [] }, () => "k2", EVERYONE)).toEqual({ ok: true, attempt: { key: "k2", text: "@Ana Putri" } });
  });

  it("after a refused mention sends without the person who left, under a new key", () => {
    const refusal = new ApiError({
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Refused",
      requestId: null,
      fieldErrors: { mentionUserIds: ["Mention only people in this conversation."] },
    });
    const failure = sendFailure(refusal, 0);
    expect(failure).toEqual({ kind: "mentions" });
    const back = play([{ type: "failed", key: "k1", failure }], sent(mentioning(ANA, BIMA)));
    const next = nextAttempt(back, () => "k2", new Set([ANA.id]));
    expect(next).toMatchObject({ ok: true, attempt: { key: "k2", text: "@Ana Putri @Bima" } });
    expect(next.ok && next.attempt.mentions?.map(({ userId }) => userId)).toEqual([ANA.id]);
    // The same beside newer text.
    const beside = play([{ type: "failed", key: "k1", failure }], { ...sent(mentioning(ANA, BIMA)), text: "Newer" });
    expect(openEntry(beside)?.status).toBe("refused");
    const again = retryAttempt(beside, () => "k2", new Set([ANA.id]));
    expect(again?.key).toBe("k2");
    expect(again?.mentions?.map(({ userId }) => userId)).toEqual([ANA.id]);
  });

  it("does not send two messages put together that name more than 20 people", () => {
    const people = Array.from({ length: 21 }, (_, index) => ({ id: `p${index}`, name: `Person ${index}` }));
    const all = [...mentioning(...people.slice(0, 11)).mentions, ...mentioning(...people.slice(11)).mentions];
    expect(nextAttempt({ ...EMPTY_DRAFT, text: "x", mentions: all })).toEqual({ ok: false, message: "Mention at most 20 people." });
  });
});

function pickText({ text, mentions }: DraftModel) {
  return { text, mentions };
}

describe("who the names are", () => {
  it("names a person once, and by the text the ones who left", () => {
    const model = mentioning(BIMA, ANA, BIMA);
    expect(mentionedPeople(model.text, model.mentions, [BIMA])).toEqual({ people: [BIMA], gone: ["Ana Putri"] });
  });

  it("tells equal names apart by what is known of them, then by a number, and leaves other names alone", () => {
    expect([...sameNameHints(ROOM, (id) => (id === ANA.id ? "Director" : "Staff"))]).toEqual([
      [ANA.id, "Director"],
      [OTHER_ANA.id, "Staff"],
    ]);
    expect([...sameNameHints(ROOM, () => "Staff").values()]).toEqual(["Staff, 1 of 2", "Staff, 2 of 2"]);
    expect([...sameNameHints(ROOM, () => undefined).values()]).toEqual(["1 of 2", "2 of 2"]);
  });
});
