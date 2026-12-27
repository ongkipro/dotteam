import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import {
  countUnreadInboxItems,
  inboxRowsQuery,
  listInboxItems,
  unreadInboxCountQuery,
} from "../../src/lib/inbox/inbox-read";
import { myAssignedTasksQuery, myReviewQueueQuery, readMyWork } from "../../src/lib/my-work/my-work-read";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { resetExecutionTables } from "../helpers/db-execution-reset";

// TASK-065 read-time join plan and budget (A3, escalation clause): the inbox
// list, the unread count and both My Work queries are index-backed (no full
// scan of `notification`, `task`, `project` or the join tables) and stay
// within the local p95 read budget (docs/spec/12, <= 750 ms) at synthetic
// volume: 3,000 tasks on 3 projects (one hidden from the reader), 6,000
// notifications for two recipients across every kind, and 2 audited status
// changes per task. Measured in-Worker against local D1.

const P95_BUDGET_MS = 750;
const SAMPLES = 40;
const TASKS = 3000;
const NOTIFICATIONS = 6000;
const READER = "inbox-budget-user-1";

const SEED_SQL = [
  `INSERT INTO user (id, name, email) VALUES
     ('inbox-budget-user-0', 'Synthetic budget owner', 'inbox-budget-user-0@dotteam.test'),
     ('inbox-budget-user-1', 'Synthetic budget reader', 'inbox-budget-user-1@dotteam.test'),
     ('inbox-budget-user-2', 'Synthetic budget teammate', 'inbox-budget-user-2@dotteam.test'),
     ('inbox-budget-user-3', 'Synthetic budget director', 'inbox-budget-user-3@dotteam.test')`,
  `INSERT INTO member (id, user_id, role, status) VALUES
     ('inbox-budget-member-0', 'inbox-budget-user-0', 'owner', 'active'),
     ('inbox-budget-member-1', 'inbox-budget-user-1', 'staff', 'active'),
     ('inbox-budget-member-2', 'inbox-budget-user-2', 'staff', 'active'),
     ('inbox-budget-member-3', 'inbox-budget-user-3', 'director', 'active')`,
  `INSERT INTO team (id, name, name_normalized) VALUES ('inbox-budget-team', 'Budget team', 'budget team')`,
  `INSERT INTO team_membership (team_id, user_id) VALUES
     ('inbox-budget-team', 'inbox-budget-user-1'),
     ('inbox-budget-team', 'inbox-budget-user-2'),
     ('inbox-budget-team', 'inbox-budget-user-3')`,
  `INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES
     ('inbox-budget-project-0', 'Budget project 0', 'budget project 0', 'inbox-budget-user-1', 'inbox-budget-user-0'),
     ('inbox-budget-project-1', 'Budget project 1', 'budget project 1', 'inbox-budget-user-0', 'inbox-budget-user-0'),
     ('inbox-budget-project-2', 'Budget project 2', 'budget project 2', 'inbox-budget-user-0', 'inbox-budget-user-0')`,
  `INSERT INTO project_team (project_id, team_id) VALUES
     ('inbox-budget-project-0', 'inbox-budget-team'),
     ('inbox-budget-project-1', 'inbox-budget-team')`,
  // Task n: project n % 3 (project 2 hidden from the reader), assignee reader
  // or teammate, reviewer the director on every fourth task.
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${TASKS - 1})
   INSERT INTO task (id, project_id, title, title_normalized, status, priority, assignee_user_id, reviewer_user_id, created_by_user_id, due_date, version)
   SELECT printf('inbox-budget-task-%04d', n), printf('inbox-budget-project-%d', n % 3),
          printf('Synthetic budget task %04d', n), printf('synthetic budget task %04d', n),
          CASE n % 6 WHEN 0 THEN 'backlog' WHEN 1 THEN 'ready' WHEN 2 THEN 'in_progress' WHEN 3 THEN 'in_review' WHEN 4 THEN 'done' ELSE 'canceled' END,
          n % 4,
          CASE WHEN n % 2 = 0 THEN 'inbox-budget-user-1' ELSE 'inbox-budget-user-2' END,
          CASE WHEN n % 4 = 3 THEN 'inbox-budget-user-3' ELSE NULL END,
          'inbox-budget-user-0',
          CASE WHEN n % 5 = 0 THEN NULL ELSE date('2027-01-01', printf('+%d days', n % 90)) END,
          3
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${2 * TASKS - 1})
   INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json)
   SELECT printf('inbox-budget-audit-%05d', n), 'inbox-budget-user-3', 'web', 'task.status_changed', 'task',
          printf('inbox-budget-task-%04d', n / 2), 2 + n % 2, printf('inbox-budget-mutation-%05d', n),
          json_object('changes', json_object('status', CASE n % 2 WHEN 0 THEN 'in_progress' ELSE 'in_review' END))
   FROM seq`,
  // Notification n: recipient reader or teammate, a task kind rotating over
  // every action and update kind of a task source, about task n % TASKS.
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${NOTIFICATIONS - 1}),
   rows AS (
     SELECT n,
            CASE n % 5 WHEN 0 THEN 'task_assigned' WHEN 1 THEN 'review_requested' WHEN 2 THEN 'changes_requested'
              WHEN 3 THEN 'task_accepted' ELSE 'task_reopened' END AS kind,
            printf('inbox-budget-task-%04d', n % ${TASKS}) AS task_id,
            printf('inbox-budget-project-%d', (n % ${TASKS}) % 3) AS project_id,
            CASE WHEN (n / 7) % 2 = 0 THEN 'inbox-budget-user-1' ELSE 'inbox-budget-user-2' END AS recipient
     FROM seq)
   INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, source_version, dedup_key, read_at, created_at)
   SELECT printf('inbox-budget-notification-%05d', n), recipient, kind,
          kind IN ('task_assigned', 'review_requested', 'changes_requested', 'blocker_assigned'),
          project_id, task_id, 'inbox-budget-user-3', 2, printf('%s:%s:%d', kind, task_id, n),
          CASE WHEN n % 3 = 0 THEN '2026-12-21T10:00:00Z' ELSE NULL END,
          strftime('%Y-%m-%dT%H:%M:%SZ', '2026-12-01T00:00:00Z', printf('+%d minutes', n / 2))
   FROM rows`,
];

