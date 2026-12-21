import type { TaskPerson } from "@dotteam/shared/contracts/tasks";
import { createElement, Fragment, type ReactElement } from "react";
import { commentBodySegments } from "./logic/comment-body";
import { personName } from "./logic/task-labels";

// A comment body as plain text with mention chips (`ui.comment-thread`,
// `B02-L2-12`). Every run of the body is a React text child, so markup in a
// body (`<script>`, `<b>`, entities) is shown as typed and never parsed;
// there is no HTML or Markdown path. Written with `createElement` instead of
// JSX so the Node unit project, whose tsconfig has no `jsx` setting, renders
// it with `react-dom/server` (tests/unit/execution-kit-comment-body.test.ts).

const MENTION_CHIP = "rounded-sm bg-soft-indigo px-1 font-medium text-brand-pressed";

export function CommentBodyText({
  body,
  mentions,
}: {
  body: string;
  /** The comment's mentioned members. */
  mentions: readonly TaskPerson[];
}): ReactElement {
  const { segments, unplacedMentions } = commentBodySegments(body, mentions);
  const text = createElement(
    "p",
    {
      "data-slot": "comment-body",
      className: "whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]",
    },
    ...segments.map((segment, index) =>
      segment.kind === "text"
        ? createElement(Fragment, { key: index }, segment.text)
        : createElement(
            "span",
            { key: index, "data-slot": "mention-chip", "data-user-id": segment.person.id, className: MENTION_CHIP },
            segment.text,
          ),
    ),
  );
  if (unplacedMentions.length === 0) return text;
  return createElement(
    Fragment,
    null,
    text,
    createElement(
      "p",
      { "data-slot": "comment-mentions", className: "flex flex-wrap items-center gap-1 text-sm text-text-secondary" },
      "Mentioned:",
      ...unplacedMentions.map((person) =>
        createElement(
          "span",
          { key: person.id, "data-slot": "mention-chip", "data-user-id": person.id, className: MENTION_CHIP },
          `@${personName(person.name)}`,
        ),
      ),
    ),
  );
}
