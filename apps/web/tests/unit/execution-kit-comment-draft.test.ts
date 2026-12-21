import { describe, expect, it } from "vitest";
import {
  COMMENT_CONFLICT_MESSAGE,
  COMMENT_NOT_FOUND_MESSAGE,
  COMMENT_UNAVAILABLE_MESSAGE,
  commentSendFailure,
  newCommentDraft,
  reduceCommentDraft,
  type CommentDraft,
  type CommentDraftEvent,
} from "../../src/components/execution/logic/comment-draft";

// `CommentComposer` draft (`ui.comment-thread`, TASK-067): one idempotency
// key per draft, reused on retry and replaced after a saved comment; the text
// is kept on failure.

const ANA = { id: "user-ana", name: "Ana Example" };

function run(draft: CommentDraft, ...events: CommentDraftEvent[]): CommentDraft {
  return events.reduce(reduceCommentDraft, draft);
}

describe("reduceCommentDraft", () => {
  it("reuses the key on every retry and keeps the text and mentions on failure", () => {
    const typed = run(newCommentDraft("key-1"), { type: "edit", body: "Ready for review @Ana Example" }, {
      type: "mention",
      person: ANA,
    });
    const failed = run(typed, { type: "submit" }, { type: "fail" });
    expect(failed).toEqual({
      body: "Ready for review @Ana Example",
      mentions: [ANA],
      idempotencyKey: "key-1",
      status: "failed",
    });
    const retried = run(failed, { type: "submit" });
    expect(retried.status).toBe("pending");
    expect(retried.idempotencyKey).toBe("key-1");
    // Editing after a failure keeps the same draft key as well.
    expect(run(failed, { type: "edit", body: "Ready for review" }).idempotencyKey).toBe("key-1");
  });

  it("starts a new key with empty text after a saved comment", () => {
    const saved = run(
      newCommentDraft("key-1"),
      { type: "edit", body: "Done" },
      { type: "submit" },
      { type: "succeed", nextKey: "key-2" },
    );
    expect(saved).toEqual({ body: "", mentions: [], idempotencyKey: "key-2", status: "saved" });
    expect(run(saved, { type: "edit", body: "Next" })).toMatchObject({ idempotencyKey: "key-2", status: "editing" });
  });

  it("replaces the spent key on an idempotency conflict and keeps the text", () => {
    const conflicted = run(
      newCommentDraft("key-1"),
      { type: "edit", body: "Edited text" },
      { type: "submit" },
      { type: "conflict", nextKey: "key-2" },
    );
    expect(conflicted).toEqual({ body: "Edited text", mentions: [], idempotencyKey: "key-2", status: "failed" });
  });

  it("ignores edits, mentions and a second submit while pending", () => {
    const pending = run(newCommentDraft("key-1"), { type: "edit", body: "Sent" }, { type: "submit" });
    expect(run(pending, { type: "edit", body: "Changed" }, { type: "mention", person: ANA }, { type: "submit" })).toBe(
      pending,
    );
  });

  it("ignores a late outcome when nothing is pending", () => {
    const draft = newCommentDraft("key-1");
    expect(run(draft, { type: "succeed", nextKey: "key-2" }, { type: "fail" })).toBe(draft);
  });

  it("keeps mentions distinct and at most 20", () => {
    let draft = newCommentDraft("key-1");
    for (let index = 0; index < 25; index += 1) {
      draft = reduceCommentDraft(draft, { type: "mention", person: { id: `user-${index}`, name: `Person ${index}` } });
    }
    draft = reduceCommentDraft(draft, { type: "mention", person: { id: "user-0", name: "Person 0" } });
    expect(draft.mentions).toHaveLength(20);
    expect(new Set(draft.mentions.map((person) => person.id)).size).toBe(20);
    expect(run(draft, { type: "unmention", userId: "user-3" }).mentions).toHaveLength(19);
  });
});

describe("commentSendFailure", () => {
  it("puts field errors next to their field", () => {
    expect(
      commentSendFailure({ code: "VALIDATION_FAILED", message: "Check the fields.", fieldErrors: { body: ["Write a comment."] } }),
    ).toEqual({ kind: "body", message: "Write a comment." });
    expect(
      commentSendFailure({
        code: "VALIDATION_FAILED",
        message: "Check the fields.",
        fieldErrors: { mentionUserIds: ["Mention only active members who can see this project."] },
      }),
    ).toEqual({ kind: "mentions", message: "Mention only active members who can see this project." });
  });

  it("maps a conflict, a hidden parent and an outage to kept-text messages", () => {
    expect(commentSendFailure({ code: "IDEMPOTENCY_CONFLICT", message: "x", fieldErrors: {} })).toEqual({
      kind: "conflict",
      message: COMMENT_CONFLICT_MESSAGE,
    });
    expect(commentSendFailure({ code: "NOT_FOUND", message: "x", fieldErrors: {} })).toEqual({
      kind: "form",
      message: COMMENT_NOT_FOUND_MESSAGE,
    });
    expect(commentSendFailure({ code: "TEMPORARILY_UNAVAILABLE", message: "x", fieldErrors: {} })).toEqual({
      kind: "form",
      message: COMMENT_UNAVAILABLE_MESSAGE,
    });
    expect(COMMENT_UNAVAILABLE_MESSAGE).toContain("Your text is kept");
  });
});
