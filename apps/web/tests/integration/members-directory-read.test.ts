import {
  invitationListResponseSchema,
  memberDirectoryItemSchema,
  memberDirectoryResponseSchema,
  ownerMemberDirectoryItemSchema,
} from "@dotteam/shared/contracts/members";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expectApiError } from "../helpers/api-envelope";
import { TEST_OWNER } from "../helpers/auth-fixtures";
import {
  TEAM_IDS,
  TEAM_USERS,
  deleteDirectoryMembers,
  insertDirectoryMembers,
  insertInvitation,
  resetTeamRows,
  setupTeamApiFixture,
  teamApi,
  teamMemberEmail,
  teamMemberName,
  type TeamApiFixture,
  type TeamApiMember,
} from "../helpers/team-fixture";

// TASK-040 member directory and invitation list. Active members read id,
// name, role and team ids of active members; only the `owner` also reads
// email, status, version and non-active members. The invitation list is
// `owner`-only and never carries a token or its hash.

let fixture: TeamApiFixture;

beforeAll(async () => {
  fixture = await setupTeamApiFixture();
});

beforeEach(async () => {
  await resetTeamRows();
});

async function listMembers(member: TeamApiMember, query = "") {
  const response = await teamApi(member, `/api/v1/members${query}`);
  expect(response.status).toBe(200);
  const text = await response.text();
  return { text, body: memberDirectoryResponseSchema.parse(JSON.parse(text)) };
}

const ACTIVE_ROWS = [
  { id: TEAM_USERS.cto, role: "cto", teamIds: [TEAM_IDS.x, TEAM_IDS.y] },
  { id: TEAM_USERS.director, role: "director", teamIds: [TEAM_IDS.x] },
  { id: TEAM_USERS.staff, role: "staff", teamIds: [TEAM_IDS.x] },
  { id: TEAM_USERS.unassigned, role: "staff", teamIds: [] },
] as const;

describe("GET /api/v1/members", () => {
  it.each([
    ["Staff", () => fixture.staff],
    ["Director", () => fixture.director],
    ["CTO", () => fixture.cto],
  ])("gives a %s caller active members without email, status or version", async (_label, caller) => {
    const { text, body } = await listMembers(caller());

    expect(body.nextCursor).toBeNull();
    expect(body.items).toEqual([
      { id: fixture.owner.userId, name: TEST_OWNER.name, role: "owner", teamIds: [] },
      ...ACTIVE_ROWS.map((row) => ({ ...row, name: teamMemberName(row.id), teamIds: [...row.teamIds] })),
    ]);
    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(["id", "name", "role", "teamIds"]);
      expect(memberDirectoryItemSchema.safeParse(item).success).toBe(true);
    }
    expect(text).not.toContain("@dotteam.test");
    expect(text).not.toMatch(/"(email|status|version)"/);
    expect(text).not.toContain(TEAM_USERS.suspended);
    expect(text).not.toContain(TEAM_USERS.removed);
  });

  it("gives the owner every member with email, status and version", async () => {
    const { body } = await listMembers(fixture.owner);

    const rows = new Map(body.items.map((item) => [item.id, item]));
    expect(body.items).toHaveLength(7);
    expect(rows.get(TEAM_USERS.suspended)).toEqual({
      id: TEAM_USERS.suspended,
      name: teamMemberName(TEAM_USERS.suspended),
      role: "director",
      teamIds: [TEAM_IDS.x],
      email: teamMemberEmail(TEAM_USERS.suspended),
      status: "suspended",
      version: 1,
    });
    expect(rows.get(TEAM_USERS.removed)).toMatchObject({ status: "removed", teamIds: [] });
    expect(rows.get(fixture.owner.userId)).toMatchObject({ role: "owner", email: TEST_OWNER.email, status: "active" });
    for (const item of body.items) {
      expect(ownerMemberDirectoryItemSchema.safeParse(item).success).toBe(true);
    }
  });

  describe("paging over 60 members", () => {
    const pagedIds = Array.from({ length: 64 }, (_, index) => `paged-member-${String(index).padStart(2, "0")}`);

    beforeAll(async () => {
      await insertDirectoryMembers(
        pagedIds.map((userId, index) => ({
          userId,
          // Repeated names exercise the id tiebreaker across page boundaries.
          name: `Paged ${String(Math.floor(index / 3)).padStart(2, "0")}`,
          role: "staff",
          status: index % 8 === 0 ? "suspended" : "active",
        })),
      );
    });

    afterAll(async () => {
      await deleteDirectoryMembers(pagedIds);
    });

    async function pageThrough(caller: TeamApiMember): Promise<{ ids: string[]; pages: number }> {
      const ids: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = cursor === null ? "?limit=25" : `?limit=25&cursor=${encodeURIComponent(cursor)}`;
        const { body } = await listMembers(caller, query);
        ids.push(...body.items.map((item) => item.id));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor !== null);
      return { ids, pages };
    }

    it("pages the owner over every member without gaps or duplicates", async () => {
      const { ids, pages } = await pageThrough(fixture.owner);

      expect(ids).toHaveLength(71);
      expect(new Set(ids).size).toBe(71);
      expect(pages).toBe(3);
      for (const id of pagedIds) {
        expect(ids).toContain(id);
      }
    });

    it("pages a Staff caller over active members only, in name then id order", async () => {
      const { ids } = await pageThrough(fixture.staff);

      const activePaged = pagedIds.filter((_, index) => index % 8 !== 0);
      expect(ids).toHaveLength(5 + activePaged.length);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.filter((id) => id.startsWith("paged-member-"))).toEqual(activePaged);
      expect(ids).not.toContain(TEAM_USERS.suspended);
    });
  });
});

