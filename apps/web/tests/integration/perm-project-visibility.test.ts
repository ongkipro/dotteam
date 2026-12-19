import { env } from "cloudflare:workers";
import { desc } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { project } from "../../src/db/schema";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import { projectVisibility } from "../../src/lib/permissions/project-visibility";
import { resetDomainTables } from "../helpers/db-domain-reset";
import {
  PERM_ABSENT_PROJECT_ID,
  PERM_PROJECTS,
  PERM_TEAMS,
  PERM_USERS,
  countVisibleProjects,
  findVisibleProject,
  listVisibleProjectIds,
  permDb,
  pickVisibleProjects,
  seedPermFixture,
} from "../helpers/perm-fixture";

const { p, q, r } = PERM_PROJECTS;

beforeEach(async () => {
  await resetDomainTables();
  await seedPermFixture();
});

async function scopeOf(userId: string): Promise<ActorScope | null> {
  return loadActorScope(permDb(), userId);
}

describe("loadActorScope", () => {
  it("reads role and sorted team ids of an active member", async () => {
    expect(await scopeOf(PERM_USERS.owner)).toEqual({
      userId: PERM_USERS.owner,
      role: "owner",
      teamIds: [],
    });
    expect(await scopeOf(PERM_USERS.a)).toEqual({
      userId: PERM_USERS.a,
      role: "cto",
      teamIds: [PERM_TEAMS.x],
    });
    expect(await scopeOf(PERM_USERS.c)).toEqual({
      userId: PERM_USERS.c,
      role: "staff",
      teamIds: [PERM_TEAMS.z],
    });
  });

  it("gives a suspended, removed or unknown user no scope", async () => {
    expect(await scopeOf(PERM_USERS.e)).toBeNull();
    await env.DB.prepare("UPDATE member SET status = 'removed' WHERE user_id = ?")
      .bind(PERM_USERS.s)
      .run();
    expect(await scopeOf(PERM_USERS.s)).toBeNull();
    expect(await scopeOf("perm-user-unknown")).toBeNull();
  });

  it("re-reads D1 on every call, so role, status and team changes apply on the next request", async () => {
    expect((await scopeOf(PERM_USERS.a))?.teamIds).toEqual([PERM_TEAMS.x]);
    expect(await listVisibleProjectIds(await scopeOf(PERM_USERS.a))).toEqual([p, q]);

    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)")
      .bind(PERM_TEAMS.y, PERM_USERS.a)
      .run();
    expect((await scopeOf(PERM_USERS.a))?.teamIds).toEqual([PERM_TEAMS.x, PERM_TEAMS.y]);
    expect(await listVisibleProjectIds(await scopeOf(PERM_USERS.a))).toEqual([p, q, r]);

    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(PERM_USERS.a)
      .run();
    expect(await scopeOf(PERM_USERS.a)).toBeNull();
    expect(await listVisibleProjectIds(await scopeOf(PERM_USERS.a))).toEqual([]);

    await env.DB.prepare("UPDATE member SET status = 'active', role = 'staff' WHERE user_id = ?")
      .bind(PERM_USERS.a)
      .run();
    expect((await scopeOf(PERM_USERS.a))?.role).toBe("staff");
  });
});

describe("projectVisibility", () => {
  const cases: [name: keyof typeof PERM_USERS, visible: string[]][] = [
    ["owner", [p, q, r]],
    ["a", [p, q]],
    ["b", [p, r]],
    ["d", [p, q, r]],
    ["s", [p, q]],
    ["c", []],
    ["e", []],
  ];

  it.each(cases)("%s sees exactly the expected projects in list, count and picker", async (name, visible) => {
    const scope = await scopeOf(PERM_USERS[name]);
    expect(await listVisibleProjectIds(scope)).toEqual(visible);
    expect(await countVisibleProjects(scope)).toBe(visible.length);
    expect((await pickVisibleProjects(scope)).map((row) => row.id)).toEqual(visible);
  });

  it.each(cases)("%s reads detail only for visible projects", async (name, visible) => {
    const scope = await scopeOf(PERM_USERS[name]);
    for (const projectId of [p, q, r]) {
      const row = await findVisibleProject(scope, projectId);
      expect(row?.id ?? null).toBe(visible.includes(projectId) ? projectId : null);
    }
  });

  it("covers the fixture contract: B cannot see Q, D sees R only through ownership", async () => {
    const b = await scopeOf(PERM_USERS.b);
    expect(await findVisibleProject(b, q)).toBeNull();

    const d = await scopeOf(PERM_USERS.d);
    expect(d?.teamIds).not.toContain(PERM_TEAMS.y);
    expect(await findVisibleProject(d, r)).toEqual({ id: r, ownerUserId: PERM_USERS.d });
  });

  it("returns the same empty result for a hidden project and an absent one", async () => {
    const c = await scopeOf(PERM_USERS.c);
    const hidden = await findVisibleProject(c, p);
    const absent = await findVisibleProject(c, PERM_ABSENT_PROJECT_ID);
    expect(hidden).toBeNull();
    expect(absent).toStrictEqual(hidden);

    const a = await scopeOf(PERM_USERS.a);
    expect(await findVisibleProject(a, r)).toStrictEqual(
      await findVisibleProject(a, PERM_ABSENT_PROJECT_ID),
    );
  });

  it("binds a constant parameter count whatever the actor's number of teams", async () => {
    const compile = (scope: ActorScope | null) =>
      permDb()
        .select({ id: project.id })
        .from(project)
        .where(projectVisibility(scope))
        .orderBy(desc(project.updatedAt))
        .toSQL();
    const scopes: ActorScope[] = [
      { userId: PERM_USERS.c, role: "staff", teamIds: [] },
      { userId: PERM_USERS.c, role: "staff", teamIds: [PERM_TEAMS.z] },
      { userId: PERM_USERS.c, role: "director", teamIds: Object.values(PERM_TEAMS) },
      {
        userId: PERM_USERS.c,
        role: "cto",
        teamIds: Array.from({ length: 150 }, (_, index) => `perm-team-${index}`),
      },
    ];
    const compiled = scopes.map(compile);
    for (const query of compiled) {
      expect(query.params).toEqual([PERM_USERS.c, PERM_USERS.c]);
      expect(query.sql).toBe(compiled[0]?.sql);
      expect(query.sql).toContain('"team_membership"');
      expect(query.sql).not.toMatch(/\bIN\s*\(/i);
    }
    expect(compile({ userId: PERM_USERS.owner, role: "owner", teamIds: [] }).params).toEqual([]);
    expect(compile(null).params).toEqual([]);
  });

  it("matches nothing without a scope even on a populated table", async () => {
    expect(await listVisibleProjectIds(null)).toEqual([]);
    expect(await countVisibleProjects(null)).toBe(0);
    expect(await pickVisibleProjects(null)).toEqual([]);
    expect(await findVisibleProject(null, p)).toBeNull();
  });
});
