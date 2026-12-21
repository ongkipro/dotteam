import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { commentListResponseSchema, type CommentListResponse } from "@dotteam/shared/contracts/comments";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  COMMENT_TASKS,
  COMMENT_TEAMS,
  COMMENT_UPDATES,
  COMMENT_USERS,
  commentApi,
  commentMemberName,
  insertComments,
  postComment,
  removeFromTeam,
  restoreCommentFixture,
  setUpdateStatus,
  setupCommentApiFixture,
  taskCommentsPath,
  updateCommentsPath,
  type CommentApiFixture,
  type CommentApiMember,
  type SeededComment,
} from "../helpers/comment-fixture";

// TASK-062 comment lists: threads oldest first by (`createdAt`, `id`) with
// every reply nested under its top-level comment, oldest first; a signed
// cursor bound to the caller and the parent; the TASK-050 predicate re-applied
// on every page (AC-14).

const T_PATH = taskCommentsPath(COMMENT_TASKS.t);
const { directorX, staffX, staffX2 } = COMMENT_USERS;

let fixture: CommentApiFixture;

beforeAll(async () => {
  fixture = await setupCommentApiFixture();
});

beforeEach(async () => {
  await restoreCommentFixture();
});

async function listPage(member: CommentApiMember, path: string, query = ""): Promise<CommentListResponse> {
  const response = await commentApi(member, `${path}${query}`);
  expect(response.status).toBe(200);
  return commentListResponseSchema.parse(await response.json());
}

/** The instant of the `index`-th seeded comment: one minute apart from 08:00. */
function minuteInstant(index: number): string {
  return `2026-12-20T${String(8 + Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00Z`;
}

/** `count` top-level comments on task T, one minute apart, ids out of time order. */
function topLevelComments(count: number): SeededComment[] {
  return Array.from({ length: count }, (_, index) => ({
    // Reversed ids prove the order comes from `created_at`, not the id.
    id: `comment-${String(count - index).padStart(3, "0")}`,
    taskId: COMMENT_TASKS.t,
    authorUserId: index % 2 === 0 ? staffX : directorX,
    createdAt: minuteInstant(index),
  }));
}

/** Positions 22-26 of the 60-thread fixture share one second, across the page boundary after 25. */
const SAME_SECOND_POSITIONS = [22, 23, 24, 25, 26];

