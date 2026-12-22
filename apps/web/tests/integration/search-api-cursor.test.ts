import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { searchQuerySchema } from "@dotteam/shared/contracts/search";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { searchCountsSql, searchItemsSql } from "../../src/lib/search/search-read";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  coordinationApi,
  removeTeamMembership,
  resetCoordinationRows,
  setMemberRole,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
} from "../helpers/coordination-fixture";
import { insertSearchTasks, searchAs, searchPath } from "../helpers/search-fixture";

// TASK-084 search paging (`api.pagination`, AC-INT-12, docs/spec/07
// §Lists/search): newest change first with kind and id tie-breaks, no row
// twice or lost across pages; the signed cursor binds the actor, the query
// and the actor's role and teams, so it is refused (422) for another actor,
// another query, after a team removal or a role change. Bound parameters per
// statement stay fixed whatever the number of the actor's teams.

let fixture: CoordinationApiFixture;

const MANY_TEAMS = 120;

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
});

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM team_membership WHERE team_id LIKE 'many-team-%'"),
    env.DB.prepare("DELETE FROM team WHERE id LIKE 'many-team-%'"),
  ]);
});

async function seedPagerTasks(): Promise<void> {
  const tasks = Array.from({ length: 30 }, (_, index) => ({
    id: `pager-task-${String(index).padStart(2, "0")}`,
    title: `Pager item ${index}`,
    // Pairs share a second, so the kind and id tie-breaks decide their order.
    updatedAt: `2026-12-10T09:${String(Math.floor(index / 2)).padStart(2, "0")}:00Z`,
  }));
  await insertSearchTasks(COORD_PROJECTS.shared, fixture.owner.userId, tasks);
  await env.DB.prepare(
    `INSERT INTO milestone (id, project_id, name, name_normalized, weight, target_date, status, created_by_user_id, created_at, updated_at)
     VALUES ('pager-milestone', ?, 'Pager milestone', 'pager milestone', 1, '2026-12-31', 'active', ?, '2026-12-10T09:14:00Z', '2026-12-10T09:14:00Z')`,
  )
    .bind(COORD_PROJECTS.shared, fixture.owner.userId)
    .run();
}

describe("search paging and cursor binding", () => {
  it("pages newest change first with kind and id tie-breaks and no duplicates", async () => {
    await seedPagerTasks();
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await searchAs(fixture.deliveryStaff, { q: "pager", limit: "7", cursor: cursor ?? undefined });
      expect(page.counts).toEqual({ all: 31, project: 0, task: 30, milestone: 1, update: 0, handover: 0 });
      seen.push(...page.items.map((item) => `${item.kind}:${item.id}`));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBe(5);
    expect(seen).toHaveLength(31);
    expect(new Set(seen).size).toBe(31);
    // 09:14 holds tasks 29 and 28 and the milestone: `task` sorts after `milestone`, so it comes first (desc).
    expect(seen.slice(0, 4)).toEqual([
      "task:pager-task-29",
      "task:pager-task-28",
      "milestone:pager-milestone",
      "task:pager-task-27",
    ]);
    expect(seen.at(-1)).toBe("task:pager-task-00");
  });

  it("refuses a cursor after the actor leaves a team, but not before", async () => {
    const first = await searchAs(fixture.dualStaff, { q: "orbit", limit: "2" });
    const cursor = first.nextCursor;
    expect(cursor).not.toBeNull();
    const replay = await searchAs(fixture.dualStaff, { q: "orbit", limit: "2", cursor: cursor ?? undefined });
    expect(replay.items).toHaveLength(2);

    await removeTeamMembership(COORD_TEAMS.design, fixture.dualStaff.userId);
    await expectApiError(
      await coordinationApi(fixture.dualStaff, searchPath({ q: "orbit", limit: "2", cursor: cursor ?? undefined })),
      422,
      "VALIDATION_FAILED",
      { fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] } },
    );
    // A fresh first page reflects the reduced scope.
    const fresh = await searchAs(fixture.dualStaff, { q: "secret" });
    expect(fresh.counts.all).toBe(0);
  });

  it("refuses a cursor after a role change, from another actor, or for another query", async () => {
    const first = await searchAs(fixture.deliveryDirector, { q: "orbit", limit: "2" });
    const cursor = first.nextCursor ?? "";
    expect(cursor).not.toBe("");
    const refused = async (member: typeof fixture.owner, params: Record<string, string>) =>
      expectApiError(await coordinationApi(member, searchPath({ ...params, cursor })), 422, "VALIDATION_FAILED", {
        fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
      });
    await refused(fixture.deliveryStaff, { q: "orbit", limit: "2" });
    await refused(fixture.deliveryDirector, { q: "orbit task", limit: "2" });
    await refused(fixture.deliveryDirector, { q: "orbit", limit: "2", includeClosed: "true" });
    await refused(fixture.deliveryDirector, { q: "orbit", limit: "2", type: "task" });
    await setMemberRole(fixture.deliveryDirector.userId, "staff");
    await refused(fixture.deliveryDirector, { q: "orbit", limit: "2" });
  });

  it("binds a fixed number of parameters whatever the actor's team count", async () => {
    const statements: D1PreparedStatement[] = [];
    for (let index = 0; index < MANY_TEAMS; index += 1) {
      const teamId = `many-team-${String(index).padStart(3, "0")}`;
      statements.push(
        env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(teamId, teamId, teamId),
        env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(teamId, fixture.deliveryStaff.userId),
      );
    }
    await env.DB.batch(statements);
    const params = { q: "orbit", projectId: COORD_PROJECTS.shared, teamId: COORD_TEAMS.delivery, includeClosed: "true", limit: "1" };
    const first = await searchAs(fixture.deliveryStaff, params);
    expect(first.counts).toEqual({ all: 6, project: 1, task: 1, milestone: 1, update: 1, handover: 2 });
    const second = await searchAs(fixture.deliveryStaff, { ...params, cursor: first.nextCursor ?? undefined });
    expect(second.items).toHaveLength(1);

    const scope = {
      userId: fixture.deliveryStaff.userId,
      role: "staff" as const,
      teamIds: Array.from({ length: MANY_TEAMS }, (_, index) => `many-team-${index}`),
    };
    const query = searchQuerySchema.parse({ ...params, type: "all" });
    const items = renderScopedStatement(
      searchItemsSql(scope, query, { after: { updatedAt: "2026-12-10T09:00:00Z", kind: "task", id: "x" }, fetchLimit: 101 }),
    );
    const counts = renderScopedStatement(searchCountsSql(scope, query));
    expect(items.params.length).toBeLessThanOrEqual(20);
    expect(counts.params.length).toBeLessThanOrEqual(20);
    expect(items.sql).not.toMatch(/\bLIKE\b|\bGLOB\b|\bMATCH\b/i);
  });
});
