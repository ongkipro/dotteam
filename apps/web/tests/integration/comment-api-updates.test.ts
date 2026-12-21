import { commentListResponseSchema, createCommentResponseSchema } from "@dotteam/shared/contracts/comments";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MENTION_NOT_ELIGIBLE_MESSAGE } from "../../src/lib/comments/comment-create";
import { expectApiError } from "../helpers/api-envelope";
import {
  COMMENT_UPDATES,
  COMMENT_USERS,
  NO_COMMENT_ROWS,
  commentApi,
  countCommentRows,
  insertComments,
  postComment,
  restoreCommentFixture,
  setupCommentApiFixture,
  updateCommentsPath,
  type CommentApiFixture,
  type CommentApiMember,
} from "../helpers/comment-fixture";

// TASK-062 update comments: only a posted update the caller sees takes and
// shows comments. A draft (another author's or the caller's own) and a
// posted update of another team's project answer exactly like an unknown id
// (AC-14, `B02-L2-15`), on read and on write.

const UNKNOWN_UPDATE = "comment-update-unknown";

let fixture: CommentApiFixture;

beforeAll(async () => {
  fixture = await setupCommentApiFixture();
});

beforeEach(async () => {
  await restoreCommentFixture();
});

/** The 404 envelope with its request id blanked, to compare two answers. */
async function notFoundBody(response: Response): Promise<Record<string, unknown>> {
  const body = await expectApiError(response, 404, "NOT_FOUND");
  return { ...body, requestId: "" };
}

async function expectSameAsUnknown(member: CommentApiMember, updateId: string): Promise<void> {
  const unknownRead = await notFoundBody(await commentApi(member, updateCommentsPath(UNKNOWN_UPDATE)));
  const unknownWrite = await notFoundBody(
    await postComment(member, updateCommentsPath(UNKNOWN_UPDATE), { body: "Peek", mentionUserIds: [COMMENT_USERS.staffY] }),
  );
  expect(await notFoundBody(await commentApi(member, updateCommentsPath(updateId)))).toEqual(unknownRead);
  // An ineligible mention would be 422 on a visible update; the hidden one still answers 404.
  expect(
    await notFoundBody(
      await postComment(member, updateCommentsPath(updateId), { body: "Peek", mentionUserIds: [COMMENT_USERS.staffY] }),
    ),
  ).toEqual(unknownWrite);
}

describe("update comments", () => {
  it("lists and takes comments on a posted update the caller sees", async () => {
    const path = updateCommentsPath(COMMENT_UPDATES.posted);
    const created = createCommentResponseSchema.parse(
      await (await postComment(fixture.staffX, path, { body: "On the update" })).json(),
    );
    const listed = commentListResponseSchema.parse(await (await commentApi(fixture.directorX, path)).json());
    expect(listed.items.map((thread) => thread.id)).toEqual([created.comment.id]);
    expect(listed.nextCursor).toBeNull();
  });

  it("refuses a mention of a member outside the project on a visible posted update with 422 and no row", async () => {
    for (const userId of [COMMENT_USERS.staffY, COMMENT_USERS.suspendedX]) {
      await expectApiError(
        await postComment(fixture.staffX, updateCommentsPath(COMMENT_UPDATES.posted), {
          body: "Mention outside",
          mentionUserIds: [COMMENT_USERS.directorX, userId],
        }),
        422,
        "VALIDATION_FAILED",
        { fieldErrors: { mentionUserIds: [MENTION_NOT_ELIGIBLE_MESSAGE] } },
      );
    }
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("answers another author's draft exactly like an unknown id and writes nothing", async () => {
    await insertComments([
      // A stray row on the draft (none can be written through the API) must never show.
      { id: "comment-on-draft", projectUpdateId: COMMENT_UPDATES.draft, authorUserId: COMMENT_USERS.directorX, createdAt: "2026-12-20T08:00:00Z" },
    ]);
    const before = await countCommentRows();
    await expectSameAsUnknown(fixture.staffX, COMMENT_UPDATES.draft);
    expect(await countCommentRows()).toEqual(before);
  });

  it("answers the caller's own draft with the same 404 (comments start once posted)", async () => {
    await expectSameAsUnknown(fixture.staffX, COMMENT_UPDATES.ownDraft);
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("answers the owner on a draft with the same 404", async () => {
    await expectSameAsUnknown(fixture.owner, COMMENT_UPDATES.draft);
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("answers another team's Staff on a posted update with the same 404 on read and write", async () => {
    await expectSameAsUnknown(fixture.staffY, COMMENT_UPDATES.posted);
    await expectSameAsUnknown(fixture.staffX, COMMENT_UPDATES.postedQ);
    expect(await countCommentRows()).toEqual(NO_COMMENT_ROWS);
  });

  it("refuses a reply on an update to a comment of a task", async () => {
    await insertComments([
      { id: "comment-on-task", taskId: "comment-task-t", authorUserId: COMMENT_USERS.directorX, createdAt: "2026-12-20T08:00:00Z" },
    ]);
    await expectApiError(
      await postComment(fixture.staffX, updateCommentsPath(COMMENT_UPDATES.posted), {
        body: "Cross-parent",
        replyToCommentId: "comment-on-task",
      }),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { replyToCommentId: ["Reply to a top-level comment on this task or update."] } },
    );
    expect((await countCommentRows()).comment).toBe(1);
  });
});
