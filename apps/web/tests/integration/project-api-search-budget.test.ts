import { normalizeName } from "@dotteam/shared/contracts/common";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { listProjects, summarizeProjects } from "../../src/lib/projects/project-read";
import { resetDomainTables } from "../helpers/db-domain-reset";

// TASK-039 escalation probe: the project search (`q` via `instr` over
// `name_normalized`, no FTS5) stays within the local p95 budget (docs/spec/12,
// <= 750 ms) at 1,000 synthetic projects. Measured in-Worker against local
// D1, so it bounds query cost, not client-to-Worker latency.

const P95_BUDGET_MS = 750;
const SAMPLES = 40;
const PROJECTS = 1000;
const OWNER_USER_ID = "project-budget-user-00";
const STAFF_USER_ID = "project-budget-user-12";

const SEED_SQL = [
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO user (id, name, email)
   SELECT printf('project-budget-user-%02d', n), printf('Synthetic budget user %02d', n),
          printf('project-budget-user-%02d@dotteam.test', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO member (id, user_id, role, status)
   SELECT printf('project-budget-member-%02d', n), printf('project-budget-user-%02d', n),
          CASE WHEN n = 0 THEN 'owner' WHEN n < 10 THEN 'director' ELSE 'staff' END, 'active'
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < 9)
   INSERT INTO team (id, name, name_normalized)
   SELECT printf('project-budget-team-%02d', n), printf('Budget team %02d', n),
          printf('budget team %02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 49)
   INSERT INTO team_membership (team_id, user_id)
   SELECT printf('project-budget-team-%02d', n % 10), printf('project-budget-user-%02d', n) FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id, updated_at)
   SELECT printf('project-budget-project-%04d', n),
          printf('Synthetic %s rollout %04d', CASE n % 3 WHEN 0 THEN 'Harbor' WHEN 1 THEN 'Lumen' ELSE 'Orbit' END, n),
          printf('synthetic %s rollout %04d', CASE n % 3 WHEN 0 THEN 'harbor' WHEN 1 THEN 'lumen' ELSE 'orbit' END, n),
          printf('project-budget-user-%02d', 1 + n % 9), 'project-budget-user-00',
          strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01T00:00:00Z', printf('+%d minutes', n))
   FROM seq`,
  `WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM seq WHERE n < ${PROJECTS - 1})
   INSERT INTO project_team (project_id, team_id)
   SELECT printf('project-budget-project-%04d', n), printf('project-budget-team-%02d', n % 10) FROM seq`,
];

let ownerScope: ActorScope;
let staffScope: ActorScope;

beforeAll(async () => {
  await resetDomainTables();
  await env.DB.batch(SEED_SQL.map((statement) => env.DB.prepare(statement)));
  const db = createDb(env.DB);
  const [owner, staff] = await Promise.all([
    loadActorScope(db, OWNER_USER_ID),
    loadActorScope(db, STAFF_USER_ID),
  ]);
  if (owner === null || staff === null) {
    throw new Error("budget fixture scopes missing");
  }
  ownerScope = owner;
  staffScope = staff;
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

const PAGE = { after: null, fetchLimit: 26 };

describe("project search local p95 budget", () => {
  it("finds matches by normalized substring under the predicate", async () => {
    const db = createDb(env.DB);
    const owner = await listProjects(db, ownerScope, { q: normalizeName("  LUMEN ") }, PAGE);
    const staff = await listProjects(db, staffScope, { q: "lumen" }, PAGE);

    expect(owner).toHaveLength(26);
    expect(owner.every((row) => row.name.includes("Lumen"))).toBe(true);
    expect(staff.length).toBeGreaterThan(0);
    // User 12 is only on team 02, so every visible row has that team.
    expect(staff.every((row) => row.teams.some((team) => team.id === "project-budget-team-02"))).toBe(
      true,
    );
  });

  it("judges the right to a project before its name, so the time tells nothing of a hidden one", async () => {
    const texts: string[] = [];
    const DB = new Proxy(env.DB, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (property === "prepare") texts.push(String(args[0]));
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    for (const filters of [{}, { teamId: "project-budget-team-02" }, { health: "unknown" }] as const) {
      texts.length = 0;
      await listProjects(createDb(DB), staffScope, { q: "harbor", ...filters }, PAGE);
      const matching = texts.filter((text) => text.includes("instr("));
      expect(matching.length).toBeGreaterThan(0);
      for (const text of matching) {
        expect(text.split("instr(")).toHaveLength(2);
        expect(text).toMatch(/CASE WHEN \("project"\."owner_user_id" = \? OR EXISTS \(SELECT 1 FROM "project_team" [^?]*\?\)\) THEN instr\("project"\."name_normalized", \?\) > 0 END/);
      }
    }
  });

  it.each([
    ["owner search (26 rows)", () => listProjects(createDb(env.DB), ownerScope, { q: "orbit" }, PAGE)],
    ["Staff search (26 rows)", () => listProjects(createDb(env.DB), staffScope, { q: "harbor" }, PAGE)],
    [
      "Staff search without a match",
      () => listProjects(createDb(env.DB), staffScope, { q: "absent-term" }, PAGE),
    ],
    ["Staff summary", () => summarizeProjects(createDb(env.DB), staffScope)],
  ] as const)("%s stays within the p95 budget", async (name, read) => {
    const measured = await measureP95(read);
    console.info(`project-search-budget ${name}: p95 ${measured.toFixed(2)} ms over ${SAMPLES} samples`);
    expect(measured).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
