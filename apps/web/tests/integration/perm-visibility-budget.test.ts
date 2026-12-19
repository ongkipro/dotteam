import { env } from "cloudflare:workers";
import { asc, desc } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { project } from "../../src/db/schema";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  countVisibleProjects,
  findVisibleProject,
  listVisibleProjectIds,
  permDb,
  pickVisibleProjects,
} from "../helpers/perm-fixture";

// Local p95 probe for the shared predicate (TASK-050 escalation condition,
// docs/spec/12 API budget <= 750 ms for a bounded list/detail read). Synthetic
// volume at 10x the docs/spec/12 project envelope: 10 teams, 50 users, 1,000
// projects on one or two teams each. Measured in-Worker against local D1,
// so it bounds the predicate cost, not client-to-Worker latency.

const P95_BUDGET_MS = 750;
const SAMPLES = 40;
const PROJECTS = 1000;
const STAFF_USER_ID = "perm-budget-user-12";

const SEED_SQL = [
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO user (id, name, email)
   SELECT printf('perm-budget-user-%02d', n), printf('Synthetic budget user %02d', n),
          printf('perm-budget-user-%02d@dotteam.test', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO member (id, user_id, role, status)
   SELECT printf('perm-budget-member-%02d', n), printf('perm-budget-user-%02d', n),
          CASE WHEN n = 0 THEN 'owner' WHEN n < 10 THEN 'director' ELSE 'staff' END, 'active'
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 9)
   INSERT INTO team (id, name, name_normalized)
   SELECT printf('perm-budget-team-%02d', n), printf('Budget team %02d', n),
          printf('budget team %02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO team_membership (team_id, user_id)
   SELECT printf('perm-budget-team-%02d', n % 10), printf('perm-budget-user-%02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT OR IGNORE INTO team_membership (team_id, user_id)
   SELECT printf('perm-budget-team-%02d', (n * 3) % 10), printf('perm-budget-user-%02d', n)
   FROM seq WHERE n % 7 = 0`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, updated_at)
   SELECT printf('perm-budget-project-%04d', n), printf('Budget project %04d', n),
          printf('budget project %04d', n), printf('perm-budget-user-%02d', 1 + n % 9),
          'perm-budget-user-00',
          strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01T00:00:00Z', printf('+%d minutes', n))
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project_team (project_id, team_id)
   SELECT printf('perm-budget-project-%04d', n), printf('perm-budget-team-%02d', n % 10) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT OR IGNORE INTO project_team (project_id, team_id)
   SELECT printf('perm-budget-project-%04d', n), printf('perm-budget-team-%02d', (n * 3) % 10)
   FROM seq`,
];

let staffScope: ActorScope | null = null;

beforeAll(async () => {
  await resetDomainTables();
  await env.DB.batch(SEED_SQL.map((statement) => env.DB.prepare(statement)));
  staffScope = await loadActorScope(permDb(), STAFF_USER_ID);
});

function p95(samples: number[]): number {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
}

async function measureP95(read: () => Promise<unknown>): Promise<number> {
  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index += 1) {
    const startedAt = performance.now();
    await read();
    samples.push(performance.now() - startedAt);
  }
  return p95(samples);
}

describe("projectVisibility local p95 budget", () => {
  it("seeds the synthetic volume and a Staff scope with partial visibility", async () => {
    const totals = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM project) AS projects, (SELECT COUNT(*) FROM project_team) AS links",
    ).first<{ projects: number; links: number }>();
    expect(totals?.projects).toBe(PROJECTS);
    expect(staffScope?.role).toBe("staff");
    const visible = await countVisibleProjects(staffScope);
    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThan(PROJECTS);
    // Project 0001 is on teams 01 and 03, owned by user 02: hidden from user 12 (team 02).
    expect(await findVisibleProject(staffScope, "perm-budget-project-0001")).toBeNull();
  });

  it("resolves the team subquery through the project_team and team_membership primary keys", async () => {
    const list = permDb()
      .select({ id: project.id })
      .from(project)
      .where(projectVisibility(staffScope))
      .orderBy(desc(project.updatedAt), asc(project.id))
      .limit(25)
      .toSQL();
    const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${list.sql}`)
      .bind(...list.params)
      .all<{ detail: string }>();
    const plan = results.map((row) => row.detail);
    expect(plan).toContainEqual(expect.stringMatching(/^SEARCH project_team USING COVERING INDEX /));
    expect(plan).toContainEqual(
      expect.stringMatching(/^SEARCH team_membership USING COVERING INDEX .*\(team_id=\? AND user_id=\?\)/),
    );
    expect(plan.filter((detail) => /^SCAN (project_team|team_membership)\b/.test(detail))).toEqual([]);
  });

  it.each([
    ["list (25 rows)", () => listVisibleProjectIds(staffScope)],
    ["count", () => countVisibleProjects(staffScope)],
    ["picker (50 rows)", () => pickVisibleProjects(staffScope)],
    ["detail (hidden id)", () => findVisibleProject(staffScope, "perm-budget-project-0001")],
    ["scope load + list", async () => listVisibleProjectIds(await loadActorScope(permDb(), STAFF_USER_ID))],
  ] as const)("%s stays within the p95 budget", async (name, read) => {
    const measured = await measureP95(read);
    console.info(`perm-visibility-budget ${name}: p95 ${measured.toFixed(2)} ms over ${SAMPLES} samples`);
    expect(measured).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
