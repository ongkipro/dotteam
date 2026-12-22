import type { Comment, CommentThread } from "@dotteam/shared/contracts/comments";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// `ui.comment-thread` footer slot (TASK-086, `B03-L1-07`): the optional
// `renderThreadFooter(thread)` renders under each top-level comment, after its
// replies, and never under a reply; without it the thread renders exactly as
// before.
//
// The Node unit project has neither the Vite `@/` aliases nor a `jsx`
// tsconfig setting. The mocks below forward each alias the thread imports to
// the real module, and the `.tsx` thread is loaded through a non-literal
// `import()` so `tsc -p tsconfig.node.json` does not compile its JSX (the app
// tsconfig type-checks it). Threads come from a seeded React Query cache
// through the real `useComments` hook.

vi.mock("@/lib/utils", () => vi.importActual("../../src/app/lib/utils"));
vi.mock("@/components/ui/button", () => vi.importActual("../../src/components/ui/button"));
vi.mock("@/components/ui/input", () => vi.importActual("../../src/components/ui/input"));
vi.mock("@/components/ui/skeleton", () => vi.importActual("../../src/components/ui/skeleton"));
vi.mock("@/components/ui/textarea", () => vi.importActual("../../src/components/ui/textarea"));

interface CommentThreadModule {
  CommentThread: (props: {
    parent: { kind: "task"; taskId: string };
    projectId: string;
    canComment?: boolean;
    renderThreadFooter?: (thread: CommentThread) => ReactNode;
  }) => ReactNode;
}

const COMMENT_THREAD_MODULE: string = "../../src/components/execution/comment-thread";
const { CommentThread: CommentThreadView } = (await import(COMMENT_THREAD_MODULE)) as CommentThreadModule;

const NO_ACTIONS = { assign: false, acknowledge: false, resolve: false, reopen: false };

function reply(id: string, replyToCommentId: string): Comment {
  return {
    id,
    replyToCommentId,
    author: { id: "user-budi", name: "Budi Sample" },
    body: `Reply ${id}`,
    mentions: [],
    createdAt: "2027-01-11T03:00:00Z",
  };
}

function thread(id: string, replies: Comment[]): CommentThread {
  return {
    id,
    replyToCommentId: null,
    author: { id: "user-ana", name: "Ana Example" },
    body: `Comment ${id}`,
    mentions: [],
    createdAt: "2027-01-11T02:00:00Z",
    replies,
    assignment: null,
    allowedActions: NO_ACTIONS,
  };
}

const THREADS = [thread("comment-1", [reply("reply-1a", "comment-1"), reply("reply-1b", "comment-1")]), thread("comment-2", [])];

function render(props: { canComment?: boolean; renderThreadFooter?: (thread: CommentThread) => ReactNode }): string {
  const client = new QueryClient();
  client.setQueryData(["comments", "task", "task-1"], {
    pages: [{ ok: true, items: THREADS, nextCursor: null }],
    pageParams: [null],
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(CommentThreadView, { parent: { kind: "task", taskId: "task-1" }, projectId: "project-1", ...props }),
    ),
  );
}

function footer(item: CommentThread): ReactNode {
  return createElement("p", { "data-footer-for": item.id }, `Footer of ${item.id}`);
}

/** The `<li>` of one comment id, up to the next comment or thread item. */
function itemMarkup(html: string, commentId: string): string {
  const start = html.indexOf(`data-comment-id="${commentId}"`);
  expect(start).toBeGreaterThan(-1);
  const next = html.slice(start + 1).search(/data-comment-id="/);
  return next === -1 ? html.slice(start) : html.slice(start, start + 1 + next);
}

describe("CommentThread renderThreadFooter", () => {
  it("renders the footer once under each top-level comment, never under a reply", () => {
    const seen: string[] = [];
    const html = render({
      renderThreadFooter: (item) => {
        seen.push(item.id);
        return footer(item);
      },
    });
    expect(seen).toEqual(["comment-1", "comment-2"]);
    expect(html.match(/data-footer-for="/g)).toHaveLength(2);
    expect(html).toContain('<p data-footer-for="comment-1">Footer of comment-1</p>');
    expect(html).toContain('<p data-footer-for="comment-2">Footer of comment-2</p>');
    expect(itemMarkup(html, "reply-1a")).not.toContain("data-footer-for");
    expect(itemMarkup(html, "comment-2")).toContain('data-footer-for="comment-2"');
  });

  it("places the footer after the replies and inside the thread item", () => {
    const html = render({ renderThreadFooter: footer });
    const lastReply = html.indexOf('data-comment-id="reply-1b"');
    const footerOne = html.indexOf('data-footer-for="comment-1"');
    const secondThread = html.indexOf('data-comment-id="comment-2"');
    expect(lastReply).toBeGreaterThan(-1);
    expect(footerOne).toBeGreaterThan(lastReply);
    expect(footerOne).toBeLessThan(secondThread);
    // The replies list is closed before the footer: the footer is not a reply.
    expect(html.slice(lastReply, footerOne)).toContain("</ol>");
  });

  it("passes the whole thread record with its assignment and allowedActions", () => {
    const received: CommentThread[] = [];
    render({
      renderThreadFooter: (item) => {
        received.push(item);
        return null;
      },
    });
    expect(received).toEqual(THREADS);
  });

  it("renders the same markup without the slot as with an empty footer", () => {
    for (const canComment of [true, false]) {
      const without = render({ canComment });
      expect(without).not.toContain("data-footer-for");
      expect(render({ canComment, renderThreadFooter: () => null })).toBe(without);
    }
  });

  it("renders the footer on a read-only thread too", () => {
    const html = render({ canComment: false, renderThreadFooter: footer });
    expect(html.match(/data-footer-for="/g)).toHaveLength(2);
    expect(html).not.toContain(">Reply<");
  });
});
