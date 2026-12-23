import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { loadActorScope, type ActorScope } from "../../src/lib/permissions/actor-scope";
import {
  authorizeProjectCreation,
  authorizeRequiresOwnerApproval,
  authorizeTeamAttachment,
  checkAccountableOwnerEligibility,
  clientJourneyRights,
  type ClientJourneyProjectState,
} from "../../src/lib/permissions/project-authority";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { PERM_TEAMS, PERM_USERS, permDb, seedPermFixture } from "../helpers/perm-fixture";

const { x, y, z } = PERM_TEAMS;

beforeEach(async () => {
  await resetDomainTables();
  await seedPermFixture();
});

async function activeScope(userId: string): Promise<ActorScope> {
  const scope = await loadActorScope(permDb(), userId);
  if (scope === null) {
    throw new Error(`fixture user ${userId} has no scope`);
  }
  return scope;
}

describe("authorizeProjectCreation", () => {
  it("allows owner, Director and CTO", async () => {
    for (const userId of [PERM_USERS.owner, PERM_USERS.d, PERM_USERS.a]) {
      expect(authorizeProjectCreation(await activeScope(userId)).ok).toBe(true);
    }
  });

  it("refuses Staff with FORBIDDEN", async () => {
    for (const userId of [PERM_USERS.s, PERM_USERS.c]) {
      const result = authorizeProjectCreation(await activeScope(userId));
      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
  });
});

describe("authorizeTeamAttachment", () => {
  it("lets owner attach any team", async () => {
    expect(authorizeTeamAttachment(await activeScope(PERM_USERS.owner), [x, y, z])).toEqual({
      ok: true,
      value: [x, y, z],
    });
  });

  it("lets Director and CTO attach only their own teams", async () => {
    const d = await activeScope(PERM_USERS.d);
    const a = await activeScope(PERM_USERS.a);
    expect(authorizeTeamAttachment(d, [x]).ok).toBe(true);
    expect(authorizeTeamAttachment(a, [x]).ok).toBe(true);
    expect(authorizeTeamAttachment(await activeScope(PERM_USERS.b), [y]).ok).toBe(true);

    for (const teamIds of [[y], [x, y], [z], ["perm-team-unknown"]]) {
      expect(authorizeTeamAttachment(d, teamIds)).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
      expect(authorizeTeamAttachment(a, teamIds)).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }
  });

  it("refuses Staff even for their own team", async () => {
    expect(authorizeTeamAttachment(await activeScope(PERM_USERS.s), [x])).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
  });
});

describe("authorizeRequiresOwnerApproval", () => {
  it("lets only owner set the flag on create", async () => {
    expect(authorizeRequiresOwnerApproval(await activeScope(PERM_USERS.owner), true, false)).toEqual({
      ok: true,
      value: true,
    });
    for (const userId of [PERM_USERS.d, PERM_USERS.a, PERM_USERS.s]) {
      expect(authorizeRequiresOwnerApproval(await activeScope(userId), true, false)).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }
  });

  it("lets only owner clear the flag", async () => {
    expect(authorizeRequiresOwnerApproval(await activeScope(PERM_USERS.owner), false, true).ok).toBe(
      true,
    );
    for (const userId of [PERM_USERS.d, PERM_USERS.a]) {
      expect(authorizeRequiresOwnerApproval(await activeScope(userId), false, true)).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }
  });

  it("accepts an unchanged value from any creator", async () => {
    for (const userId of [PERM_USERS.owner, PERM_USERS.d, PERM_USERS.a]) {
      const scope = await activeScope(userId);
      expect(authorizeRequiresOwnerApproval(scope, false, false)).toEqual({ ok: true, value: false });
      expect(authorizeRequiresOwnerApproval(scope, true, true)).toEqual({ ok: true, value: true });
    }
  });
});

describe("checkAccountableOwnerEligibility", () => {
  async function eligibility(userId: string, teamIds: string[]) {
    return checkAccountableOwnerEligibility(await loadActorScope(permDb(), userId), teamIds);
  }

  it("accepts owner on any project and an active Director/CTO in a participating team", async () => {
    expect((await eligibility(PERM_USERS.owner, [z])).ok).toBe(true);
    expect((await eligibility(PERM_USERS.d, [x])).ok).toBe(true);
    expect((await eligibility(PERM_USERS.a, [x, y])).ok).toBe(true);
    expect((await eligibility(PERM_USERS.b, [x, y])).ok).toBe(true);
  });

  it("refuses an ineligible owner with VALIDATION_FAILED", async () => {
    const refused = { ok: false, error: { code: "VALIDATION_FAILED" } };
    // Staff in a participating team.
    expect(await eligibility(PERM_USERS.s, [x])).toMatchObject(refused);
    // Director outside every participating team.
    expect(await eligibility(PERM_USERS.d, [y])).toMatchObject(refused);
    expect(await eligibility(PERM_USERS.b, [x])).toMatchObject(refused);
    // Suspended Director in a participating team.
    expect(await eligibility(PERM_USERS.e, [x])).toMatchObject(refused);
    // Unknown user.
    expect(await eligibility("perm-user-unknown", [x])).toMatchObject(refused);
  });

  it("re-reads the candidate: a suspension makes a Director ineligible on the next load", async () => {
    expect((await eligibility(PERM_USERS.d, [x])).ok).toBe(true);
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(PERM_USERS.d)
      .run();
    expect(await eligibility(PERM_USERS.d, [x])).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });
});

describe("clientJourneyRights (TASK-096, B04-L2-01)", () => {
  const OPEN: ClientJourneyProjectState = { lifecycle: "active", requiresOwnerApproval: false, archivedAt: null };
  const STRATEGIC: ClientJourneyProjectState = { ...OPEN, requiresOwnerApproval: true };
  const COMPLETED: ClientJourneyProjectState = { ...OPEN, lifecycle: "completed" };
  const ARCHIVED: ClientJourneyProjectState = { ...COMPLETED, archivedAt: "2026-12-21T03:00:00Z" };
  const NONE = { view: false, editDraft: false, publish: false, manageLinks: false, archive: false, unarchive: false };

  it("gives Staff every flag false on every project state", async () => {
    for (const userId of [PERM_USERS.s, PERM_USERS.c]) {
      const scope = await activeScope(userId);
      for (const state of [OPEN, STRATEGIC, COMPLETED, ARCHIVED]) {
        expect(clientJourneyRights(scope, state)).toEqual(NONE);
      }
    }
  });

  it("lets owner, Director and CTO view, edit, publish and manage links on an open project", async () => {
    for (const userId of [PERM_USERS.owner, PERM_USERS.d, PERM_USERS.a]) {
      expect(clientJourneyRights(await activeScope(userId), OPEN)).toEqual({
        view: true,
        editDraft: true,
        publish: true,
        manageLinks: true,
        archive: false,
        unarchive: false,
      });
    }
  });

  it("keeps publish owner-only on a requiresOwnerApproval project", async () => {
    for (const userId of [PERM_USERS.d, PERM_USERS.a]) {
      expect(clientJourneyRights(await activeScope(userId), STRATEGIC)).toMatchObject({
        view: true,
        editDraft: true,
        publish: false,
        manageLinks: true,
      });
    }
    expect(clientJourneyRights(await activeScope(PERM_USERS.owner), STRATEGIC)).toMatchObject({ publish: true });
  });

  it("offers archive only on a completed or canceled project that is not archived", async () => {
    const director = await activeScope(PERM_USERS.d);
    for (const lifecycle of ["completed", "canceled"] as const) {
      expect(clientJourneyRights(director, { ...OPEN, lifecycle })).toMatchObject({ archive: true, unarchive: false });
    }
    for (const lifecycle of ["draft", "active", "on_hold"] as const) {
      expect(clientJourneyRights(director, { ...OPEN, lifecycle }).archive).toBe(false);
    }
  });

  it("refuses draft edits and publishing on an archived project and keeps link management and unarchive", async () => {
    for (const userId of [PERM_USERS.owner, PERM_USERS.d]) {
      expect(clientJourneyRights(await activeScope(userId), ARCHIVED)).toEqual({
        view: true,
        editDraft: false,
        publish: false,
        manageLinks: true,
        archive: false,
        unarchive: true,
      });
    }
  });
});
