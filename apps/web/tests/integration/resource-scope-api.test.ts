import { DRY_RUN_HEADER, DRY_RUN_QUERY_PARAM, INTEGRATION_REJECTION_REASONS } from "@dotteam/shared/contracts/integrations";
import {
  RESOURCE_SCOPE_LIST_MAX,
  resourceScopeListResponseSchema,
  type ResourceScopeListResponse,
} from "@dotteam/shared/contracts/resource-scope";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { beforeBatch } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationApi,
  removeTeamMembership,
  resetCoordinationRows,
  setMemberStatus,
  setupCoordinationApiFixture,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-205 (AC-14, DEC-028, `KP-R1` to `KP-R4`): `GET /resource-scopes`, the
// scopes the caller reads with what they may do there. The people of a scope
// are in `resource-scope-api-people.test.ts`.

const LIST = "/api/v1/resource-scopes";
const EMPTY = { ok: true, organization: null, teams: [], projects: [], truncated: false };

let fixture: CoordinationApiFixture;
const sql = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupCoordinationApiFixture();
}, 60_000);
beforeEach(resetCoordinationRows);
afterEach(async () => {
  await resetIntegrationTables();
  await sql("DELETE FROM project_team");
  await sql("DELETE FROM team_membership");
  await sql("DELETE FROM project WHERE id LIKE 'extra-%'");
  await sql("DELETE FROM team WHERE id LIKE 'extra-%'");
  await sql("UPDATE project SET owner_user_id = ?, archived_at = NULL, archived_by_user_id = NULL", fixture.owner.userId);
});

async function scopesOf(member: CoordinationApiMember, query = ""): Promise<ResourceScopeListResponse> {
  const response = await coordinationApi(member, `${LIST}${query}`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return resourceScopeListResponseSchema.parse(JSON.parse(text));
}

const NAMES: Readonly<Record<string, string>> = {
  [COORD_TEAMS.delivery]: "Team delivery",
  [COORD_TEAMS.design]: "Team design",
  [COORD_TEAMS.ops]: "Team ops",
  [COORD_PROJECTS.ops]: "Ops Payroll",
  [COORD_PROJECTS.archive]: "Orbit Archive",
  [COORD_PROJECTS.delivery]: "Orbit Delivery Portal",
  [COORD_PROJECTS.designPrivate]: "Orbit Design Secret",
  [COORD_PROJECTS.shared]: "Orbit Shared Launch",
};
/** The item of a seeded team or project; only the Archive project is closed. */
const item = (id: string, canLead: boolean) => ({ id, name: NAMES[id], canLead, acceptsWrites: id !== COORD_PROJECTS.archive });

/** `extra-team-000` and on, or projects, as many as `count`. */
async function insertExtra(table: "team" | "project", count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, index) => `extra-${table}-${String(index).padStart(3, "0")}`);
  await env.DB.batch(
    ids.map((id) =>
      table === "team"
        ? env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(id, id.toUpperCase(), id)
        : env.DB.prepare("INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES (?, ?, ?, ?, ?)").bind(
            id,
            id.toUpperCase(),
            id,
            fixture.owner.userId,
            fixture.owner.userId,
          ),
    ),
  );
  return ids;
}

/** The details of a `422`: these fields have a message; an unknown field has no entry of its own, as in other reads. */
const invalidFields = (fields: readonly string[]) =>
  fields.length === 0 ? {} : { fieldErrors: Object.fromEntries(fields.map((field) => [field, expect.any(Array) as string[]])) };

