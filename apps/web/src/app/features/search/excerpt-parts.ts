import { normalizeName } from "@dotteam/shared/contracts/common";

// The marked matches in the excerpt of a message hit (`ui.message-search`, TASK-192).

/** A piece of an excerpt; `hit` marks a match of the query. */
export interface ExcerptPart {
  text: string;
  hit: boolean;
}

/**
 * Splits an excerpt at the matches of the query, compared as the server does.
 * Every character is normalized by itself and remembers where it came from,
 * because NFKC and lowercase can change lengths. One that only composes with
 * its neighbor may leave a match unmarked, never a wrong one marked.
 */
export function excerptParts(excerpt: string, q: string | undefined): ExcerptPart[] {
  const wanted = normalizeName(q ?? "");
  let key = "";
  /** For each code unit of `key`: start and end of its character in `excerpt`. */
  const origin: { start: number; end: number }[] = [];
  let start = 0;
  for (const character of excerpt) {
    const end = start + character.length;
    const normalized = character.normalize("NFKC").toLowerCase();
    key += normalized;
    for (let unit = 0; unit < normalized.length; unit += 1) origin.push({ start, end });
    start = end;
  }
  const parts: ExcerptPart[] = [];
  let shown = 0;
  let at = wanted === "" ? -1 : key.indexOf(wanted);
  while (at >= 0) {
    const from = Math.max(shown, origin[at]!.start);
    const to = origin[at + wanted.length - 1]!.end;
    if (from > shown) parts.push({ text: excerpt.slice(shown, from), hit: false });
    if (to > from) parts.push({ text: excerpt.slice(from, to), hit: true });
    shown = Math.max(shown, to);
    at = key.indexOf(wanted, at + wanted.length);
  }
  if (shown < excerpt.length) parts.push({ text: excerpt.slice(shown), hit: false });
  return parts;
}