describe("comment list order and nesting", () => {
  it("lists threads oldest first with replies nested oldest first, same-second ties by id", async () => {
    await insertComments([
      { id: "comment-b", taskId: COMMENT_TASKS.t, authorUserId: staffX, createdAt: "2026-12-20T09:00:00Z" },
      { id: "comment-a", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T09:00:00Z" },
      { id: "comment-c", taskId: COMMENT_TASKS.t, authorUserId: staffX2, createdAt: "2026-12-20T08:00:00Z" },
      { id: "reply-late", taskId: COMMENT_TASKS.t, replyToCommentId: "comment-c", authorUserId: staffX, createdAt: "2026-12-20T10:00:00Z" },
      { id: "reply-early", taskId: COMMENT_TASKS.t, replyToCommentId: "comment-c", authorUserId: directorX, createdAt: "2026-12-20T09:30:00Z" },
      { id: "reply-on-b", taskId: COMMENT_TASKS.t, replyToCommentId: "comment-b", authorUserId: staffX2, createdAt: "2026-12-20T09:05:00Z" },
      // Another task's thread never shows.
      { id: "comment-other", taskId: COMMENT_TASKS.t2, authorUserId: staffX, createdAt: "2026-12-20T07:00:00Z" },
    ]);
    const page = await listPage(fixture.staffX, T_PATH);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((thread) => [thread.id, thread.replies.map((reply) => reply.id)])).toEqual([
      ["comment-c", ["reply-early", "reply-late"]],
      ["comment-a", []],
      ["comment-b", ["reply-on-b"]],
    ]);
    expect(page.items[0]?.replies[0]).toEqual({
      id: "reply-early",
      replyToCommentId: "comment-c",
      author: { id: directorX, name: commentMemberName(directorX) },
      body: "Synthetic comment reply-early",
      mentions: [],
      createdAt: "2026-12-20T09:30:00Z",
    });
  });

  it("returns mentions by name and a comment posted through the API in its thread", async () => {
    await insertComments([
      { id: "comment-top", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T08:00:00Z" },
    ]);
    const response = await postComment(fixture.staffX, T_PATH, {
      body: "Reply with mentions",
      replyToCommentId: "comment-top",
      mentionUserIds: [staffX2, directorX],
    });
    expect(response.status).toBe(201);
    const [thread] = (await listPage(fixture.directorX, T_PATH)).items;
    expect(thread?.replies).toEqual([
      expect.objectContaining({
        replyToCommentId: "comment-top",
        body: "Reply with mentions",
        mentions: [
          { id: directorX, name: commentMemberName(directorX) },
          { id: staffX2, name: commentMemberName(staffX2) },
        ],
      }),
    ]);
  });
});

describe("comment list paging", () => {
  it("pages over 60 threads with their replies without gaps or repeats, same-second ties across a page", async () => {
    // Five threads share 08:22:00 and get ascending ids, so their order is the
    // (created_at, id) tie-break and the cut after 25 falls inside the tie.
    const threads = topLevelComments(60).map((thread, index) =>
      SAME_SECOND_POSITIONS.includes(index)
        ? { ...thread, id: `comment-tie-${index}`, createdAt: minuteInstant(SAME_SECOND_POSITIONS[0] ?? 0) }
        : thread,
    );
    const replies: SeededComment[] = threads
      .filter((_, index) => index % 10 === 0)
      .map((thread, index) => ({
        id: `reply-${index}`,
        taskId: COMMENT_TASKS.t,
        replyToCommentId: thread.id,
        authorUserId: staffX2,
        createdAt: "2026-12-20T12:00:00Z",
      }));
    await insertComments([...threads, ...replies]);

    const seen: string[] = [];
    const replyCount: number[] = [];
    let cursor: string | null = null;
    const pageSizes: number[] = [];
    do {
      const query: string = cursor === null ? "?limit=25" : `?limit=25&cursor=${encodeURIComponent(cursor)}`;
      const page = await listPage(fixture.staffX, T_PATH, query);
      pageSizes.push(page.items.length);
      seen.push(...page.items.map((thread) => thread.id));
      replyCount.push(...page.items.map((thread) => thread.replies.length));
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(pageSizes).toEqual([25, 25, 10]);
    expect(seen).toEqual(threads.map((thread) => thread.id));
    expect(seen.slice(22, 27)).toEqual(SAME_SECOND_POSITIONS.map((index) => `comment-tie-${index}`));
    expect(replyCount.reduce((total, count) => total + count, 0)).toBe(6);
    expect(replyCount.filter((_, index) => index % 10 === 0)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("re-applies the predicate on a later page: a member who lost access gets 404", async () => {
    await insertComments(topLevelComments(30));
    const first = await listPage(fixture.staffX, T_PATH, "?limit=10");
    expect(first.nextCursor).not.toBeNull();

    await removeFromTeam(COMMENT_TEAMS.x, staffX);
    await expectApiError(
      await commentApi(fixture.staffX, `${T_PATH}?limit=10&cursor=${encodeURIComponent(first.nextCursor ?? "")}`),
      404,
      "NOT_FOUND",
    );
  });

  it("re-applies the update rules on a later page: an update back in draft is 404", async () => {
    await insertComments(
      Array.from({ length: 12 }, (_, index) => ({
        id: `update-comment-${String(index).padStart(2, "0")}`,
        projectUpdateId: COMMENT_UPDATES.posted,
        authorUserId: staffX,
        createdAt: `2026-12-20T08:${String(index).padStart(2, "0")}:00Z`,
      })),
    );
    const path = updateCommentsPath(COMMENT_UPDATES.posted);
    const first = await listPage(fixture.staffX, path, "?limit=5");
    expect(first.items).toHaveLength(5);
    await setUpdateStatus(COMMENT_UPDATES.posted, "draft");
    await expectApiError(
      await commentApi(fixture.staffX, `${path}?limit=5&cursor=${encodeURIComponent(first.nextCursor ?? "")}`),
      404,
      "NOT_FOUND",
    );
  });

  it("refuses a cursor from another parent or another member", async () => {
    await insertComments(topLevelComments(3));
    const first = await listPage(fixture.staffX, T_PATH, "?limit=1");
    const cursor = encodeURIComponent(first.nextCursor ?? "");
    await expectApiError(
      await commentApi(fixture.staffX, `${taskCommentsPath(COMMENT_TASKS.t2)}?limit=1&cursor=${cursor}`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } },
    );
    await expectApiError(
      await commentApi(fixture.directorX, `${T_PATH}?limit=1&cursor=${cursor}`),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } },
    );
  });

  it("refuses an invalid limit", async () => {
    const response = await commentApi(fixture.staffX, `${T_PATH}?limit=0`);
    const body = await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { limit: ["Limit must be a whole number from 1 to 100."] },
    });
    expect(body.error).toBe("VALIDATION_FAILED");
  });
});

describe("comment list visibility", () => {
  it("answers another team's Staff and an unknown task with the same 404", async () => {
    await insertComments(topLevelComments(2));
    const hidden = await expectApiError(await commentApi(fixture.staffY, T_PATH), 404, "NOT_FOUND");
    const unknown = await expectApiError(
      await commentApi(fixture.staffY, taskCommentsPath("comment-task-unknown")),
      404,
      "NOT_FOUND",
    );
    expect({ ...hidden, requestId: "" }).toEqual({ ...unknown, requestId: "" });
  });

  it("shows every thread to the owner outside the team", async () => {
    await insertComments(topLevelComments(2));
    expect((await listPage(fixture.owner, T_PATH)).items).toHaveLength(2);
  });
});
