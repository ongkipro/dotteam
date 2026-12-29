import { SEARCH_ENTITY_KINDS, searchQuerySchema } from "@dotteam/shared/contracts/search";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderScopedStatement } from "../../src/lib/coordination/scoped-statements";
import { searchCountsSql, searchItemsSql } from "../../src/lib/search/search-read";
import {
  COORD_HANDOVERS,
  COORD_MILESTONES,
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  resetCoordinationRows,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
} from "../helpers/coordination-fixture";
import { ZERO_SEARCH_COUNTS, searchAs } from "../helpers/search-fixture";

// TASK-084 search isolation (AC-01, AC-14, `B03-L1-05`, `B03-L2-12`): every
// hit and count comes from projects the reader sees; Ops Staff finds nothing
// of Delivery or Design; a hidden `projectId` or `teamId` filter yields zero
// items and zero counts; drafts never match; closed records need
// `includeClosed=true`.

let fixture: CoordinationApiFixture;

beforeAll(async () => {
  fixture = await setupCoordinationApiFixture();
});

beforeEach(async () => {
  await resetCoordinationRows();
});

function idsOf(page: { items: { kind: string; id: string }[] }): string[] {
  return page.items.map((item) => `${item.kind}:${item.id}`).sort();
}

describe("search scope", () => {
  it("gives Ops Staff zero hits and zero counts for Delivery and Design records", async () => {
    const page = await searchAs(fixture.opsStaff, { q: "orbit", includeClosed: "true" });
    expect(page.items).toEqual([]);
    expect(page.counts).toEqual(ZERO_SEARCH_COUNTS);
    expect(page.nextCursor).toBeNull();
    // Ops Staff still finds its own project.
    const own = await searchAs(fixture.opsStaff, { q: "payroll" });
    expect(idsOf(own)).toEqual([`project:${COORD_PROJECTS.ops}`, `task:${COORD_TASKS.ops}`]);
  });

  it("returns Delivery Staff only shared and Delivery records, never Design-private ones or drafts", async () => {
    const page = await searchAs(fixture.deliveryStaff, { q: "orbit" });
    expect(idsOf(page)).toEqual(
      [
        `handover:${COORD_HANDOVERS.shared}`,
        `milestone:${COORD_MILESTONES.excluded}`,
        `milestone:${COORD_MILESTONES.shared}`,
        `project:${COORD_PROJECTS.delivery}`,
        `project:${COORD_PROJECTS.shared}`,
        `task:${COORD_TASKS.delivery}`,
        `task:${COORD_TASKS.shared}`,
        `update:${COORD_UPDATES.sharedPosted}`,
      ].sort(),
    );
    expect(page.counts).toEqual({ all: 8, project: 2, task: 2, milestone: 2, update: 1, handover: 1 });
    const update = page.items.find((item) => item.kind === "update");
    expect(update).toMatchObject({
      title: "Orbit shared update: launch checklist ready",
      snippet: "Orbit shared update: launch checklist ready",
      project: { id: COORD_PROJECTS.shared, name: "Orbit Shared Launch", lifecycle: "active" },
    });
  });

  it("never matches a draft update, even for its author", async () => {
    const page = await searchAs(fixture.deliveryDirector, { q: "draft update", type: "update" });
    expect(page.items).toEqual([]);
    expect(page.counts.update).toBe(0);
  });

  it("shows the owner every record and the Design CTO the Design-private ones", async () => {
    const owner = await searchAs(fixture.owner, { q: "orbit" });
    expect(owner.counts).toEqual({ all: 12, project: 3, task: 3, milestone: 3, update: 2, handover: 1 });
    const cto = await searchAs(fixture.designCto, { q: "secret" });
    expect(idsOf(cto)).toEqual(
      [
        `milestone:${COORD_MILESTONES.designPrivate}`,
        `project:${COORD_PROJECTS.designPrivate}`,
        `task:${COORD_TASKS.designPrivate}`,
        `update:${COORD_UPDATES.designPosted}`,
      ].sort(),
    );
    const delivery = await searchAs(fixture.deliveryDirector, { q: "secret" });
    expect(delivery.items).toEqual([]);
    expect(delivery.counts).toEqual(ZERO_SEARCH_COUNTS);
  });

  it("omits closed projects and canceled tasks and handovers unless includeClosed=true", async () => {
    const open = await searchAs(fixture.deliveryStaff, { q: "orbit" });
    const openIds = idsOf(open);
    expect(openIds).not.toContain(`project:${COORD_PROJECTS.archive}`);
    expect(openIds).not.toContain(`task:${COORD_TASKS.archive}`);
    expect(openIds).not.toContain(`task:${COORD_TASKS.canceled}`);
    expect(openIds).not.toContain(`handover:${COORD_HANDOVERS.canceled}`);

    const closed = await searchAs(fixture.deliveryStaff, { q: "orbit", includeClosed: "true" });
    expect(idsOf(closed)).toEqual(
      expect.arrayContaining([
        `project:${COORD_PROJECTS.archive}`,
        `task:${COORD_TASKS.archive}`,
        `task:${COORD_TASKS.canceled}`,
        `handover:${COORD_HANDOVERS.canceled}`,
      ]),
    );
    expect(closed.counts).toEqual({ all: 12, project: 3, task: 4, milestone: 2, update: 1, handover: 2 });
  });

  it("filters by type while the counts keep every kind", async () => {
    const tasks = await searchAs(fixture.deliveryStaff, { q: "orbit", type: "task" });
    expect(tasks.items.every((item) => item.kind === "task")).toBe(true);
    expect(tasks.items).toHaveLength(2);
    expect(tasks.counts).toEqual({ all: 8, project: 2, task: 2, milestone: 2, update: 1, handover: 1 });
  });

  it("returns zero items and zero counts for a hidden projectId or teamId", async () => {
    const hiddenProject = await searchAs(fixture.deliveryStaff, { q: "orbit", projectId: COORD_PROJECTS.designPrivate });
    expect(hiddenProject.items).toEqual([]);
    expect(hiddenProject.counts).toEqual(ZERO_SEARCH_COUNTS);

    // Design shares a project with Delivery, but Delivery Staff is not in Design.
    const hiddenTeam = await searchAs(fixture.deliveryStaff, { q: "orbit", teamId: COORD_TEAMS.design });
    expect(hiddenTeam.items).toEqual([]);
    expect(hiddenTeam.counts).toEqual(ZERO_SEARCH_COUNTS);

    const opsTeam = await searchAs(fixture.opsStaff, { q: "orbit", teamId: COORD_TEAMS.delivery, includeClosed: "true" });
    expect(opsTeam.counts).toEqual(ZERO_SEARCH_COUNTS);

    const absent = await searchAs(fixture.owner, { q: "orbit", projectId: "coord-project-absent" });
    expect(absent.counts).toEqual(ZERO_SEARCH_COUNTS);
  });

  it("narrows to a visible project or one of the reader's teams", async () => {
    const project = await searchAs(fixture.deliveryStaff, { q: "orbit", projectId: COORD_PROJECTS.shared });
    expect(project.items.every((item) => item.project.id === COORD_PROJECTS.shared)).toBe(true);
    expect(project.counts).toEqual({ all: 5, project: 1, task: 1, milestone: 1, update: 1, handover: 1 });

    const dualDesign = await searchAs(fixture.dualStaff, { q: "orbit", teamId: COORD_TEAMS.design });
    expect(new Set(dualDesign.items.map((item) => item.project.id))).toEqual(
      new Set([COORD_PROJECTS.shared, COORD_PROJECTS.designPrivate]),
    );
    const ownerDesign = await searchAs(fixture.owner, { q: "orbit", teamId: COORD_TEAMS.design });
    expect(ownerDesign.counts.all).toBe(dualDesign.counts.all);
  });

  it("judges the project before any text, so the time tells nothing of a hidden record", async () => {
    const scope = { userId: fixture.deliveryStaff.userId, role: "staff", teamIds: [COORD_TEAMS.delivery] } as const;
    const after = { updatedAt: "2026-12-10T09:00:00Z", kind: "task", id: "x" } as const;
    for (const type of ["all", ...SEARCH_ENTITY_KINDS] as const) {
      for (const includeClosed of ["true", "false"]) {
        const query = searchQuerySchema.parse({ q: "orbit", type, includeClosed });
        for (const [statement, arms] of [
          [searchItemsSql(scope, query, { after: null, fetchLimit: 26 }), type === "all" ? SEARCH_ENTITY_KINDS : [type]],
          [searchItemsSql(scope, query, { after, fetchLimit: 26 }), type === "all" ? SEARCH_ENTITY_KINDS : [type]],
          [searchCountsSql(scope, query), SEARCH_ENTITY_KINDS],
        ] as const) {
          const { sql, params } = renderScopedStatement(statement);
          const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
          const plan = results.map(({ detail }) => detail);
          // The visible projects are read once and kept; the arms never go back to `project`.
          expect(plan.filter((detail) => detail === "MATERIALIZE search_project"), plan.join("\n")).toHaveLength(1);
          expect(plan.filter((detail) => /^(?:SCAN|SEARCH) project\b/.test(detail)), plan.join("\n")).toHaveLength(1);
          // A text of another table is matched only beside its visible project, an update only once posted.
          const beside = [...sql.matchAll(/CASE WHEN "(\w+)"\."project_id" = "search_project"\."id"( AND "project_update"\."status" = 'posted')?\s+THEN instr\("(\w+)"\./g)];
          expect(beside.map(([, joined, posted, matched]) => [joined, matched, posted !== undefined])).toEqual(
            arms.filter((kind) => kind !== "project").map((kind) => (kind === "update" ? ["project_update", "project_update", true] : [kind, kind, false])),
          );
          expect(sql.split("instr(").length - 1).toBe(arms.length);
        }
      }
    }
  });
});
