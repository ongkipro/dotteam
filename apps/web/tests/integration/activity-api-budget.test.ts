import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { activityPageSql, listActivity } from "../../src/lib/integrations/activity-read";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { COORD_PROJECTS, COORD_TASKS, COORD_USERS, type CoordinationApiFixture } from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { setupIsolationFixture } from "../helpers/isolation-fixture";

// Local p95 probe of the activity page (TASK-124; docs/spec/12 API budget
// <= 750 ms) over 50,000 audit events: half on the Design Private project the
// Delivery Director cannot see, half on the Shared project. `audit_event` has
// no index on `occurred_at`, so a page reads the whole log; the time printed here
// tells when it needs one. Measured in-Worker against local D1.

const P95_BUDGET_MS = 750;
const SAMPLES = 20;
const EVENTS = 50_000;

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
  await env.DB.prepare("DELETE FROM audit_event").run();
  for (let start = 0; start < EVENTS; start += 10_000) {
    await env.DB.prepare(
      `WITH RECURSIVE seq(n) AS (SELECT ?1 UNION ALL SELECT n + 1 FROM seq WHERE n < ?1 + 9999)
       INSERT INTO audit_event (id, actor_id, transport, action, resource_type, resource_id, resource_version, mutation_id, payload_json, occurred_at)
       SELECT printf('budget-%06d', n), ?2, 'web', 'task.updated', 'task', CASE WHEN n % 2 = 0 THEN ?3 ELSE ?4 END, 1,
              printf('budget-mutation-%06d', n), json_object('changes', json_object('title', printf('Title %d', n), 'description', ?5)),
              strftime('%Y-%m-%dT%H:%M:%SZ', '2026-01-01T00:00:00Z', printf('+%d minutes', n))
       FROM seq`,
    )
      .bind(start, fixture.owner.userId, COORD_TASKS.shared, COORD_TASKS.designPrivate, "d".repeat(400))
      .run();
  }
}, 120_000);

afterAll(async () => {
  await env.DB.prepare("DELETE FROM audit_event").run();
});

async function scopeOf(userId: string): Promise<ActorScope> {
  const scope = await loadActorScope(createDb(env.DB), userId);
  if (scope === null) throw new Error(`no scope for ${userId}`);
  return scope;
}

describe("the activity page over 50,000 events", () => {
  it.each(["owner", "deliveryDirector"] as const)("stays inside the budget for the %s", async (key) => {
    const scope = await scopeOf(key === "owner" ? fixture.owner.userId : COORD_USERS.deliveryDirector);
    const middle = { id: "budget-025000", sortValue: "2026-01-18T08:40:00Z" };
    for (const after of [null, middle]) {
      const input = { query: {}, after, fetchLimit: 51 };
      const samples: number[] = [];
      for (let index = 0; index < SAMPLES; index += 1) {
        const started = performance.now();
        const rows = await listActivity(env.DB, scope, input);
        samples.push(performance.now() - started);
        expect(rows).toHaveLength(51);
        if (key !== "owner") {
          expect(new Set(rows.map(({ project }) => project?.id))).toEqual(new Set([COORD_PROJECTS.shared]));
        }
      }
      samples.sort((a, b) => a - b);
      const p95 = samples[Math.ceil(SAMPLES * 0.95) - 1] ?? Number.POSITIVE_INFINITY;
      console.log(`activity ${key} ${after === null ? "first" : "middle"} page over ${EVENTS} events: p50 ${samples[SAMPLES / 2]} ms, p95 ${p95} ms`);
      expect(p95).toBeLessThanOrEqual(P95_BUDGET_MS);
    }
    const { sql, params } = renderScopedStatement(activityPageSql(scope, { query: {}, after: null, fetchLimit: 51 }));
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
    const steps = plan.results.map(({ detail }) => detail);
    console.log(`activity ${key} plan:\n${steps.join("\n")}`);
    // One pass over the log; its page, every record, project and name is found by key.
    const logSteps = steps.filter((step) => /^(?:SCAN|SEARCH) dispatch_event/.test(step));
    expect(logSteps.filter((step) => !step.endsWith("(id=?)"))).toHaveLength(1);
    for (const table of ["task", "actor", "event_project", "event_task"]) {
      expect(steps.some((step) => step.startsWith(`SCAN ${table}`)), table).toBe(false);
    }
  });
});