describe("the scopes of each person (KP-R1)", () => {
  const { delivery, design, ops } = COORD_TEAMS;
  const P = COORD_PROJECTS;
  const PERSONAS: readonly [who: keyof CoordinationApiFixture, leads: boolean, teams: string[], projects: string[]][] = [
    ["owner", true, [delivery, design, ops], [P.ops, P.archive, P.delivery, P.designPrivate, P.shared]],
    ["deliveryDirector", true, [delivery], [P.archive, P.delivery, P.shared]],
    ["designCto", true, [design], [P.designPrivate, P.shared]],
    ["deliveryStaff", false, [delivery], [P.archive, P.delivery, P.shared]],
    ["designStaff", false, [design], [P.designPrivate, P.shared]],
    ["dualStaff", false, [delivery, design], [P.archive, P.delivery, P.designPrivate, P.shared]],
    ["opsStaff", false, [ops], [P.ops]],
  ];

  it.each(PERSONAS)("%s gets exactly theirs, by name", async (who, leads, teams, projects) => {
    expect(await scopesOf(fixture[who])).toEqual({
      ok: true,
      organization: { canLead: leads, acceptsWrites: true },
      teams: teams.map((id) => item(id, leads)),
      projects: projects.map((id) => item(id, leads)),
      truncated: false,
    });
  });

  it("a leader reads a project they are accountable for without leading it, and leads the company without a team", async () => {
    await sql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.deliveryDirector, P.designPrivate);
    const accountable = await scopesOf(fixture.deliveryDirector);
    expect(accountable.projects).toEqual([item(P.archive, true), item(P.delivery, true), item(P.designPrivate, false), item(P.shared, true)]);
    expect(accountable.teams).toEqual([item(delivery, true)]);

    await removeTeamMembership(delivery, COORD_USERS.deliveryDirector);
    expect(await scopesOf(fixture.deliveryDirector)).toEqual({
      ok: true,
      organization: { canLead: true, acceptsWrites: true },
      teams: [],
      projects: [item(P.designPrivate, false)],
      truncated: false,
    });
  });

  it.each([
    ["completed", null],
    ["canceled", null],
    ["completed", "2026-12-20T00:00:00Z"],
  ])("a %s project (archived at %s) stays listed and takes no write, not even from the owner", async (lifecycle, archivedAt) => {
    const archivedBy = archivedAt === null ? null : fixture.owner.userId;
    await sql("UPDATE project SET lifecycle = ?, archived_at = ?, archived_by_user_id = ? WHERE id = ?", lifecycle, archivedAt, archivedBy, P.shared);
    for (const member of [fixture.owner, fixture.deliveryStaff]) {
      const { projects } = await scopesOf(member);
      expect(projects.find(({ id }) => id === P.shared)).toEqual({ ...item(P.shared, member === fixture.owner), acceptsWrites: false });
      expect(projects.find(({ id }) => id === P.delivery)?.acceptsWrites).toBe(true);
    }
  });

  it("orders by the comparison key, not by the letter case", async () => {
    await insertExtra("team", 2);
    await sql("UPDATE team SET name = 'team a' , name_normalized = 'team a' WHERE id = 'extra-team-001'");
    expect((await scopesOf(fixture.owner)).teams.map(({ name }) => name)).toEqual([
      "EXTRA-TEAM-000",
      "team a",
      "Team delivery",
      "Team design",
      "Team ops",
    ]);
  });
});

