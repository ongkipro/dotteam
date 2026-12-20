import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { renderGuardedRootCondition, type GuardedRootCondition } from "../../src/db/guarded-root-conditions";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { loadVisibleTask } from "../../src/lib/permissions/task-visibility";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";
import { PERM_PROJECTS, PERM_USERS, permDb, seedPermFixture } from "../helpers/perm-fixture";

// TASK-057 `loadVisibleTask` reads a task through the TASK-050 project
// predicate (hidden = absent), and the guard's in-SQL `actor_sees_project`
// and `eligible_task_member` agree with that predicate for every fixture
// member and project.

const { p, q, r } = PERM_PROJECTS;
const TASKS = { [p]: "perm-task-p", [q]: "perm-task-q", [r]: "perm-task-r" } as const;
const ABSENT_TASK_ID = "perm-task-absent";

beforeEach(async () => {
  await resetExecutionTables();
  await resetDomainTables();
  await seedPermFixture();
  await env.DB.batch(
    Object.entries(TASKS).map(([projectId, taskId]) =>
      env.DB.prepare(
        `INSERT INTO task (id, project_id, title, title_normalized, status, assignee_user_id, created_by_user_id)
         VALUES (?, ?, ?, ?, 'in_progress', ?, ?)`,
      ).bind(taskId, projectId, `Task ${projectId}`, `task ${projectId}`, PERM_USERS.s, PERM_USERS.owner),
    ),
  );
});

async function visibleTaskOf(userId: string, taskId: string) {
  return loadVisibleTask(permDb(), await loadActorScope(permDb(), userId), taskId);
}

async function sqlHolds(condition: GuardedRootCondition, actorId: string, taskId: string): Promise<boolean> {
  const rendered = renderGuardedRootCondition(condition, actorId, { table: "task", rowId: taskId });
  const row = await env.DB.prepare(`SELECT ${rendered.sql} AS holds`)
    .bind(...rendered.params)
    .first<{ holds: number }>();
  return row?.holds === 1;
}

describe("loadVisibleTask", () => {
  it("returns the task with its project lifecycle and accountable owner to a member who sees the project", async () => {
    expect(await visibleTaskOf(PERM_USERS.s, TASKS[p])).toEqual({
      id: TASKS[p],
      projectId: p,
      status: "in_progress",
      priority: 2,
      assigneeUserId: PERM_USERS.s,
      reviewerUserId: null,
      createdByUserId: PERM_USERS.owner,
      version: 1,
      projectLifecycle: "draft",
      projectOwnerUserId: PERM_USERS.owner,
    });
  });

  it("returns the same null for a hidden task and an absent one", async () => {
    const hidden = await visibleTaskOf(PERM_USERS.c, TASKS[p]);
    const absent = await visibleTaskOf(PERM_USERS.c, ABSENT_TASK_ID);

    expect(hidden).toBeNull();
    expect(absent).toStrictEqual(hidden);
    expect(await visibleTaskOf(PERM_USERS.b, TASKS[q])).toStrictEqual(
      await visibleTaskOf(PERM_USERS.b, ABSENT_TASK_ID),
    );
  });

  it("returns null without a scope (suspended or unknown member)", async () => {
    expect(await visibleTaskOf(PERM_USERS.e, TASKS[p])).toBeNull();
    expect(await loadVisibleTask(permDb(), null, TASKS[p])).toBeNull();
  });
});

describe("in-SQL task conditions agree with the TASK-050 predicate", () => {
  const users = Object.entries(PERM_USERS);

  it.each(users)("%s: actor_sees_project and eligible_task_member match loadVisibleTask on every task", async (_name, userId) => {
    for (const taskId of [...Object.values(TASKS), ABSENT_TASK_ID]) {
      const visible = (await visibleTaskOf(userId, taskId)) !== null;

      expect(await sqlHolds({ kind: "actor_sees_project" }, userId, taskId)).toBe(visible);
      expect(await sqlHolds({ kind: "eligible_task_member", userId }, PERM_USERS.owner, taskId)).toBe(visible);
    }
  });

  it("covers the fixture contract: D sees R only through ownership, B never sees Q", async () => {
    expect(await sqlHolds({ kind: "actor_sees_project" }, PERM_USERS.d, TASKS[r])).toBe(true);
    expect(await sqlHolds({ kind: "actor_sees_project" }, PERM_USERS.b, TASKS[q])).toBe(false);
  });
});
