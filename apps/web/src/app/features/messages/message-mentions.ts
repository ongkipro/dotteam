import { normalizeName } from "@dotteam/shared/contracts/common";
import { personName } from "../../../components/execution/logic/task-labels";

// Mentions in the text of a draft (`ui.message-admin`, TASK-193, UI-11). The
// text holds a plain `@Name`; which person it means is a range over that text
// with their id, so two people with the same name stay apart. A change that
// touches the range, or puts a word directly before or after it, ends the
// mention and leaves the text: nobody is alerted whose name is not there. No
// name is kept beside the text.

/** `@Name` of one person at `[start, end)` of the draft's text. */
export interface Mention {
  userId: string;
  start: number;
  end: number;
}

export interface Person {
  id: string;
  name: string;
}

/** An `@` with the name typed after it so far, up to the caret. */
export interface MentionToken {
  start: number;
  end: number;
  query: string;
}

/** The same rule as for the mentions of a stored message (`commentBodySegments`). */
const WORD_CHARACTER = /[\p{L}\p{N}_]/u;
const WORD_REST = /^[\p{L}\p{N}_]*/u;

export function mentionedIds(mentions: readonly Mention[]): string[] {
  return [...new Set(mentions.map(({ userId }) => userId))];
}

export function shiftMentions(mentions: readonly Mention[], by: number): Mention[] {
  return mentions.map(({ userId, start, end }) => ({ userId, start: start + by, end: end + by }));
}

/** Whether the character right before `index` belongs to a word: an `@` there is part of an address. */
function followsWord(text: string, index: number): boolean {
  return /[\p{L}\p{N}_]$/u.test(text.slice(0, index));
}

/** Mentions that stand alone in `text`: no word runs into the `@` or on from the name. */
function wholeNames(mentions: readonly Mention[], text: string): Mention[] {
  return mentions.filter(
    ({ start, end }) => !followsWord(text, start) && !WORD_CHARACTER.test(String.fromCodePoint(text.codePointAt(end) ?? 0x20)),
  );
}

/**
 * The mentions after the text changed from `before` to `after`. `caret` is
 * where the change ended; it decides which one of two equal names was deleted.
 */
export function mentionsAfterEdit(
  mentions: readonly Mention[],
  before: string,
  after: string,
  caret: number = after.length,
): readonly Mention[] {
  if (mentions.length === 0) return mentions;
  const shorter = Math.min(before.length, after.length);
  let kept = after.length - caret;
  if (kept > shorter || !before.endsWith(after.slice(caret))) {
    kept = 0;
    while (kept < shorter && before.at(-1 - kept) === after.at(-1 - kept)) kept += 1;
  }
  let same = 0;
  while (same < shorter - kept && before[same] === after[same]) same += 1;
  const moved = after.length - before.length;
  const left = mentions.flatMap((mention) => {
    if (mention.end <= same) return [mention];
    return mention.start >= before.length - kept ? shiftMentions([mention], moved) : [];
  });
  return wholeNames(left, after);
}

/** The name being typed at `caret`; `null` where an `@` starts none, as in an address. */
export function mentionTokenAt(text: string, caret: number): MentionToken | null {
  if (caret === 0) return null;
  const start = text.lastIndexOf("@", caret - 1);
  if (start === -1 || followsWord(text, start)) return null;
  const query = text.slice(start + 1, caret);
  return /^\s|\n/u.test(query) ? null : { start, end: caret, query };
}

function nameHas(name: string, query: string): boolean {
  return ` ${normalizeName(personName(name))}`.includes(` ${normalizeName(query)}`);
}

/** People of the room, without the reader, with a part of their name that starts with `query`. */
export function matchingPeople<P extends Person>(members: readonly P[], readerId: string, query: string): P[] {
  return members.filter(({ id, name }) => id !== readerId && nameHas(name, query));
}

/** Puts `@Name ` in the place of what was typed of it, with the rest of a word that belongs to the name. */
export function withMention(
  text: string,
  mentions: readonly Mention[],
  { start, end }: { start: number; end: number },
  person: Person,
): { text: string; mentions: readonly Mention[]; caret: number } {
  const label = `@${personName(person.name).trim()}`;
  const wordRest = WORD_REST.exec(text.slice(end))![0];
  // Only letters that go on with the name: a word that stood there already is not part of it.
  const goesOn = followsWord(text, end) && nameHas(person.name, text.slice(start + 1, end) + wordRest);
  const wordEnd = goesOn ? end + wordRest.length : end;
  const rest = text.slice(wordEnd);
  const next = `${text.slice(0, start)}${label}${rest.startsWith(" ") ? "" : " "}${rest}`;
  const added: Mention = { userId: person.id, start, end: start + label.length };
  const moved = next.length - text.length;
  const others = mentions.flatMap((mention) => {
    if (mention.end <= start) return [mention];
    return mention.start >= wordEnd ? shiftMentions([mention], moved) : [];
  });
  return { text: next, mentions: [...others, added].sort((a, b) => a.start - b.start), caret: added.end + 1 };
}

/** The people to alert, and the names in the text of people who left the room since. */
export function mentionedPeople<P extends Person>(text: string, mentions: readonly Mention[], members: readonly P[]) {
  const byId = new Map(members.map((member) => [member.id, member]));
  const people = new Map<string, P>();
  const gone = new Map<string, string>();
  for (const { userId, start, end } of mentions) {
    const member = byId.get(userId);
    if (member === undefined) gone.set(userId, text.slice(start + 1, end));
    else people.set(userId, member);
  }
  return { people: [...people.values()], gone: [...gone.values()] };
}

/** What tells members with the same name apart: role and teams, and a number where those are the same too. */
export function sameNameHints(
  members: readonly Person[],
  detailsOf: (userId: string) => string | undefined,
): ReadonlyMap<string, string> {
  const groups = new Map<string, Person[]>();
  for (const member of members) {
    const name = normalizeName(personName(member.name));
    groups.set(name, [...(groups.get(name) ?? []), member]);
  }
  const hints = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const details = group.map(({ id }) => detailsOf(id) ?? "");
    group.forEach(({ id }, index) => {
      const own = details[index]!;
      const isOnly = own !== "" && details.indexOf(own) === details.lastIndexOf(own);
      hints.set(id, isOnly ? own : [own, `${index + 1} of ${group.length}`].filter((part) => part !== "").join(", "));
    });
  }
  return hints;
}
