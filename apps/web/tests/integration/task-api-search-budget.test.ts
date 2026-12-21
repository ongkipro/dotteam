import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { listProjectTasks, projectTaskRowsQuery } from "../../src/lib/tasks/task-read";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-060 Lane 1 `task.title_normalized` index decision: the task list `q`
// search is `instr(title_normalized, ?)` inside one project, so it reads the
// project's rows through `task_project_id_status_idx` and no title index
// (substring search cannot use a B-tree index). This proves the plan never
// scans `task` and the search stays within the local p95 budget
// (docs/spec/12, <= 750 ms) at 2,000 synthetic tasks, 1,000 in the searched
// project. Measured in-Worker against local D1.

const P95_BUDGET_MS = 750;
const SAMPLES = 40;
const TASKS_PER_PROJECT = 1000;
const STAFF_USER_ID = "task-budget-user-01";
const PROJECT_ID = "task-budget-project-0";

const SEED_SQL = [
  `INSERT INTO user (id, name, email) VALUES
     ('task-budget-user-00', 'Synthetic budget owner', 'task-budget-user-00@dotteam.test'),
     ('task-budget-user-01', 'Synthetic budget staff', 'task-budget-user-01@dotteam.test')`,
  `INSERT INTO member (id, user_id, role, status) VALUES
     ('task-budget-member-00', 'task-budget-user-00', 'owner', 'active'),
     ('task-budget-member-01', 'task-budget-user-01', 'staff', 'active')`,
  `INSERT INTO team (id, name, name_normalized) VALUES ('task-budget-team', 'Budget team', 'budget team')`,
  `INSERT INTO team_membership (team_id, user_id) VALUES ('task-budget-team', 'task-budget-user-01')`,
  `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES
     ('task-budget-project-0', 'Budget project 0', 'budget project 0', 'task-budget-user-00', 'task-budget-user-00'),
     ('task-budget-project-1', 'Budget project 1', 'budget project 1', 'task-budget-user-00', 'task-budget-user-00')`,
  `INSERT INTO project_team (project_id, team_id) VALUES ('task-budget-project-0', 'task-budget-team')`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${2 * TASKS_PER_PROJECT - 1})
   INSERT INTO task (id, project_id, title, title_normalized, status, priority, created_by_user_id, due_date)
   SELECT printf('task-budget-task-%04d', n), printf('task-budget-project-%d', n % 2),
          printf('Synthetic %s step %04d', CASE n % 3 WHEN 0 THEN 'Harbor' WHEN 1 THEN 'Lumen' ELSE 'Orbit' END, n),
          printf('synthetic %s step %04d', CASE n % 3 WHEN 0 THEN 'harbor' WHEN 1 THEN 'lumen' ELSE 'orbit' END, n),
          CASE n % 4 WHEN 0 THEN 'backlog' WHEN 1 THEN 'ready' WHEN 2 THEN 'in_progress' ELSE 'done' END,
          n % 4, 'task-budget-user-00',
          CASE WHEN n % 5 = 0 THEN NULL ELSE date('2027-01-01', printf('+%d days', n % 90)) END
   FROM seq`,
];

let staffScope: ActorScope;

beforeAll(async () => {
  await resetExecutionTables();
  await resetDomainTables();
  await env.DB.batch(SEED_SQL.map((statement) => env.DB.prepare(statement)));
  const scope = await loadActorScope(createDb(env.DB), STAFF_USER_ID);
  if (scope === null) {
    throw new Error("budget fixture scope missing");
  }
  staffScope = scope;
});

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
}

describe("task list search plan and budget", () => {
  it("searches one project's tasks through the project index, never scanning task", async () => {
    const query = projectTaskRowsQuery(
      createDb(env.DB),
      staffScope,
      PROJECT_ID,
      { q: "lumen", status: ["ready", "in_progress"] },
      { after: { priority: 1, dueDate: "2027-01-10", id: "task-budget-task-0001" }, fetchLimit: 26 },
    ).toSQL();
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .bind(...query.params)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail);
    console.info(`task-api-search-budget plan:\n${plan.join("\n")}`);
    expect(plan.some((detail) => /^SEARCH task USING INDEX task_project_id_status_idx/.test(detail))).toBe(true);
    expect(plan.filter((detail) => /^SCAN (task|project|member|project_team|team_membership)\b/.test(detail))).toEqual([]);
  });

  it("stays within the p95 budget for a title search", async () => {
    const db = createDb(env.DB);
    const samples: number[] = [];
    let found = 0;
    for (let index = 0; index < SAMPLES; index += 1) {
      const startedAt = performance.now();
      const rows = await listProjectTasks(db, staffScope, PROJECT_ID, { q: "lumen step" }, { after: null, fetchLimit: 26 });
      samples.push(performance.now() - startedAt);
      found = rows?.length ?? -1;
    }
    expect(found).toBe(26);
    const measured = p95(samples);
    console.info(`task-api-search-budget p95 ${measured.toFixed(1)} ms over ${SAMPLES} samples`);
    expect(measured).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