describe("q and truncated", () => {
  it("the 51st team sets truncated and q finds it; exactly 50 do not", async () => {
    // Three seeded teams come after the extra ones.
    await insertExtra("team", RESOURCE_SCOPE_LIST_MAX - 3);
    const full = await scopesOf(fixture.owner);
    expect([full.teams.length, full.truncated]).toEqual([50, false]);

    await sql("INSERT INTO team (id, name, name_normalized) VALUES ('extra-one-more', 'Aaa', 'aaa')");
    const cut = await scopesOf(fixture.owner);
    expect([cut.teams.length, cut.truncated]).toEqual([50, true]);
    expect(cut.teams.map(({ id }) => id)).not.toContain(COORD_TEAMS.ops);

    const found = await scopesOf(fixture.owner, "?q=%20TEAM%20%20Ops");
    expect(found).toEqual({ ok: true, organization: { canLead: true, acceptsWrites: true }, teams: [item(COORD_TEAMS.ops, true)], projects: [], truncated: false });
  });

  it("the 51st project sets truncated and q finds it", async () => {
    await insertExtra("project", RESOURCE_SCOPE_LIST_MAX - 5);
    expect(await scopesOf(fixture.owner)).toMatchObject({ truncated: false, projects: { length: 50 } });
    await sql(
      "INSERT INTO project (id, name, name_normalized, owner_user_id, created_by_user_id) VALUES ('extra-one-more', 'Aaa', 'aaa', ?, ?)",
      fixture.owner.userId,
      fixture.owner.userId,
    );
    const cut = await scopesOf(fixture.owner);
    expect([cut.projects.length, cut.truncated]).toEqual([50, true]);
    expect(cut.projects.map(({ id }) => id)).not.toContain(COORD_PROJECTS.shared);
    expect((await scopesOf(fixture.owner, "?q=shared")).projects).toEqual([item(COORD_PROJECTS.shared, true)]);
  });

  it("hidden matches count for nothing, and a person in 120 teams needs no more parameters", async () => {
    const ids = await insertExtra("team", 120);
    expect(await scopesOf(fixture.opsStaff)).toMatchObject({ teams: [item(COORD_TEAMS.ops, false)], truncated: false });
    expect(await scopesOf(fixture.opsStaff, "?q=extra")).toMatchObject({ teams: [], projects: [], truncated: false });
    expect(await scopesOf(fixture.opsStaff, "?q=secret")).toMatchObject({ teams: [], projects: [], truncated: false });
    await env.DB.batch(ids.map((id) => env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(id, COORD_USERS.opsStaff)));
    expect((await scopesOf(fixture.opsStaff)).teams.map(({ id }) => id)).toEqual(ids.slice(0, 50));
    expect((await scopesOf(fixture.opsStaff, "?q=team-119")).teams.map(({ id }) => id)).toEqual(["extra-team-119"]);
  });

  it("matches % and _ as plain text", async () => {
    for (const q of ["%25", "_", "o%25s"]) {
      expect(await scopesOf(fixture.owner, `?q=${q}`), q).toMatchObject({ teams: [], projects: [] });
    }
  });
});

describe("teamId", () => {
  const team = (id: string, more = "") => `?teamId=${id}${more}`;

  it("leaves only that team and the projects it takes part in", async () => {
    const { delivery, design } = COORD_TEAMS;
    const P = COORD_PROJECTS;
    expect(await scopesOf(fixture.dualStaff, team(design))).toEqual({
      ...EMPTY,
      teams: [item(design, false)],
      projects: [item(P.designPrivate, false), item(P.shared, false)],
    });
    expect(await scopesOf(fixture.owner, team(delivery))).toEqual({
      ...EMPTY,
      teams: [item(delivery, true)],
      projects: [item(P.archive, true), item(P.delivery, true), item(P.shared, true)],
    });
    expect(await scopesOf(fixture.owner, team(delivery, "&q=shared"))).toEqual({ ...EMPTY, projects: [item(P.shared, true)] });
  });

  it("a leader leads their own team and its projects", async () => {
    const { delivery, design } = COORD_TEAMS;
    const P = COORD_PROJECTS;
    expect(await scopesOf(fixture.deliveryDirector, team(delivery))).toEqual({
      ...EMPTY,
      teams: [item(delivery, true)],
      projects: [item(P.archive, true), item(P.delivery, true), item(P.shared, true)],
    });
    expect(await scopesOf(fixture.designCto, team(design))).toEqual({
      ...EMPTY,
      teams: [item(design, true)],
      projects: [item(P.designPrivate, true), item(P.shared, true)],
    });
  });

  it("the 51st project of the team sets truncated, and q finds it", async () => {
    const { ops } = COORD_TEAMS;
    // Ops Payroll comes after the extra ones.
    const ids = await insertExtra("project", RESOURCE_SCOPE_LIST_MAX);
    const join = (list: string[]) =>
      env.DB.batch(list.map((id) => env.DB.prepare("INSERT INTO project_team (project_id, team_id) VALUES (?, ?)").bind(id, ops)));
    await join(ids.slice(1));
    const full = await scopesOf(fixture.opsStaff, team(ops));
    expect([full.projects.length, full.truncated]).toEqual([50, false]);
    await join(ids.slice(0, 1));
    const cut = await scopesOf(fixture.opsStaff, team(ops));
    expect([cut.projects.map(({ id }) => id), cut.truncated]).toEqual([ids, true]);
    expect(await scopesOf(fixture.opsStaff, team(ops, "&q=payroll"))).toEqual({ ...EMPTY, projects: [item(COORD_PROJECTS.ops, false)] });
  });

  it("a hidden and an absent team give the same two empty lists, also when the hidden one is in a project the caller reads", async () => {
    // Delivery Staff read Shared, in which Design takes part.
    for (const member of [fixture.deliveryStaff, fixture.deliveryDirector]) {
      for (const id of [COORD_TEAMS.design, COORD_TEAMS.ops, "absent-team", COORD_PROJECTS.shared]) {
        expect(await scopesOf(member, team(id)), id).toEqual(EMPTY);
        expect(await scopesOf(member, team(id, "&q=orbit")), id).toEqual(EMPTY);
      }
    }
  });
});

