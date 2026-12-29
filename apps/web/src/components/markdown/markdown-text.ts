import { createElement, Fragment, type ReactNode, type ReactElement } from "react";
import { safeLink } from "../../lib/markdown/markdown-link";
import { type MarkdownNode, readMarkdown } from "../../lib/markdown/markdown-tokens";

// A Markdown text as React elements (`ui.markdown`, TASK-206): document bodies
// and step instructions. Every word is a React text child and every element
// and attribute is named here, so nothing in a text can become markup, load a
// picture or run. Written with `createElement` instead of JSX so the Node unit
// project renders it (tests/unit/markdown-render.test.ts), like
// `components/execution/comment-body.ts`.

const SOURCE = "whitespace-pre-wrap break-words [overflow-wrap:anywhere]";
const LINK =
  "rounded-sm text-brand underline underline-offset-4 outline-none hover:text-brand-hover focus-visible:ring-2 focus-visible:ring-ring";
const HEADING: Record<number, string> = {
  2: "text-xl font-semibold",
  3: "text-lg font-semibold",
  4: "text-base font-semibold",
  5: "text-sm font-semibold",
  6: "text-sm font-medium",
};
const ALIGN = { left: "text-left", center: "text-center", right: "text-right" };

export function MarkdownText({
  source,
  origin = globalThis.location?.origin,
}: {
  source: string;
  /** The origin of the app, against which short links are read. Tests set it. */
  origin?: string;
}): ReactElement {
  const nodes = readMarkdown(source);
  return createElement(
    "div",
    {
      "data-slot": "markdown-text",
      className: "flex min-w-0 flex-col gap-3 break-words text-foreground [overflow-wrap:anywhere]",
    },
    ...(nodes === null
      ? [createElement("p", { key: 0, "data-slot": "markdown-source", className: SOURCE }, source)]
      : render(nodes, origin)),
  );
}

function render(nodes: readonly MarkdownNode[], origin: string): ReactNode[] {
  return nodes.map((node, key) => renderNode(node, key, origin));
}

function renderNode(node: MarkdownNode, key: number, origin: string): ReactNode {
  switch (node.kind) {
    case "text":
      return node.text;
    case "code":
      return createElement("code", { key, className: "rounded-sm bg-muted px-1 font-mono" }, node.text);
    case "break":
      return createElement("br", { key });
    case "rule":
      return createElement("hr", { key, className: "border-border" });
    case "task":
      return createElement("input", {
        key,
        type: "checkbox",
        checked: node.done,
        disabled: true,
        readOnly: true,
        "aria-label": node.done ? "Done" : "Not done",
        className: "me-2 size-4 align-middle",
      });
    case "strong":
      return createElement("strong", { key, className: "font-semibold" }, ...render(node.children, origin));
    case "emphasis":
      return createElement("em", { key }, ...render(node.children, origin));
    case "strike":
      return createElement("del", { key }, ...render(node.children, origin));
    case "link": {
      const link = safeLink(node.target, origin);
      const children = render(node.children, origin);
      if (link === null) return createElement(Fragment, { key }, ...children);
      return createElement(
        "a",
        {
          key,
          href: link.href,
          ...(link.foreign ? { rel: "noopener noreferrer" } : {}),
          // Another site opens beside the page, like the evidence links; a mail address does not.
          ...(link.foreign && link.href.startsWith("https:") ? { target: "_blank" } : {}),
          ...(node.title === null ? {} : { title: node.title }),
          className: LINK,
        },
        ...children,
      );
    }
    case "heading":
      return createElement(`h${node.level}`, { key, className: HEADING[node.level] }, ...render(node.children, origin));
    case "paragraph":
      return createElement(node.tight ? Fragment : "p", { key }, ...render(node.children, origin));
    case "quote":
      return createElement(
        "blockquote",
        { key, className: "flex flex-col gap-3 border-s-2 border-border ps-4 text-text-secondary" },
        ...render(node.children, origin),
      );
    case "list": {
      const items = node.items.map((item, index) => createElement("li", { key: index }, ...render(item, origin)));
      return node.start === null
        ? createElement("ul", { key, className: "list-disc ps-6" }, ...items)
        : createElement("ol", { key, start: node.start, className: "list-decimal ps-6" }, ...items);
    }
    case "codeBlock":
      return createElement(
        "div",
        { key, className: "rounded-md bg-muted p-3 text-sm" },
        node.info === "" ? null : createElement("p", { className: "mb-2 text-xs text-text-secondary" }, node.info),
        // Long lines wrap, so the block needs no scrolling and no focus of its own.
        createElement("pre", { className: `font-mono ${SOURCE}` }, createElement("code", null, node.text)),
      );
    case "table": {
      const cells = (row: readonly MarkdownNode[][], tag: "th" | "td") =>
        row.map((cell, index) => {
          const align = node.align[index] ?? "left";
          return createElement(
            tag,
            {
              key: index,
              ...(tag === "th" ? { scope: "col" } : {}),
              className: `border border-border px-3 py-2 align-top ${ALIGN[align]}`,
            },
            ...render(cell, origin),
          );
        });
      return createElement(
        "div",
        { key, role: "region", "aria-label": "Table", tabIndex: 0, className: "overflow-x-auto [contain:inline-size]" },
        createElement(
          "table",
          { className: "border-collapse text-sm [overflow-wrap:normal]" },
          createElement("thead", null, createElement("tr", null, ...cells(node.header, "th"))),
          createElement(
            "tbody",
            null,
            ...node.rows.map((row, index) => createElement("tr", { key: index }, ...cells(row, "td"))),
          ),
        ),
      );
    }
    case "source":
      return createElement("p", { key, className: SOURCE }, node.text);
  }
}
