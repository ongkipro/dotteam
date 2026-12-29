import { readMarkdown, textOfNodes } from "./markdown-tokens";

/**
 * The words of a Markdown text without its marks, for the search text and the
 * excerpt of a document (`ui.markdown`, TASK-206). Raw HTML stays as text. A
 * text the page shows as plain source comes back whole. Blocks and table rows
 * end with a line break, cells are parted by a tab.
 */
export function plainTextOf(source: string): string {
  const nodes = readMarkdown(source);
  return nodes === null ? source : textOfNodes(nodes).trimEnd();
}