describe("refusals", () => {
  it("answers 422 to a field, a length or an ID it does not take, and writes nothing", async () => {
    const before = await everyRow();
    for (const [query, fields] of [
      ["?limit=10", []],
      ["?cursor=x", []],
      ["?scopeType=team", []],
      [`?q=${"a".repeat(121)}`, ["q"]],
      ["?teamId=", ["teamId"]],
      [`?teamId=${"a".repeat(500)}`, ["teamId"]],
    ] as const) {
      await expectApiError(await coordinationApi(fixture.opsStaff, `${LIST}${query}`), 422, "VALIDATION_FAILED", invalidFields(fields));
    }
    await scopesOf(fixture.opsStaff);
    expect(await everyRow()).toEqual(before);
  });

  it("has no dry run: the flag is refused in the query and in the header", async () => {
    const headers = { Cookie: fixture.opsStaff.cookie };
    for (const [field, response] of [
      [DRY_RUN_QUERY_PARAM, await callWorker(`${LIST}?${DRY_RUN_QUERY_PARAM}=1`, { headers })],
      [DRY_RUN_HEADER, await callWorker(LIST, { headers: { ...headers, [DRY_RUN_HEADER]: "1" } })],
    ] as const) {
      await expectApiError(response, 422, "VALIDATION_FAILED", {
        ...invalidFields([field]),
        reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported,
      });
    }
  });

  it("is closed without a session, to a token and to a suspended or removed member", async () => {
    await expectApiError(await callWorker(LIST), 401, "AUTH_REQUIRED");
    const { token } = await insertPat({ userId: fixture.owner.userId });
    await expectApiError(await patApi(token, LIST), 403, "FORBIDDEN");
    for (const status of ["suspended", "removed"]) {
      await sql("UPDATE member SET status = ? WHERE user_id = ?", status, COORD_USERS.opsStaff);
      await expectApiError(await coordinationApi(fixture.opsStaff, LIST), 403, "FORBIDDEN");
    }
  });

  it("judges the rows of the reading statement, not those of the gate", async () => {
    const headers = { Cookie: fixture.deliveryDirector.cookie };
    const left = beforeBatch(/"target_scope"/, () => removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.deliveryDirector));
    const response = await callWorker(LIST, { headers, workerEnv: { ...env, DB: left.DB } });
    expect(left.fired()).toBe(true);
    expect(await response.json()).toMatchObject({ organization: { canLead: true }, teams: [], projects: [] });

    const gone = beforeBatch(/"target_scope"/, () => setMemberStatus(COORD_USERS.deliveryDirector, "suspended"));
    await expectApiError(await callWorker(LIST, { headers, workerEnv: { ...env, DB: gone.DB } }), 403, "FORBIDDEN");
    expect(gone.fired()).toBe(true);
  });
});
