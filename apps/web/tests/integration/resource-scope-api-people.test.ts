import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { DRY_RUN_HEADER, DRY_RUN_QUERY_PARAM, INTEGRATION_REJECTION_REASONS } from "@dotteam/shared/contracts/integrations";
import { resourceScopePeopleResponseSchema, type ResourceScopePeopleResponse } from "@dotteam/shared/contracts/resource-scope";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { TEST_OWNER } from "../helpers/auth-fixtures";
import { neutral404 } from "../helpers/conversation-fixture";
import { beforeBatch } from "../helpers/conversation-race";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  coordinationApi,
  coordinationMemberName,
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

// TASK-205 (AC-14, AC-01, `KP-R1` to `KP-R4`): `GET /resource-scopes/people`,
// the active readers of one scope. The scope is the record of the request, so
// a hidden and an absent one are the same `404`.

const PEOPLE = "/api/v1/resource-scopes/people";
const U = COORD_USERS;
const ORGANIZATION = "scopeType=organization";
const teamScope = (id: string) => `scopeType=team&teamId=${id}`;
const projectScope = (id: string) => `scopeType=project&projectId=${id}`;

let fixture: CoordinationApiFixture;
const sql = (text: string, ...values: unknown[]) =>
  env.DB.prepare(text)
    .bind(...values)
    .run();
const rename = (userId: string, name: string) => sql(`UPDATE "user" SET name = ? WHERE id = ?`, name, userId);

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupCoordinationApiFixture();
}, 60_000);
beforeEach(resetCoordinationRows);
afterEach(async () => {
  await resetIntegrationTables();
  await sql("UPDATE project SET owner_user_id = ?", fixture.owner.userId);
  for (const userId of Object.values(U)) await rename(userId, coordinationMemberName(userId));
});

const people = (member: CoordinationApiMember, query: string) => coordinationApi(member, `${PEOPLE}?${query}`);

async function peopleOf(member: CoordinationApiMember, query: string): Promise<ResourceScopePeopleResponse> {
  const response = await people(member, query);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  expect(text).not.toMatch(/@|email/i);
  return resourceScopePeopleResponseSchema.parse(JSON.parse(text));
}
const idsOf = async (member: CoordinationApiMember, query: string) => (await peopleOf(member, query)).items.map(({ id }) => id);

