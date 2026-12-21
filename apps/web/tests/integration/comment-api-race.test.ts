import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  MENTION_NOT_ELIGIBLE_MESSAGE,
  REPLY_TARGET_INVALID_MESSAGE,
  createComment,
  prepareCommentCreate,
  type CreateCommentCommand,
  type CreateCommentOutcome,
  type PreparedCommentCreate,
} from "../../src/lib/comments/comment-create";
import {
  COMMENT_TASKS,
  COMMENT_TEAMS,
  COMMENT_UPDATES,
  COMMENT_USERS,
  countCommentRows,
  insertComments,
  removeFromTeam,
  restoreCommentFixture,
  setUpdateStatus,
  setupCommentApiFixture,
  type CommentRowCounts,
} from "../helpers/comment-fixture";

// TASK-062 races between the comment pre-checks and the guarded batch: each
// fact the pre-check saw is checked again inside the root INSERT
// (`actor_sees_project`, `comment_parent_open`, `eligible_task_member`,
// `comment_reply_target`), so a change in the window writes nothing (no
// comment, mention, notification, audit, receipt or outbox row).

const { directorX, staffX, staffX2 } = COMMENT_USERS;

beforeAll(async () => {
  await setupCommentApiFixture();
});

beforeEach(async () => {
  await restoreCommentFixture();
});

function command(overrides: Partial<CreateCommentCommand> & { body?: unknown } = {}): CreateCommentCommand {
  const { body, ...rest } = overrides;
  return {
    actorId: staffX,
    transport: "web",
    parent: { kind: "task", taskId: COMMENT_TASKS.t },
    idempotencyKey: "race-key-1",
    bodyText: JSON.stringify(body ?? { body: "Racing comment", mentionUserIds: [staffX2] }),
    ...rest,
  };
}

async function ready(prepared: PreparedCommentCreate): Promise<() => Promise<CreateCommentOutcome>> {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready command, got ${JSON.stringify(prepared.outcome)}`);
  }
  return prepared.commit;
}

async function expectNothingWritten(before: CommentRowCounts, outcome: CreateCommentOutcome, expected: CreateCommentOutcome) {
  expect(outcome).toEqual(expected);
  expect(await countCommentRows()).toEqual(before);
}

describe("comment create races", () => {
  it("writes nothing when the update goes back to draft between the pre-check and the write", async () => {
    const commit = await ready(
      await prepareCommentCreate(
        env.DB,
        command({ parent: { kind: "update", updateId: COMMENT_UPDATES.posted } }),
      ),
    );
    const before = await countCommentRows();
    await setUpdateStatus(COMMENT_UPDATES.posted, "draft");
    await expectNothingWritten(before, await commit(), { ok: false, code: "NOT_FOUND" });
  });

  it("writes nothing when the author loses the project between the pre-check and the write", async () => {
    const commit = await ready(await prepareCommentCreate(env.DB, command()));
    const before = await countCommentRows();
    await removeFromTeam(COMMENT_TEAMS.x, staffX);
    await expectNothingWritten(before, await commit(), { ok: false, code: "NOT_FOUND" });
  });

  it("writes nothing when a mentioned member leaves the project between the pre-check and the write", async () => {
    const commit = await ready(await prepareCommentCreate(env.DB, command()));
    const before = await countCommentRows();
    await removeFromTeam(COMMENT_TEAMS.x, staffX2);
    await expectNothingWritten(before, await commit(), {
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { mentionUserIds: [MENTION_NOT_ELIGIBLE_MESSAGE] },
    });
  });

  it("writes nothing when the reply target stops being a top-level comment of the task in the window", async () => {
    await insertComments([
      { id: "comment-top", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T08:00:00Z" },
      { id: "comment-other-top", taskId: COMMENT_TASKS.t, authorUserId: directorX, createdAt: "2026-12-20T07:00:00Z" },
    ]);
    const commit = await ready(
      await prepareCommentCreate(env.DB, command({ body: { body: "Reply", replyToCommentId: "comment-top" } })),
    );
    const before = await countCommentRows();
    // No API changes a comment (append-only); a direct write stands in for any
    // future one, and the guard's SQL alone must refuse the reply.
    await env.DB.prepare("UPDATE comment SET reply_to_comment_id = 'comment-other-top' WHERE id = 'comment-top'").run();
    await expectNothingWritten(before, await commit(), {
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { replyToCommentId: [REPLY_TARGET_INVALID_MESSAGE] },
    });
  });

  it("commits when nothing changed in the window, and a replay after it writes nothing more", async () => {
    const commit = await ready(await prepareCommentCreate(env.DB, command()));
    const committed = await commit();
    expect(committed).toMatchObject({ ok: true, replayed: false });
    const counts = await countCommentRows();
    expect(counts).toMatchObject({ comment: 1, comment_mention: 1, notification: 1 });

    const replayed = await createComment(env.DB, command());
    expect(replayed).toEqual({ ...committed, replayed: true });
    expect(await countCommentRows()).toEqual(counts);
  });
});
