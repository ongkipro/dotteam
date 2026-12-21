import { commentBodySchema } from "@dotteam/shared/contracts/comments";
import type { TaskPerson } from "@dotteam/shared/contracts/tasks";

// Plain-text comment bodies (`ui.comment-thread`, TASK-062 rules,
// `B02-L2-12`). A body is never parsed as HTML or Markdown: it is split only
// into text runs and `@Name` mention runs, and each run is rendered as a text
// node. Before sending, pasted vertical tab (U+000B) and form feed (U+000C)
// soft breaks become `\n`; the shared `commentBodySchema` then decides
// (1–5000 UTF-16 units, one non-space character, no other control character
// than tab/LF/CR, no lone surrogate).

// eslint-disable-next-line no-control-regex
const SOFT_BREAK_PATTERN = /[\u000b\u000c]/g;

/** Turns pasted U+000B/U+000C soft breaks into `\n`; nothing else changes (no trim). */
export function normalizeCommentBody(body: string): string {
  return body.replace(SOFT_BREAK_PATTERN, "\n");
}

/** The first `commentBodySchema` message for a body as it will be sent, or `null` when it is valid. */
export function commentBodyError(body: string): string | null {
  const result = commentBodySchema.safeParse(body);
  return result.success ? null : (result.error.issues[0]?.message ?? "Check this comment.");
}

export type CommentBodySegment =
  | { kind: "text"; text: string }
  | { kind: "mention"; person: TaskPerson; text: string };

export interface CommentBodyParts {
  segments: CommentBodySegment[];
  /** Mentioned people whose `@Name` does not appear in the body, in mention order. */
  unplacedMentions: TaskPerson[];
}

const NAME_CONTINUATION = /[\p{L}\p{N}_]/u;

/**
 * Splits a body into text and `@Name` runs for the mentioned people. A run
 * matches the exact stored name after `@`, longest name first, and only when
 * the next character does not continue a word (`@Ana` is not found inside
 * `@Anaya`). Joining every run's `text` gives back the body unchanged.
 */
export function commentBodySegments(body: string, mentions: readonly TaskPerson[]): CommentBodyParts {
  const candidates = mentions
    .filter((person) => person.name.trim() !== "")
    .toSorted((a, b) => b.name.length - a.name.length);
  const placed = new Set<string>();
  const segments: CommentBodySegment[] = [];
  let textStart = 0;
  let index = 0;
  while (index < body.length) {
    const at = body.indexOf("@", index);
    if (at === -1) break;
    const person = candidates.find((candidate) => {
      if (!body.startsWith(candidate.name, at + 1)) return false;
      const next = body.charAt(at + 1 + candidate.name.length);
      return next === "" || !NAME_CONTINUATION.test(next);
    });
    if (person === undefined) {
      index = at + 1;
      continue;
    }
    if (at > textStart) segments.push({ kind: "text", text: body.slice(textStart, at) });
    const end = at + 1 + person.name.length;
    segments.push({ kind: "mention", person, text: body.slice(at, end) });
    placed.add(person.id);
    textStart = end;
    index = end;
  }
  if (textStart < body.length) segments.push({ kind: "text", text: body.slice(textStart) });
  return {
    segments,
    unplacedMentions: mentions.filter((person) => !placed.has(person.id)),
  };
}