/** Every page of `query` with `limit` people each. */
async function pagesOf(member: CoordinationApiMember, query: string, limit: number): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const page: ResourceScopePeopleResponse = await peopleOf(member, `${query}&limit=${limit}${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
    pages.push(page.items.map(({ id }) => id));
    cursor = page.nextCursor;
  } while (cursor !== null && pages.length < 10);
  return pages;
}

/** The cursor after the first person of `query`. */
async function cursorOf(member: CoordinationApiMember, query: string): Promise<string> {
  const { nextCursor } = await peopleOf(member, `${query}&limit=1`);
  if (nextCursor === null) throw new Error(`${query} has one page`);
  return encodeURIComponent(nextCursor);
}

/** A neutral `404` with its headers, without the request ID. */
async function refusalOf(response: Response) {
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== "x-request-id"));
  return { headers, body: await neutral404(response) };
}

/** The details of a `422`: these fields have a message; an unknown field has no entry of its own, as in other reads. */
const invalidFields = (fields: readonly string[]) =>
  fields.length === 0 ? {} : { fieldErrors: Object.fromEntries(fields.map((field) => [field, expect.any(Array) as string[]])) };

describe("the people of a scope (KP-R1)", () => {
  it("are its active readers with ID, name and role, by name", async () => {
    // Capital "O" sorts before the "c" of the members' names.
    const person = (id: string, role: string) => ({ id, name: coordinationMemberName(id), role });
    const owner = { id: fixture.owner.userId, name: TEST_OWNER.name, role: "owner" };
    const delivery = [owner, person(U.deliveryDirector, "director"), person(U.deliveryStaff, "staff")];
    const design = [person(U.designCto, "cto"), person(U.designStaff, "staff")];
    const dual = person(U.dualStaff, "staff");
    const answers: [query: string, items: object[]][] = [
      [teamScope(COORD_TEAMS.delivery), [...delivery, dual]],
      [teamScope(COORD_TEAMS.design), [owner, ...design, dual]],
      [projectScope(COORD_PROJECTS.delivery), [...delivery, dual]],
      // A closed project is still read; a person in both teams of Shared stands there once.
      [projectScope(COORD_PROJECTS.archive), [...delivery, dual]],
      [projectScope(COORD_PROJECTS.shared), [...delivery, ...design, dual]],
      [ORGANIZATION, [...delivery, ...design, dual, person(U.opsStaff, "staff")]],
    ];
    for (const [query, items] of answers) {
      expect(await peopleOf(fixture.dualStaff, query), query).toEqual({ ok: true, items, nextCursor: null });
    }
  });

  it("include the accountable owner of a project, who is in none of its teams", async () => {
    await sql("UPDATE project SET owner_user_id = ? WHERE id = ?", U.opsStaff, COORD_PROJECTS.delivery);
    expect(await idsOf(fixture.opsStaff, projectScope(COORD_PROJECTS.delivery))).toEqual([
      fixture.owner.userId,
      U.deliveryDirector,
      U.deliveryStaff,
      U.dualStaff,
      U.opsStaff,
    ]);
    // Reading the project does not open its team.
    await neutral404(await people(fixture.opsStaff, teamScope(COORD_TEAMS.delivery)));
  });

  it("are listed to the owner, who is in no team and need not be accountable", async () => {
    await sql("UPDATE project SET owner_user_id = ? WHERE id = ?", U.deliveryDirector, COORD_PROJECTS.ops);
    const { owner } = fixture;
    expect(await idsOf(owner, teamScope(COORD_TEAMS.ops))).toEqual([owner.userId, U.opsStaff]);
    expect(await idsOf(owner, projectScope(COORD_PROJECTS.ops))).toEqual([owner.userId, U.deliveryDirector, U.opsStaff]);
    expect(await idsOf(owner, ORGANIZATION)).toHaveLength(7);
  });

  it.each(["suspended", "removed"])("leave out a %s accountable owner, who stays named on the project", async (status) => {
    await sql("UPDATE project SET owner_user_id = ? WHERE id = ?", U.opsStaff, COORD_PROJECTS.delivery);
    const query = projectScope(COORD_PROJECTS.delivery);
    expect(await idsOf(fixture.dualStaff, query)).toContain(U.opsStaff);
    await sql("UPDATE member SET status = ? WHERE user_id = ?", status, U.opsStaff);
    expect(await idsOf(fixture.dualStaff, query)).toEqual([fixture.owner.userId, U.deliveryDirector, U.deliveryStaff, U.dualStaff]);
  });

  it.each(["suspended", "removed"])("leave out a %s member at the next request, everywhere", async (status) => {
    await sql("UPDATE member SET status = ? WHERE user_id = ?", status, U.deliveryStaff);
    for (const query of [teamScope(COORD_TEAMS.delivery), projectScope(COORD_PROJECTS.shared), ORGANIZATION, `${ORGANIZATION}&q=delivery-staff`]) {
      const ids = await idsOf(fixture.dualStaff, query);
      expect(ids, query).not.toContain(U.deliveryStaff);
      expect(ids.length, query).toBe(query.includes("&q=") ? 0 : { team: 3, project: 5, organization: 6 }[query.slice(10).split("&")[0]!]);
    }
  });
});

describe("q and pages", () => {
  it("pages through people of the same name without a gap or a repeat, with and without q", async () => {
    for (const userId of [U.deliveryStaff, U.designCto, U.designStaff]) await rename(userId, "Synthetic twin");
    const twins = [U.deliveryStaff, U.designCto, U.designStaff];
    const all = [fixture.owner.userId, U.deliveryDirector, U.dualStaff, U.opsStaff, ...twins];
    expect(await pagesOf(fixture.opsStaff, ORGANIZATION, 2)).toEqual([all.slice(0, 2), all.slice(2, 4), all.slice(4, 6), all.slice(6)]);
    expect(await pagesOf(fixture.opsStaff, `${ORGANIZATION}&q=twin`, 2)).toEqual([twins.slice(0, 2), twins.slice(2)]);
    expect(await pagesOf(fixture.opsStaff, `${ORGANIZATION}&q=TWIN`, 1)).toEqual(twins.map((id) => [id]));
  });

  it("keeps people outside the scope and inactive ones out of every page after a cursor", async () => {
    // Everybody has the name of the last person of each page, so only the scope rule tells them apart.
    for (const userId of Object.values(U)) await rename(userId, TEST_OWNER.name);
    await sql("UPDATE member SET status = 'suspended' WHERE user_id = ?", U.deliveryStaff);
    const { owner, dualStaff } = fixture;
    for (const [query, ids] of [
      [teamScope(COORD_TEAMS.delivery), [owner.userId, U.deliveryDirector, U.dualStaff]],
      [projectScope(COORD_PROJECTS.shared), [owner.userId, U.deliveryDirector, U.designCto, U.designStaff, U.dualStaff]],
    ] as const) {
      const pages = [...ids].sort().map((id) => [id]);
      expect(await pagesOf(dualStaff, query, 1), query).toEqual(pages);
      expect(await pagesOf(dualStaff, `${query}&q=synthetic`, 1), query).toEqual(pages);
    }
  });

  it("matches the normalized name: any case, accents and doubled spaces, and no wildcard", async () => {
    await rename(U.designCto, "Zoë  ÉCLAIR");
    for (const q of ["éclair", "ZOË é", "zoë   éclair"]) {
      expect(await idsOf(fixture.opsStaff, `${ORGANIZATION}&q=${encodeURIComponent(q)}`), q).toEqual([U.designCto]);
    }
    for (const q of ["%25", "_", U.designStaff.toUpperCase() + "x"]) {
      expect(await idsOf(fixture.opsStaff, `${ORGANIZATION}&q=${q}`), q).toEqual([]);
    }
  });

  it("a match outside the scope is not found", async () => {
    expect(await idsOf(fixture.deliveryStaff, `${teamScope(COORD_TEAMS.delivery)}&q=design`)).toEqual([]);
    expect(await idsOf(fixture.deliveryStaff, `${projectScope(COORD_PROJECTS.shared)}&q=design`)).toEqual([U.designCto, U.designStaff]);
  });
});

describe("a hidden and an absent scope", () => {
  it("are the same 404 in body and headers, whatever else the request asks", async () => {
    const absent = await refusalOf(await people(fixture.opsStaff, teamScope("absent-team")));
    for (const more of ["", "&q=synthetic", "&limit=1"]) {
      for (const query of [
        teamScope(COORD_TEAMS.delivery),
        projectScope(COORD_PROJECTS.shared),
        projectScope(COORD_PROJECTS.archive),
        projectScope("absent-project"),
        // The ID of the other kind of scope, also one the caller reads.
        projectScope(COORD_TEAMS.ops),
        teamScope(COORD_PROJECTS.ops),
      ]) {
        expect(await refusalOf(await people(fixture.opsStaff, query + more)), query + more).toEqual(absent);
      }
    }
    expect(await refusalOf(await people(fixture.deliveryDirector, teamScope(COORD_TEAMS.design)))).toEqual(absent);
    // A leader is no exception, for a team or a project.
    for (const [leader, hidden] of [
      [fixture.deliveryDirector, projectScope(COORD_PROJECTS.designPrivate)],
      [fixture.deliveryDirector, projectScope(COORD_PROJECTS.ops)],
      [fixture.designCto, projectScope(COORD_PROJECTS.delivery)],
      [fixture.designCto, teamScope(COORD_TEAMS.delivery)],
    ] as const) {
      expect(await refusalOf(await people(leader, hidden)), hidden).toEqual(absent);
    }
  });

  it("stay the same 404 with a cursor made before leaving the team", async () => {
    const queries = [teamScope(COORD_TEAMS.delivery), projectScope(COORD_PROJECTS.shared)];
    const cursors = await Promise.all(queries.map((query) => cursorOf(fixture.deliveryStaff, query)));
    for (const [index, query] of queries.entries()) {
      expect((await people(fixture.deliveryStaff, `${query}&cursor=${cursors[index]}`)).status).toBe(200);
    }
    await removeTeamMembership(COORD_TEAMS.delivery, U.deliveryStaff);
    const absent = await refusalOf(await people(fixture.deliveryStaff, teamScope("absent-team")));
    for (const [index, query] of queries.entries()) {
      expect(await refusalOf(await people(fixture.deliveryStaff, `${query}&cursor=${cursors[index]}`)), query).toEqual(absent);
    }
  });

  it("are judged by the rows of the reading statement, not those of the gate", async () => {
    const headers = { Cookie: fixture.deliveryStaff.cookie };
    const { DB, fired } = beforeBatch(/"target_scope"/, () => removeTeamMembership(COORD_TEAMS.delivery, U.deliveryStaff));
    await neutral404(await callWorker(`${PEOPLE}?${teamScope(COORD_TEAMS.delivery)}`, { headers, workerEnv: { ...env, DB } }));
    expect(fired()).toBe(true);
  });

  it.each(["suspended", "removed"])("are the answer to somebody %s between the gate and the read, for every scope", async (status) => {
    const headers = { Cookie: fixture.opsStaff.cookie };
    for (const query of [ORGANIZATION, teamScope(COORD_TEAMS.ops), projectScope(COORD_PROJECTS.ops)]) {
      await setMemberStatus(U.opsStaff, "active");
      const { DB, fired } = beforeBatch(/"target_scope"/, () => sql("UPDATE member SET status = ? WHERE user_id = ?", status, U.opsStaff));
      await neutral404(await callWorker(`${PEOPLE}?${query}`, { headers, workerEnv: { ...env, DB } }));
      expect(fired(), query).toBe(true);
    }
  });
});

describe("refusals", () => {
  it("answers 422 to the shape before it looks at the scope, and writes nothing", async () => {
    const before = await everyRow();
    const { delivery, ops } = COORD_TEAMS;
    for (const [query, fields] of [
      ["", ["scopeType"]],
      ["scopeType=division", ["scopeType"]],
      ["scopeType=team", ["teamId"]],
      ["scopeType=project", ["projectId"]],
      [`scopeType=project&teamId=${ops}`, ["teamId", "projectId"]],
      [`${ORGANIZATION}&teamId=${ops}`, ["teamId"]],
      [`${teamScope(ops)}&projectId=${COORD_PROJECTS.ops}`, ["projectId"]],
      [`${teamScope(ops)}&role=staff`, []],
      [`${teamScope(ops)}&q=${"a".repeat(121)}`, ["q"]],
      ...[ops, delivery, "absent-team"].flatMap((id) => [
        [`${teamScope(id)}&limit=0`, ["limit"]] as const,
        [`${teamScope(id)}&limit=101`, ["limit"]] as const,
        [`${teamScope(id)}&cursor=broken`, ["cursor"]] as const,
      ]),
    ] as const) {
      await expectApiError(await people(fixture.opsStaff, query), 422, "VALIDATION_FAILED", invalidFields(fields));
    }
    await peopleOf(fixture.opsStaff, ORGANIZATION);
    await neutral404(await people(fixture.opsStaff, teamScope(delivery)));
    expect(await everyRow()).toEqual(before);
  });

  it("takes a cursor only from the same person for the same scope and q", async () => {
    const cursor = await cursorOf(fixture.dualStaff, teamScope(COORD_TEAMS.delivery));
    for (const [member, query] of [
      [fixture.deliveryStaff, teamScope(COORD_TEAMS.delivery)],
      [fixture.dualStaff, teamScope(COORD_TEAMS.design)],
      [fixture.dualStaff, projectScope(COORD_PROJECTS.delivery)],
      [fixture.dualStaff, ORGANIZATION],
      // Hidden and absent scopes too: the cursor is judged before the scope.
      [fixture.dualStaff, teamScope(COORD_TEAMS.ops)],
      [fixture.dualStaff, projectScope(COORD_PROJECTS.ops)],
      [fixture.dualStaff, teamScope("absent-team")],
      [fixture.dualStaff, projectScope("absent-project")],
      [fixture.opsStaff, teamScope(COORD_TEAMS.delivery)],
      [fixture.dualStaff, `${teamScope(COORD_TEAMS.delivery)}&q=synthetic`],
    ] as const) {
      await expectApiError(await people(member, `${query}&cursor=${cursor}`), 422, "VALIDATION_FAILED", {
        fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
      });
    }
  });

  it("has no dry run: the flag is refused in the query and in the header", async () => {
    const headers = { Cookie: fixture.opsStaff.cookie };
    for (const [field, response] of [
      [DRY_RUN_QUERY_PARAM, await callWorker(`${PEOPLE}?${ORGANIZATION}&${DRY_RUN_QUERY_PARAM}=1`, { headers })],
      [DRY_RUN_HEADER, await callWorker(`${PEOPLE}?${ORGANIZATION}`, { headers: { ...headers, [DRY_RUN_HEADER]: "1" } })],
    ] as const) {
      await expectApiError(response, 422, "VALIDATION_FAILED", {
        ...invalidFields([field]),
        reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported,
      });
    }
  });

  it("is closed without a session, to a token and to a suspended or removed member", async () => {
    const path = `${PEOPLE}?${ORGANIZATION}`;
    await expectApiError(await callWorker(path), 401, "AUTH_REQUIRED");
    const { token } = await insertPat({ userId: fixture.owner.userId });
    await expectApiError(await patApi(token, path), 403, "FORBIDDEN");
    for (const status of ["suspended", "removed"]) {
      await sql("UPDATE member SET status = ? WHERE user_id = ?", status, U.opsStaff);
      await expectApiError(await people(fixture.opsStaff, ORGANIZATION), 403, "FORBIDDEN");
    }
  });
});
