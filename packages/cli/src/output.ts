// How results reach the terminal. Names, titles and notes are written by
// people, so every character that could move the cursor, start an escape
// sequence or reorder text is shown as an escape instead of being sent.

export const OUTPUT_FORMATS = ["table", "json", "markdown"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export type Cell = string | number | boolean | null | undefined;

/** A result for people: a list as one row per record, a single record as one row per field. */
export interface View {
  headers: readonly string[];
  rows: readonly (readonly Cell[])[];
}

/** Control characters, lone surrogates, and invisible or direction-changing format characters. */
const UNSAFE_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu;

function escapeCharacter(character: string): string {
  return Array.from({ length: character.length }, (_, at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`).join("");
}

/** One line of text without a character a terminal would act on. */
export function safeText(value: string): string {
  return value.replace(UNSAFE_CHARACTER, (character) => (character === "\n" ? "\\n" : character === "\t" ? "\\t" : escapeCharacter(character)));
}

/** Text of the CLI's own messages: line breaks stay. */
export function safeLines(value: string): string {
  return value.split("\n").map(safeText).join("\n");
}

function cellText(cell: Cell): string {
  if (typeof cell === "boolean") {
    return cell ? "yes" : "no";
  }
  return cell === null || cell === undefined || cell === "" ? "-" : safeText(String(cell));
}

function markdownText(cell: Cell): string {
  return cellText(cell).replace(/[\\`*_{}[\]<>()#+!|~&]/g, "\\$&");
}

function renderMarkdown({ headers, rows }: View): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |\n`;
  return line(headers) + line(headers.map(() => "---")) + rows.map((row) => line(row.map(markdownText))).join("");
}

// lazy: pads by code point, so wide characters (CJK, emoji) shift later columns; use a width table if that matters.
function renderTable({ headers, rows }: View): string {
  const lines = [headers, ...rows.map((row) => row.map(cellText))];
  const length = (text: string) => Array.from(text).length;
  const widths = headers.map((_, column) => Math.max(...lines.map((line) => length(line[column] ?? ""))));
  return lines
    .map((line) => line.map((text, column) => text + " ".repeat((widths[column] ?? 0) - length(text))).join("  ").trimEnd() + "\n")
    .join("");
}

/** Exactly one JSON document. Unsafe characters occur only inside its strings, where `\uXXXX` means the same. */
function renderJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2).replace(UNSAFE_CHARACTER, (character) => (character === "\n" ? character : escapeCharacter(character)))}\n`;
}

export function renderResult(format: OutputFormat, result: unknown, view: View): string {
  switch (format) {
    case "json":
      return renderJson(result);
    case "markdown":
      return renderMarkdown(view);
    case "table":
      return renderTable(view);
  }
}