let readerScope: ActorScope;

beforeAll(async () => {
  await resetExecutionTables();
  await resetDomainTables();
  await env.DB.batch(SEED_SQL.map((statement) => env.DB.prepare(statement)));
  const scope = await loadActorScope(createDb(env.DB), READER);
  if (scope === null) {
    throw new Error("budget fixture scope missing");
  }
  readerScope = scope;
});

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
}

async function planOf(query: { toSQL(): { sql: string; params: unknown[] } }): Promise<string[]> {
  const { sql, params } = query.toSQL();
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...params)
    .all<{ detail: string }>();
  return results.map((row) => row.detail);
}

/** Full scans of the read's tables (a `SCAN … USING INDEX` reads the whole index too). */
const FULL_SCAN = /^SCAN (notification|task|project|project_team|team_membership|member|audit_event|blocker|comment|project_update|user)\b/;

async function measure(label: string, read: () => Promise<unknown>): Promise<number> {
  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index += 1) {
    const startedAt = performance.now();
    await read();
    samples.push(performance.now() - startedAt);
  }
  const measured = p95(samples);
  console.info(`inbox-api-budget ${label} p95 ${measured.toFixed(1)} ms over ${SAMPLES} samples`);
  return measured;
}

describe("inbox and My Work read plans", () => {
  it("reads the caller's notifications through the recipient index, never scanning a table", async () => {
    const db = createDb(env.DB);
    const plans = {
      list: await planOf(
        inboxRowsQuery(db, readerScope, "action", {
          after: { sortValue: "2026-12-02T00:00:00Z", id: "inbox-budget-notification-03000" },
          fetchLimit: 26,
        }),
      ),
      count: await planOf(unreadInboxCountQuery(db, readerScope)),
      assigned: await planOf(myAssignedTasksQuery(db, readerScope, 201)),
      review: await planOf(myReviewQueueQuery(db, readerScope, 201)),
    };
    for (const [name, plan] of Object.entries(plans)) {
      console.info(`inbox-api-budget ${name} plan:\n${plan.join("\n")}`);
      expect(plan.filter((detail) => FULL_SCAN.test(detail))).toEqual([]);
    }
    // Either recipient-leading index serves the list (the planner picks one);
    // newest-first order is a sort over the caller's rows only.
    expect(
      plans.list.some((detail) => /^SEARCH notification USING INDEX notification_recipient_user_id_\w+ \(recipient_user_id=\?/.test(detail)),
    ).toBe(true);
    expect(plans.count.some((detail) => /\(recipient_user_id=\? AND read_at=\?\)/.test(detail))).toBe(true);
    expect(plans.list.some((detail) => /^SEARCH status_audit USING INDEX audit_event_resource_idx/.test(detail))).toBe(true);
    expect(plans.assigned.some((detail) => /^SEARCH task USING INDEX task_assignee_user_id_status_idx/.test(detail))).toBe(true);
    expect(plans.review.some((detail) => /^SEARCH task USING INDEX task_reviewer_user_id_status_idx/.test(detail))).toBe(true);
  });
});

describe("inbox and My Work read budget", () => {
  it("stays within the p95 budget for the list, the count and My Work", async () => {
    const db = createDb(env.DB);
    const firstPage = await listInboxItems(db, readerScope, "action", { after: null, fetchLimit: 26 });
    expect(firstPage).toHaveLength(26);
    expect(new Set(firstPage.map((item) => item.project?.id))).not.toContain("inbox-budget-project-2");
    expect((await countUnreadInboxItems(db, readerScope)).unreadCount).toBeGreaterThan(0);
    const work = await readMyWork(db, readerScope, Date.parse("2026-12-21T09:00:00Z"));
    expect(work.truncated).toBe(true);

    const nowMs = Date.parse("2026-12-21T09:00:00Z");
    const budgets = {
      list: await measure("list", () => listInboxItems(db, readerScope, "action", { after: null, fetchLimit: 26 })),
      updates: await measure("updates", () => listInboxItems(db, readerScope, "updates", { after: null, fetchLimit: 101 })),
      count: await measure("count", () => countUnreadInboxItems(db, readerScope)),
      myWork: await measure("my-work", () => readMyWork(db, readerScope, nowMs)),
    };
    for (const measured of Object.values(budgets)) {
      expect(measured).toBeLessThanOrEqual(P95_BUDGET_MS);
    }
  });
});
