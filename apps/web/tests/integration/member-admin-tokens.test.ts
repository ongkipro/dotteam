import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MEMBER_ACCESS_ENDED_REVOKE_REASON } from "../../src/db/guarded-columns";
import { expectApiError } from "../helpers/api-envelope";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  MA_USERS,
  memberAdminApi,
  readMemberRow,
  resetMemberAdminRows,
  setupMemberAdminFixture,
  type MemberAdminFixture,
} from "../helpers/member-admin-fixture";
import { insertPat, patApi, patInsert, readPat, type SeededPat } from "../helpers/pat-fixture";

// TASK-123 tokens and offboarding (AC-02, `B05-L1-05`): suspending or removing
// a member revokes every active token in the same batch, however many there
// are; reinstating revives none; a role change keeps them.

let fixture: MemberAdminFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupMemberAdminFixture();
});

beforeEach(async () => {
  await resetIntegrationTables();
  await resetMemberAdminRows(fixture);
});

const command = (userId: string, action: string, body: unknown, key = `${action}-1`, method: "POST" | "PUT" = "POST") =>
  memberAdminApi(fixture.ownerCookie, `/api/v1/members/${userId}/${action}`, { method, body, idempotencyKey: key });

async function insertMany(userId: string, total: number): Promise<SeededPat[]> {
  const seeds = await Promise.all(Array.from({ length: total }, () => patInsert({ userId })));
  await env.DB.batch(seeds.map((seed) => seed.statement));
  return seeds.map((seed) => seed.pat);
}

async function tokenRows(userId: string) {
  const { results } = await env.DB.prepare(
    `SELECT status, version, revoked_by_user_id, revoke_reason, last_mutation_id, revoked_at = updated_at AS stamped, COUNT(*) AS total
     FROM personal_access_token WHERE user_id = ? GROUP BY 1, 2, 3, 4, 5, 6`,
  )
    .bind(userId)
    .all();
  return results;
}

describe.each([
  ["suspend", { reason: "Lost laptop", expectedVersion: 1 }],
  ["remove", { reason: "Left the company", expectedVersion: 1, transfers: [] }],
])("%s with 65 active tokens", (action, body) => {
  it("revokes all of them with the member's own mutation, and the next request is 401", async () => {
    const tokens = await insertMany(MA_USERS.staff, 65);
    const bystander = await insertPat({ userId: MA_USERS.bystander });
    const probe = tokens[64]?.token ?? "";
    expect((await patApi(probe, "/api/v1/me")).status).toBe(200);

    const response = await command(MA_USERS.staff, action, body);

    expect(response.status).toBe(200);
    const { mutationId } = (await response.json()) as { mutationId: string };
    expect(await tokenRows(MA_USERS.staff)).toEqual([
      {
        status: "revoked",
        version: 2,
        revoked_by_user_id: fixture.ownerUserId,
        revoke_reason: MEMBER_ACCESS_ENDED_REVOKE_REASON,
        last_mutation_id: mutationId,
        stamped: 1,
        total: 65,
      },
    ]);
    await expectApiError(await patApi(probe, "/api/v1/me"), 401, "AUTH_REQUIRED");
    expect((await readPat(bystander.id)).status).toBe("active");
    expect((await patApi(bystander.token, "/api/v1/me")).status).toBe(200);
  });

  it("revokes none when the command is refused", async () => {
    const pat = await insertPat({ userId: MA_USERS.staff });
    await expectApiError(await command(MA_USERS.staff, action, { ...body, expectedVersion: 7 }), 409, "VERSION_CONFLICT");
    expect((await readPat(pat.id)).status).toBe("active");
    expect(await readMemberRow(MA_USERS.staff)).toMatchObject({ status: "active", version: 1 });
  });
});

describe("tokens after offboarding", () => {
  it("stay revoked when the member is reinstated", async () => {
    const pat = await insertPat({ userId: MA_USERS.staff });
    expect((await command(MA_USERS.staff, "suspend", { reason: "Leave", expectedVersion: 1 })).status).toBe(200);
    const revoked = await readPat(pat.id);
    expect((await command(MA_USERS.staff, "reinstate", { expectedVersion: 2 })).status).toBe(200);
    expect(await readPat(pat.id)).toEqual(revoked);
    await expectApiError(await patApi(pat.token, "/api/v1/me"), 401, "AUTH_REQUIRED");
  });

  it("survive a role change, whose new role counts at once", async () => {
    const pat = await insertPat({ userId: MA_USERS.staff });
    const before = await readPat(pat.id);
    expect((await command(MA_USERS.staff, "role", { role: "cto", expectedVersion: 1 }, "role-1", "PUT")).status).toBe(200);
    expect(await readPat(pat.id)).toEqual(before);
    const me = (await (await patApi(pat.token, "/api/v1/me")).json()) as { membership: { role: string } };
    expect(me.membership.role).toBe("cto");
  });
});