describe("GET /api/v1/invitations", () => {
  beforeEach(async () => {
    await insertInvitation({
      id: "invite-old",
      email: "old-invitee@dotteam.test",
      role: "staff",
      invitedByUserId: fixture.owner.userId,
      createdAt: "2026-01-01T00:00:00Z",
      expiresAt: "2026-01-08T00:00:00Z",
    });
    await insertInvitation({
      id: "invite-revoked",
      email: "revoked-invitee@dotteam.test",
      role: "cto",
      invitedByUserId: fixture.owner.userId,
      createdAt: "2026-01-02T00:00:00Z",
      expiresAt: "2026-01-09T00:00:00Z",
      status: "revoked",
    });
    await insertInvitation({
      id: "invite-open",
      email: "open-invitee@dotteam.test",
      role: "director",
      invitedByUserId: fixture.owner.userId,
      createdAt: "2026-01-03T00:00:00Z",
      expiresAt: "2999-01-01T00:00:00Z",
    });
  });

  it("lists invitations newest first for the owner, never with a token or hash", async () => {
    const response = await teamApi(fixture.owner, "/api/v1/invitations");
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = invitationListResponseSchema.parse(JSON.parse(text));

    expect(body).toEqual({
      ok: true,
      items: [
        {
          id: "invite-open",
          email: "open-invitee@dotteam.test",
          role: "director",
          status: "pending",
          expiresAt: "2999-01-01T00:00:00Z",
          createdAt: "2026-01-03T00:00:00Z",
        },
        {
          id: "invite-revoked",
          email: "revoked-invitee@dotteam.test",
          role: "cto",
          status: "revoked",
          expiresAt: "2026-01-09T00:00:00Z",
          createdAt: "2026-01-02T00:00:00Z",
        },
        {
          id: "invite-old",
          email: "old-invitee@dotteam.test",
          role: "staff",
          status: "expired",
          expiresAt: "2026-01-08T00:00:00Z",
          createdAt: "2026-01-01T00:00:00Z",
        },
      ],
      nextCursor: null,
    });
    expect(text).not.toMatch(/token/i);
    expect(text).not.toContain("synthetic-token-hash");
  });

  it("pages invitations with a signed cursor", async () => {
    const first = invitationListResponseSchema.parse(
      await (await teamApi(fixture.owner, "/api/v1/invitations?limit=2")).json(),
    );
    expect(first.items.map((item) => item.id)).toEqual(["invite-open", "invite-revoked"]);

    const second = invitationListResponseSchema.parse(
      await (
        await teamApi(fixture.owner, `/api/v1/invitations?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`)
      ).json(),
    );
    expect(second).toMatchObject({ items: [{ id: "invite-old" }], nextCursor: null });
  });

  it.each([
    ["Director", () => fixture.director],
    ["CTO", () => fixture.cto],
    ["Staff", () => fixture.staff],
  ])("answers 403 to a %s without any invitation detail", async (_label, caller) => {
    const response = await teamApi(caller(), "/api/v1/invitations");

    const envelope = await expectApiError(response, 403, "FORBIDDEN");
    expect(JSON.stringify(envelope)).not.toContain("invitee");
  });
});
