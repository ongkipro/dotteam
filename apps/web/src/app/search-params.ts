import { defaultParseSearch } from "@tanstack/react-router";

// How the router reads the part of an address after `?`. Its own rule parses
// every value as JSON, so the word `2026` became a number, `1e5` became 100000
// and a 20-digit number lost its last digits before any route saw them.

/**
 * The parameters that are a flag or a number, on every route. All others are
 * text. A new flag or number must be named here, else its route gets text. No
 * route reads a list; one would be named here too, and be written as one value
 * (`ids=["a","b"]`), which is how the router writes it.
 */
const TYPED_PARAMS: ReadonlySet<string> = new Set(["includeClosed", "needsOwner", "priority", "unread"]);

/**
 * The router writes text that looks like JSON in quotes (`"2026"`); everything
 * else is the text itself. The addresses written so far win: a word that a
 * person types in quotes (`?q="hello"`) loses them.
 */
function textOf(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "string" ? value : raw;
  } catch {
    return raw;
  }
}

/** `parseSearch` of the router; `stringifySearch` stays its default, whose text, flags and numbers this reads back exactly. */
export function parseSearch(searchStr: string): Record<string, unknown> {
  const search: Record<string, unknown> = defaultParseSearch(searchStr);
  // Of a repeated parameter the last one counts; the router would make a list of it.
  for (const [name, raw] of new URLSearchParams(searchStr)) {
    if (!TYPED_PARAMS.has(name)) search[name] = textOf(raw);
  }
  return search;
}
