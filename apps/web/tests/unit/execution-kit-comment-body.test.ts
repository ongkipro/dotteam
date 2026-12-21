import { commentBodySchema } from "@dotteam/shared/contracts/comments";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommentBodyText } from "../../src/components/execution/comment-body";
import {
  commentBodyError,
  commentBodySegments,
  normalizeCommentBody,
} from "../../src/components/execution/logic/comment-body";

// `ui.comment-thread` (TASK-067): comment bodies are plain text with mention
// chips, never HTML; pasted soft breaks become `\n` before sending (TASK-062
// body rules).

const ANA = { id: "user-ana", name: "Ana Example" };
const ANAYA = { id: "user-anaya", name: "Ana" };
const BUDI = { id: "user-budi", name: "Budi Sample" };

function render(body: string, mentions = [ANA]): string {
  return renderToStaticMarkup(createElement(CommentBodyText, { body, mentions }));
}

describe("CommentBodyText", () => {
  it("keeps a <script> body as text", () => {
    const body = '<script>alert("x")</script> @Ana Example <img src=x onerror=alert(1)>';
    const html = render(body);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain('data-slot="mention-chip" data-user-id="user-ana"');
  });

  it("keeps entities and Markdown as typed", () => {
    const html = render("&amp; **bold** [link](https://example.test)", []);
    expect(html).toContain("&amp;amp; **bold** [link](https://example.test)");
    expect(html).not.toContain("<strong");
    expect(html).not.toContain("<a ");
  });

  it("lists mentions that are not in the body as chips after it", () => {
    const html = render("Please check.", [ANA, BUDI]);
    expect(html).toContain("Mentioned:");
    expect(html).toContain('data-user-id="user-ana"');
    expect(html).toContain("@Budi Sample");
  });
});

describe("commentBodySegments", () => {
  it("splits @Name runs of mentioned people and leaves the rest as text", () => {
    const body = "Hi @Ana Example and @Budi Sample, see @Nobody.";
    const { segments, unplacedMentions } = commentBodySegments(body, [ANA, BUDI]);
    expect(segments).toEqual([
      { kind: "text", text: "Hi " },
      { kind: "mention", person: ANA, text: "@Ana Example" },
      { kind: "text", text: " and " },
      { kind: "mention", person: BUDI, text: "@Budi Sample" },
      { kind: "text", text: ", see @Nobody." },
    ]);
    expect(segments.map((segment) => segment.text).join("")).toBe(body);
    expect(unplacedMentions).toEqual([]);
  });

  it("prefers the longest name and never matches inside a longer word", () => {
    expect(commentBodySegments("@Ana Example!", [ANAYA, ANA]).segments).toEqual([
      { kind: "mention", person: ANA, text: "@Ana Example" },
      { kind: "text", text: "!" },
    ]);
    const { segments, unplacedMentions } = commentBodySegments("@Anaya", [ANAYA]);
    expect(segments).toEqual([{ kind: "text", text: "@Anaya" }]);
    expect(unplacedMentions).toEqual([ANAYA]);
  });

  it("keeps a <script> body as one text run", () => {
    const body = "<script>document.cookie</script>";
    expect(commentBodySegments(body, [ANA]).segments).toEqual([{ kind: "text", text: body }]);
  });
});

describe("normalizeCommentBody", () => {
  it("turns pasted vertical tab and form feed soft breaks into line feeds", () => {
    expect(normalizeCommentBody("one\u000btwo\u000cthree")).toBe("one\ntwo\nthree");
  });

  it("makes a pasted soft break acceptable to the shared body schema", () => {
    const pasted = "First line\u000bSecond line";
    expect(commentBodySchema.safeParse(pasted).success).toBe(false);
    expect(commentBodyError(normalizeCommentBody(pasted))).toBeNull();
  });

  it("changes nothing else: no trim, tabs and CR/LF kept", () => {
    const body = "  a\tb\r\nc  ";
    expect(normalizeCommentBody(body)).toBe(body);
  });
});

describe("commentBodyError", () => {
  it("applies the TASK-062 body rules with their messages", () => {
    expect(commentBodyError("")).toBe("Write a comment.");
    expect(commentBodyError(" \n\t")).toBe("Write a comment.");
    expect(commentBodyError("x".repeat(5000))).toBeNull();
    expect(commentBodyError("x".repeat(5001))).toBe("Use at most 5000 characters.");
    expect(commentBodyError("bell\u0007")).toBe("Remove control characters other than tabs and line breaks.");
    expect(commentBodyError("lone \ud800 surrogate")).toBe("Remove characters that are not valid text.");
    expect(commentBodyError("ok \ud83d\ude00")).toBeNull();
  });
});
