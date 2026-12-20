import {
  ownerTeamListItemSchema,
  teamListItemSchema,
  teamListResponseSchema,
} from "@dotteam/shared/contracts/teams";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import {
  TEAM_IDS,
  resetTeamRows,
  setupTeamApiFixture,
  teamApi,
  type TeamApiFixture,
} from "../helpers/team-fixture";

// TASK-040 `GET /api/v1/teams`: every active member lists every team with
// `id`, `name`, `memberCount` (active members) and `isMember`; only the
// `owner` row adds `version`. Cursor-paged per TASK-035.

let fixture: TeamApiFixture;

beforeAll(async () => {
  fixture = await setupTeamApiFixture();
});

beforeEach(async () => {
  await resetTeamRows();
});

async function listTeams(member: TeamApiFixture["owner"], query = "") {
  const response = await teamApi(member, `/api/v1/teams${query}`);
  expect(response.status).toBe(200);
  return teamListResponseSchema.parse(await response.json());
}

describe("GET /api/v1/teams", () => {
  it("gives a Staff caller every team without versions, counting active members only", async () => {
    const body = await listTeams(fixture.staff);

    expect(body).toEqual({
      ok: true,
      items: [
        { id: TEAM_IDS.x, name: "Delivery", memberCount: 3, isMember: true },
        { id: TEAM_IDS.y, name: "Engineering", memberCount: 1, isMember: false },
        { id: TEAM_IDS.z, name: "Ops", memberCount: 0, isMember: false },
      ],
      nextCursor: null,
    });
    for (const item of body.items) {
      expect(teamListItemSchema.safeParse(item).success).toBe(true);
    }
  });

  it("gives the owner the version of every team", async () => {
    const body = await listTeams(fixture.owner);

    expect(body.items).toEqual([
      { id: TEAM_IDS.x, name: "Delivery", memberCount: 3, isMember: false, version: 1 },
      { id: TEAM_IDS.y, name: "Engineering", memberCount: 1, isMember: false, version: 1 },
      { id: TEAM_IDS.z, name: "Ops", memberCount: 0, isMember: false, version: 1 },
    ]);
    for (const item of body.items) {
      expect(ownerTeamListItemSchema.safeParse(item).success).toBe(true);
    }
  });

  it("marks the teams a CTO belongs to", async () => {
    const body = await listTeams(fixture.cto);

    expect(body.items.map((item) => [item.id, item.isMember])).toEqual([
      [TEAM_IDS.x, true],
      [TEAM_IDS.y, true],
      [TEAM_IDS.z, false],
    ]);
  });

  it("pages over 60 teams in name order without gaps or duplicates", async () => {
    const extra = Array.from({ length: 60 }, (_, index) => ({
      id: `paged-team-${String(index).padStart(2, "0")}`,
      name: `Paged ${String(59 - index).padStart(2, "0")}`,
    }));
    await env.DB.batch(
      extra.map(({ id, name }) =>
        env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
          id,
          name,
          name.toLowerCase(),
        ),
      ),
    );

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor === null ? "?limit=25" : `?limit=25&cursor=${encodeURIComponent(cursor)}`;
      const body = await listTeams(fixture.director, query);
      seen.push(...body.items.map((item) => item.name));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null);

    const expected = ["Delivery", "Engineering", "Ops", ...extra.map((team) => team.name)].sort((left, right) =>
      left.toLowerCase() < right.toLowerCase() ? -1 : 1,
    );
    expect(pages).toBe(3);
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(63);
  });

  it("refuses another caller's team cursor", async () => {
    await env.DB.batch(
      Array.from({ length: 3 }, (_, index) =>
        env.DB.prepare("INSERT INTO team (id, name, name_normalized) VALUES (?, ?, ?)").bind(
          `cursor-team-${index}`,
          `Cursor ${index}`,
          `cursor ${index}`,
        ),
      ),
    );
    const first = await listTeams(fixture.owner, "?limit=2");
    expect(first.nextCursor).not.toBeNull();

    const response = await teamApi(
      fixture.staff,
      `/api/v1/teams?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );

    await expectApiError(response, 422, "VALIDATION_FAILED", {
      fieldErrors: { cursor: ["Cursor is invalid or does not match this list."] },
    });
  });
});
