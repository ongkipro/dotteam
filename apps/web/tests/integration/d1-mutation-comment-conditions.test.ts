import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildGuardedCreateBatch,
  executeGuardedMutationBatch,
} from "../../src/db/guarded-mutation-batch";
import {
  orderGuardedRootConditions,
  renderGuardedRootCondition,
  validateGuardedRootConditions,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import {
  prepareGuardedCreate,
  runGuardedCreate,
  type GuardedCreateCommand,
  type GuardedMutationResult,
  type PreparedGuardedMutation,
} from "../../src/lib/guarded-mutation";
import {
  EXEC_PROJECTS,
  EXEC_TASKS,
  EXEC_USERS,
  countExecutionRows,
  insertProjectUpdate,
  seedExecutionFixture,
  selectRows,
} from "../helpers/db-mutation-execution-fixture";

// TASK-062 comment root conditions on a guarded `comment` create:
// `comment_parent_open` (the task exists, or the update exists and is
// `posted`) and `comment_reply_target` (no reply target, or a top-level
// comment on the same task or update). Both are rendered by the guard from
// the create's own values, ANDed into the root INSERT and re-checked after a
// rejection, so a change between the pre-check and the batch writes nothing.

const { director, staff, outsider } = EXEC_USERS;
const T = EXEC_TASKS.t;
const POSTED = "exec-update-posted";
const DRAFT = "exec-update-draft";
const POSTED_AT = "2026-12-20T09:00:00Z";

beforeEach(async () => {
  await seedExecutionFixture();
  await insertProjectUpdate(POSTED, EXEC_PROJECTS.p, director);
  await insertProjectUpdate(DRAFT, EXEC_PROJECTS.p, director);
  await setUpdateStatus(POSTED, "posted");
  await insertComment("top-on-t", { taskId: T });
  await insertComment("reply-on-t", { taskId: T, replyTo: "top-on-t" });
  await insertComment("top-on-tq", { taskId: EXEC_TASKS.q });
  await insertComment("top-on-posted", { updateId: POSTED });
});

async function setUpdateStatus(id: string, status: "draft" | "posted"): Promise<void> {
  await env.DB.prepare("UPDATE project_update SET status = ?, posted_at = ? WHERE id = ?")
    .bind(status, status === "posted" ? POSTED_AT : null, id)
    .run();
}

async function insertComment(
  id: string,
  parent: { taskId?: string; updateId?: string; replyTo?: string },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO comment (id, project_id, task_id, project_update_id, reply_to_comment_id, author_user_id, body)
     VALUES (?, COALESCE((SELECT project_id FROM task WHERE id = ?), (SELECT project_id FROM project_update WHERE id = ?)),
       ?, ?, ?, ?, 'Synthetic comment')`,
  )
    .bind(
      id,
      parent.taskId ?? null,
      parent.updateId ?? null,
      parent.taskId ?? null,
      parent.updateId ?? null,
      parent.replyTo ?? null,
      director,
    )
    .run();
}

type CommentValues = GuardedCreateCommand<"comment">["values"];

function subject(values: CommentValues): GuardedConditionSubject {
  return { table: "comment", createValues: values };
}

async function holds(condition: GuardedRootCondition, values: CommentValues): Promise<boolean> {
  const rendered = renderGuardedRootCondition(condition, staff, subject(values));
  const row = await env.DB.prepare(`SELECT ${rendered.sql} AS holds`)
    .bind(...rendered.params)
    .first<{ holds: number }>();
  return row?.holds === 1;
}

function commentCommand(
  values: CommentValues,
  overrides: Partial<GuardedCreateCommand<"comment">> = {},
): GuardedCreateCommand<"comment"> {
  return {
    actorId: staff,
    transport: "web",
    idempotencyKey: "comment-condition-1",
    operation: "comment.created",
    resourceTable: "comment",
    values,
    rootConditions: [
      { kind: "actor_sees_project" },
      { kind: "comment_parent_open" },
      { kind: "comment_reply_target" },
    ],
    ...overrides,
  };
}

function expectReady(prepared: PreparedGuardedMutation): () => Promise<GuardedMutationResult> {
  if (prepared.status !== "ready") {
    throw new Error(`expected a ready command, got ${JSON.stringify(prepared.result)}`);
  }
  return prepared.commit;
}

describe("comment_parent_open in SQL", () => {
  it.each([
    ["an existing task", { task_id: T, body: "x" }, true],
    ["a task of a hidden project (visibility is actor_sees_project)", { task_id: EXEC_TASKS.q, body: "x" }, true],
    ["an absent task", { task_id: "exec-task-absent", body: "x" }, false],
    ["a posted update", { project_update_id: POSTED, body: "x" }, true],
    ["a draft update", { project_update_id: DRAFT, body: "x" }, false],
    ["an absent update", { project_update_id: "exec-update-absent", body: "x" }, false],
    ["no parent", { body: "x" }, false],
  ] as [string, CommentValues, boolean][])("on %s holds = %s", async (_label, values, expected) => {
    expect(await holds({ kind: "comment_parent_open" }, values)).toBe(expected);
  });
});

describe("comment_reply_target in SQL", () => {
  it.each([
    ["no reply target", { task_id: T, body: "x" }, true],
    ["an explicit null reply target", { task_id: T, reply_to_comment_id: null, body: "x" }, true],
    ["a top-level comment on the same task", { task_id: T, reply_to_comment_id: "top-on-t", body: "x" }, true],
    ["a reply on the same task", { task_id: T, reply_to_comment_id: "reply-on-t", body: "x" }, false],
    ["a top-level comment on another task", { task_id: T, reply_to_comment_id: "top-on-tq", body: "x" }, false],
    ["a top-level comment on an update", { task_id: T, reply_to_comment_id: "top-on-posted", body: "x" }, false],
    ["an absent comment", { task_id: T, reply_to_comment_id: "absent", body: "x" }, false],
    ["a top-level comment on the same update", { project_update_id: POSTED, reply_to_comment_id: "top-on-posted", body: "x" }, true],
    ["a task comment from an update", { project_update_id: POSTED, reply_to_comment_id: "top-on-t", body: "x" }, false],
  ] as [string, CommentValues, boolean][])("with %s holds = %s", async (_label, values, expected) => {
    expect(await holds({ kind: "comment_reply_target" }, values)).toBe(expected);
  });
});

describe("comment conditions allowlist", () => {
  it.each(["comment_parent_open", "comment_reply_target"] as const)(
    "accepts %s only on a comment create, with no extra field",
    (kind) => {
      expect(validateGuardedRootConditions("comment", [{ kind }])).toEqual([]);
      expect(validateGuardedRootConditions("task", [{ kind }])).toEqual([
        { field: "rootConditions[0].kind", message: "is not allowed on task" },
      ]);
      expect(validateGuardedRootConditions("comment", [{ kind }], "rootConditions", "update")).toEqual([
        { field: "rootConditions[0].kind", message: "is not allowed on comment" },
      ]);
      expect(validateGuardedRootConditions("comment", [{ kind, commentId: "top-on-t" }])).toEqual([
        { field: "rootConditions[0].commentId", message: "is not a field of this condition" },
      ]);
      expect(validateGuardedRootConditions("comment", [{ kind }, { kind }])).toEqual([
        { field: "rootConditions[1].kind", message: "repeats an earlier condition" },
      ]);
      expect(() => renderGuardedRootCondition({ kind }, staff, { table: "task", rowId: T })).toThrow(TypeError);
      expect(() => renderGuardedRootCondition({ kind }, staff)).toThrow(TypeError);
    },
  );

  it("orders the parent right after project visibility and the reply target after the named members", () => {
    expect(
      orderGuardedRootConditions([
        { kind: "comment_reply_target" },
        { kind: "eligible_task_member", userId: director },
        { kind: "comment_parent_open" },
        { kind: "actor_sees_project" },
      ]).map((condition) => condition.kind),
    ).toEqual(["actor_sees_project", "comment_parent_open", "eligible_task_member", "comment_reply_target"]);
  });
});

describe("comment conditions on the guarded create", () => {
  it("writes a reply to a top-level comment on the same task", async () => {
    const result = await runGuardedCreate(env.DB, commentCommand({ task_id: T, reply_to_comment_id: "top-on-t", body: "Reply" }));
    expect(result).toMatchObject({ ok: true, replayed: false });
  });

  it("refuses a draft update as the parent before an ineligible mention, writing nothing", async () => {
    const before = await countExecutionRows();
    const result = await runGuardedCreate(
      env.DB,
      commentCommand(
        { project_update_id: DRAFT, body: "On a draft" },
        {
          children: [{ kind: "insert", table: "comment_mention", values: { user_id: outsider } }],
          rootConditions: [
            { kind: "actor_sees_project" },
            { kind: "comment_parent_open" },
            { kind: "comment_reply_target" },
            { kind: "eligible_task_member", userId: outsider },
          ],
        },
      ),
    );
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "comment_parent_open" });
    expect(await countExecutionRows()).toEqual(before);
  });

  it.each([
    ["reply-on-t", "a reply"],
    ["top-on-tq", "another task's comment"],
    ["top-on-posted", "an update's comment"],
  ])("refuses a reply to %s (%s), writing nothing", async (replyTo) => {
    const before = await countExecutionRows();
    const result = await runGuardedCreate(env.DB, commentCommand({ task_id: T, reply_to_comment_id: replyTo, body: "Reply" }));
    expect(result).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "comment_reply_target" });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("writes nothing when the update goes back to draft between the pre-check and the batch", async () => {
    const commit = expectReady(
      await prepareGuardedCreate(env.DB, commentCommand({ project_update_id: POSTED, body: "Racing" })),
    );
    const before = await countExecutionRows();
    await setUpdateStatus(POSTED, "draft");
    expect(await commit()).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "comment_parent_open" });
    expect(await countExecutionRows()).toEqual(before);
  });

  it("writes nothing when the reply target becomes a reply between the pre-check and the batch", async () => {
    const commit = expectReady(
      await prepareGuardedCreate(env.DB, commentCommand({ task_id: T, reply_to_comment_id: "top-on-t", body: "Racing" })),
    );
    const before = await countExecutionRows();
    await insertComment("new-top-on-t", { taskId: T });
    await env.DB.prepare("UPDATE comment SET reply_to_comment_id = 'new-top-on-t' WHERE id = 'top-on-t'").run();
    expect(await commit()).toEqual({ ok: false, code: "PRECONDITION_FAILED", condition: "comment_reply_target" });
    expect(await countExecutionRows()).toEqual({ ...before, comment: before.comment + 1 });
  });

  it.each([
    ["a draft update", { project_update_id: DRAFT, body: "Direct" }],
    ["a reply to a reply", { task_id: T, reply_to_comment_id: "reply-on-t", body: "Direct" }],
    ["a cross-parent reply", { task_id: T, reply_to_comment_id: "top-on-posted", body: "Direct" }],
  ] as [string, CommentValues][])(
    "refuses %s in the root INSERT itself, without the orchestration pre-check",
    async (_label, values) => {
      const before = await countExecutionRows();
      const plan = buildGuardedCreateBatch(env.DB, {
        mutationId: crypto.randomUUID(),
        actorId: staff,
        transport: "web",
        idempotencyKey: "direct-comment",
        operation: "comment.created",
        payloadDigest: "digest",
        resourceTable: "comment",
        resourceId: "comment-direct",
        values,
        rootConditions: [{ kind: "comment_parent_open" }, { kind: "comment_reply_target" }],
        auditPayloadJson: "{}",
        outboxPayloadJson: "{}",
      });
      expect(await executeGuardedMutationBatch(env.DB, plan)).toEqual({ applied: false, reason: "guard_rejected" });
      expect(await countExecutionRows()).toEqual(before);
      expect(await selectRows("SELECT id FROM comment WHERE id = 'comment-direct'")).toEqual([]);
    },
  );
});
