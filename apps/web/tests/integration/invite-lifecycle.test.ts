import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  INVITATION_AUDIT_ACTIONS,
  INVITATION_TTL_DAYS,
  acceptInvitation,
} from "../../src/lib/auth/invitation";
import { hashInvitationToken } from "../../src/lib/auth/invitation-token";
import { PRIVATE_CACHE_CONTROL } from "../../worker/security-headers";
import { countRows, getApi, postAuth, signIn } from "../helpers/auth-fixtures";
import {
  OWNER_CREDENTIALS,
  TEST_INVITEE,
  acceptInvitationRequest,
  auditActions,
  createInvitationAsOwner,
  createInvitationRequest,
  inviteAndAcceptMember,
  nextInviteTestIp,
  setUpOwner,
  signedInCookie,
  tokenFromHandOffUrl,
  userIdByEmail,
} from "../helpers/invite-fixtures";

const ACCEPT_BODY = { name: TEST_INVITEE.name, password: TEST_INVITEE.password };
const NEUTRAL_FAILURE = {
  code: "INVALID_INVITATION",
  message: "This invitation link is not valid. Ask the workspace owner for a new one.",
};
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

let ownerUserId: string;
let ownerCookie: string;

beforeEach(async () => {
  ownerUserId = await setUpOwner();
  ownerCookie = await signedInCookie(OWNER_CREDENTIALS);
});

async function memberRoleOf(email: string): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT member.role AS role FROM member JOIN user ON user.id = member.user_id WHERE user.email = ?",
  )
    .bind(email)
    .first<{ role: string }>();
  return row?.role ?? null;
}

/** Status and body of a rejected acceptance, for neutral-response comparison. */
async function rejectedAcceptance(token: string): Promise<{ status: number; body: unknown }> {
  const response = await acceptInvitationRequest({ token, ...ACCEPT_BODY });
  return { status: response.status, body: await response.json() };
}

describe("owner creates an invitation (manual hand-off)", () => {
  it("returns a fragment hand-off link and stores only the SHA-256 token hash", async () => {
    const response = await createInvitationRequest(ownerCookie, {
      email: "  Invitee@DotTeam.test ",
      role: "staff",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    const body = (await response.json()) as {
      invitation: { id: string; email: string; role: string; status: string; expiresAt: string };
      acceptUrl: string;
    };
    expect(body.invitation).toMatchObject({
      email: TEST_INVITEE.email,
      role: "staff",
      status: "pending",
    });
    expect(body.acceptUrl.startsWith("https://dotteam.test/invite#token=")).toBe(true);
    const token = tokenFromHandOffUrl(body.acceptUrl);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const stored = await env.DB.prepare("SELECT * FROM invitation").first<
      Record<string, string | null>
    >();
    expect(stored?.token_hash).toBe(await hashInvitationToken(token));
    expect(Object.values(stored ?? {})).not.toContain(token);
    expect(stored?.invited_by_user_id).toBe(ownerUserId);
    expect(stored?.expires_at).toMatch(UTC_ISO_SECOND);
    expect(stored?.created_at).toMatch(UTC_ISO_SECOND);
    expect(Date.parse(stored?.expires_at ?? "") - Date.parse(stored?.created_at ?? "")).toBe(
      INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
  });

  it("issues distinct random tokens", async () => {
    const first = await createInvitationAsOwner(ownerCookie, "a@dotteam.test", "staff");
    const second = await createInvitationAsOwner(ownerCookie, "b@dotteam.test", "staff");

    expect(first.token).not.toBe(second.token);
  });

  it("audits the creation without the token", async () => {
    const created = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "cto");

    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, resource_id, payload_json FROM audit_event WHERE action = ?",
    )
      .bind(INVITATION_AUDIT_ACTIONS.created)
      .first<Record<string, string>>();
    expect(audit).toMatchObject({
      actor_id: ownerUserId,
      transport: "web",
      resource_type: "invitation",
      resource_id: created.id,
    });
    expect(audit?.payload_json).not.toContain(created.token);
    expect(JSON.parse(audit?.payload_json ?? "{}")).toEqual({
      invitationId: created.id,
      role: "cto",
      expiresAt: created.expiresAt,
    });
  });

  it("refuses a second open invitation and an already registered email", async () => {
    await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const duplicate = await createInvitationRequest(ownerCookie, {
      email: TEST_INVITEE.email,
      role: "staff",
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "INVITATION_PENDING" });

    const registered = await createInvitationRequest(ownerCookie, {
      email: OWNER_CREDENTIALS.email,
      role: "staff",
    });
    expect(registered.status).toBe(409);
    expect(await registered.json()).toMatchObject({ code: "EMAIL_ALREADY_REGISTERED" });
    expect(await countRows("invitation")).toBe(1);
  });

  it("requires a signed-in session", async () => {
    const response = await postAuth(
      "/invitation/create",
      { email: TEST_INVITEE.email, role: "staff" },
      { ip: nextInviteTestIp() },
    );

    expect(response.status).toBe(401);
    expect(await countRows("invitation")).toBe(0);
  });

  it("rejects a foreign Origin on the owner's cookie request", async () => {
    const response = await createInvitationRequest(
      ownerCookie,
      { email: TEST_INVITEE.email, role: "staff" },
      { origin: "https://attacker.example" },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await countRows("invitation")).toBe(0);
  });

  it("validates the email and the role", async () => {
    const badEmail = await createInvitationRequest(ownerCookie, { email: "nope", role: "staff" });
    const badRole = await createInvitationRequest(ownerCookie, {
      email: TEST_INVITEE.email,
      role: "admin",
    });

    expect(badEmail.status).toBe(400);
    expect(badRole.status).toBe(400);
    expect(await countRows("invitation")).toBe(0);
  });
});

describe("invitation authority (DEC-020: owner-exclusive)", () => {
  it("does not let the owner grant owner through an invitation", async () => {
    const response = await createInvitationRequest(ownerCookie, {
      email: TEST_INVITEE.email,
      role: "owner",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "ROLE_NOT_GRANTABLE" });
    expect(await countRows("invitation")).toBe(0);
  });

  it.each(["staff", "director", "cto"] as const)(
    "denies a %s member creating any invitation, including owner",
    async (role) => {
      const credentials = await inviteAndAcceptMember(ownerCookie, role, {
        email: `${role}@dotteam.test`,
        name: `Synthetic ${role}`,
        password: `synthetic-${role}-passphrase-1`,
      });
      const cookie = await signedInCookie(credentials);
      const invitationsBefore = await countRows("invitation");

      for (const requestedRole of ["staff", "director", "owner"]) {
        const response = await createInvitationRequest(cookie, {
          email: "someone@dotteam.test",
          role: requestedRole,
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
      }
      expect(await countRows("invitation")).toBe(invitationsBefore);
    },
  );

  it("denies a non-owner revoking an invitation", async () => {
    const staff = await inviteAndAcceptMember(ownerCookie, "staff", {
      email: "staff@dotteam.test",
      name: "Synthetic Staff",
      password: "synthetic-staff-passphrase-1",
    });
    const pending = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await postAuth(
      "/invitation/revoke",
      { invitationId: pending.id },
      { ip: nextInviteTestIp(), cookie: await signedInCookie(staff) },
    );

    expect(response.status).toBe(403);
    const row = await env.DB.prepare("SELECT status FROM invitation WHERE id = ?")
      .bind(pending.id)
      .first<{ status: string }>();
    expect(row?.status).toBe("pending");
  });
});

describe("accepting an invitation through /api/auth/invitation/accept", () => {
  it("creates the user, credential account and membership with the invited role", async () => {
    const { token, id } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "director");

    const response = await acceptInvitationRequest({ token, ...ACCEPT_BODY });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(await response.json()).toEqual({ status: true });
    expect(await memberRoleOf(TEST_INVITEE.email)).toBe("director");
    const userId = await userIdByEmail(TEST_INVITEE.email);
    const invitation = await env.DB.prepare(
      "SELECT status, accepted_user_id, accepted_at FROM invitation WHERE id = ?",
    )
      .bind(id)
      .first<{ status: string; accepted_user_id: string; accepted_at: string }>();
    expect(invitation).toMatchObject({ status: "accepted", accepted_user_id: userId });
    expect(invitation?.accepted_at).toMatch(UTC_ISO_SECOND);

    const audit = await env.DB.prepare(
      "SELECT actor_id, resource_id, payload_json FROM audit_event WHERE action = ?",
    )
      .bind(INVITATION_AUDIT_ACTIONS.accepted)
      .first<Record<string, string>>();
    expect(audit).toMatchObject({ actor_id: userId, resource_id: id });
    expect(JSON.parse(audit?.payload_json ?? "{}")).toMatchObject({
      invitationId: id,
      userId,
      role: "director",
    });

    const cookie = await signedInCookie({
      email: TEST_INVITEE.email,
      password: TEST_INVITEE.password,
    });
    const me = await getApi("/api/v1/me", cookie);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { email: TEST_INVITEE.email, name: TEST_INVITEE.name },
      membership: { role: "director", status: "active" },
    });
  });

  it("ignores a role, email or status smuggled into the acceptance payload", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await acceptInvitationRequest({
      token,
      ...ACCEPT_BODY,
      role: "owner",
      email: "attacker@dotteam.test",
      status: "active",
    });

    expect(response.status).toBe(200);
    expect(await memberRoleOf(TEST_INVITEE.email)).toBe("staff");
    expect(await countRows("user")).toBe(2);
    const owners = await env.DB.prepare(
      "SELECT COUNT(*) AS value FROM member WHERE role = 'owner'",
    ).first<{ value: number }>();
    expect(owners?.value).toBe(1);
  });

  it("rejects a foreign Origin before touching the invitation", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await acceptInvitationRequest(
      { token, ...ACCEPT_BODY },
      { origin: "https://attacker.example" },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await countRows("member")).toBe(1);
    const row = await env.DB.prepare("SELECT status FROM invitation").first<{ status: string }>();
    expect(row?.status).toBe("pending");
  });

  it("rate-limits acceptance attempts per client IP", async () => {
    const ip = "203.0.113.200";
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await acceptInvitationRequest(
        { token: `guess-${attempt}`, ...ACCEPT_BODY },
        { ip },
      );
      expect(response.status).toBe(400);
    }

    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");
    const limited = await acceptInvitationRequest({ token, ...ACCEPT_BODY }, { ip });

    expect(limited.status).toBe(429);
    expect(await countRows("member")).toBe(1);
    const keys = await env.DB.prepare(
      "SELECT key FROM auth_rate_limit WHERE key LIKE ?",
    )
      .bind(`${ip}|%`)
      .all<{ key: string }>();
    expect(keys.results.map((row) => row.key)).toEqual([`${ip}|/invitation/accept`]);
  });

  it("accepts with a stale suspended member's cookie and leaves that session untouched", async () => {
    const formerStaff = {
      email: "former-staff@dotteam.test",
      name: "Synthetic Former Staff",
      password: "synthetic-former-staff-passphrase-1",
    };
    await inviteAndAcceptMember(ownerCookie, "staff", formerStaff);
    const formerStaffUserId = await userIdByEmail(formerStaff.email);
    const staleCookie = await signedInCookie(formerStaff);
    // Close enough to expiry that a session read would refresh it.
    await env.DB.prepare(
      "UPDATE session SET expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+2 days') WHERE user_id = ?",
    )
      .bind(formerStaffUserId)
      .run();
    const staleSession = () =>
      env.DB.prepare("SELECT expires_at, updated_at FROM session WHERE user_id = ?")
        .bind(formerStaffUserId)
        .first<{ expires_at: string; updated_at: string }>();
    const before = await staleSession();
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(formerStaffUserId)
      .run();
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await acceptInvitationRequest(
      { token, ...ACCEPT_BODY },
      { cookie: staleCookie },
    );

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await memberRoleOf(TEST_INVITEE.email)).toBe("staff");
    expect(await staleSession()).toEqual(before);
  });

  it("enforces the password policy without consuming the invitation", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await acceptInvitationRequest({ token, name: "X", password: "short" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await acceptInvitationRequest({ token, ...ACCEPT_BODY })).status).toBe(200);
  });
});

describe("invalid invitations fail with one neutral response", () => {
  it("treats unknown, expired, revoked, reused and taken-email invitations alike", async () => {
    const outcomes: Record<string, { status: number; body: unknown }> = {};

    outcomes.unknown = await rejectedAcceptance("A".repeat(43));
    outcomes.malformed = await rejectedAcceptance("not-a-token");

    const expired = await createInvitationAsOwner(ownerCookie, "expired@dotteam.test", "staff");
    await env.DB.prepare(
      "UPDATE invitation SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-8 days'), expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minute') WHERE id = ?",
    )
      .bind(expired.id)
      .run();
    outcomes.expired = await rejectedAcceptance(expired.token);

    const revoked = await createInvitationAsOwner(ownerCookie, "revoked@dotteam.test", "staff");
    const revoke = await postAuth(
      "/invitation/revoke",
      { invitationId: revoked.id },
      { ip: nextInviteTestIp(), cookie: ownerCookie },
    );
    expect(revoke.status).toBe(200);
    outcomes.revoked = await rejectedAcceptance(revoked.token);

    const reused = await createInvitationAsOwner(ownerCookie, "reused@dotteam.test", "staff");
    expect((await acceptInvitationRequest({ token: reused.token, ...ACCEPT_BODY })).status).toBe(
      200,
    );
    outcomes.reused = await rejectedAcceptance(reused.token);

    // An account appeared for the invited email after the invitation was issued.
    const taken = await createInvitationAsOwner(ownerCookie, "taken@dotteam.test", "staff");
    await env.DB.prepare(
      "INSERT INTO user (id, name, email, email_verified) VALUES ('synthetic-taken', 'Taken', 'taken@dotteam.test', 0)",
    ).run();
    outcomes.takenEmail = await rejectedAcceptance(taken.token);

    for (const [label, outcome] of Object.entries(outcomes)) {
      expect({ label, ...outcome }).toEqual({ label, status: 400, body: NEUTRAL_FAILURE });
    }
    // Only the owner and the one legitimate acceptance hold memberships.
    expect(await countRows("member")).toBe(2);
    expect(
      (await auditActions()).filter((action) => action === INVITATION_AUDIT_ACTIONS.accepted),
    ).toHaveLength(1);
  });

  it("fails neutrally once the inviting owner is no longer active", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(ownerUserId)
      .run();

    expect(await rejectedAcceptance(token)).toEqual({ status: 400, body: NEUTRAL_FAILURE });
    expect(await countRows("member")).toBe(1);
  });
});

describe("owner endpoints with a suspended owner's still-valid cookie", () => {
  it("denies create, revoke and recovery issue with MEMBERSHIP_INACTIVE and changes nothing", async () => {
    await inviteAndAcceptMember(ownerCookie, "staff", {
      email: "staff@dotteam.test",
      name: "Synthetic Staff",
      password: "synthetic-staff-passphrase-1",
    });
    const staffUserId = await userIdByEmail("staff@dotteam.test");
    const pending = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");
    const auditCount = await countRows("audit_event");
    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(ownerUserId)
      .run();

    const responses = {
      create: await createInvitationRequest(ownerCookie, {
        email: "second@dotteam.test",
        role: "staff",
      }),
      revoke: await postAuth(
        "/invitation/revoke",
        { invitationId: pending.id },
        { ip: nextInviteTestIp(), cookie: ownerCookie },
      ),
      recovery: await postAuth(
        "/recovery/issue",
        { userId: staffUserId },
        { ip: nextInviteTestIp(), cookie: ownerCookie },
      ),
    };

    for (const [endpoint, response] of Object.entries(responses)) {
      expect({ endpoint, status: response.status, body: await response.json() }).toMatchObject({
        endpoint,
        status: 403,
        body: { code: "MEMBERSHIP_INACTIVE" },
      });
    }
    const invitations = await env.DB.prepare("SELECT id, status FROM invitation ORDER BY id").all<{
      id: string;
      status: string;
    }>();
    expect(invitations.results).toHaveLength(2);
    expect(invitations.results.find((row) => row.id === pending.id)?.status).toBe("pending");
    expect(await countRows("verification")).toBe(0);
    expect(await countRows("audit_event")).toBe(auditCount);
  });
});

describe("revoking an invitation", () => {
  it("revokes a pending invitation once and audits it", async () => {
    const pending = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");
    const revoke = () =>
      postAuth(
        "/invitation/revoke",
        { invitationId: pending.id },
        { ip: nextInviteTestIp(), cookie: ownerCookie },
      );

    expect((await revoke()).status).toBe(200);
    const again = await revoke();
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "INVITATION_NOT_PENDING" });

    const row = await env.DB.prepare(
      "SELECT status, revoked_by_user_id, revoked_at FROM invitation WHERE id = ?",
    )
      .bind(pending.id)
      .first<{ status: string; revoked_by_user_id: string; revoked_at: string }>();
    expect(row).toMatchObject({ status: "revoked", revoked_by_user_id: ownerUserId });
    expect(row?.revoked_at).toMatch(UTC_ISO_SECOND);
    expect(
      (await auditActions()).filter((action) => action === INVITATION_AUDIT_ACTIONS.revoked),
    ).toHaveLength(1);

    // Reissue: a new invitation for the same email is allowed after revocation.
    const reissued = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");
    expect((await acceptInvitationRequest({ token: reissued.token, ...ACCEPT_BODY })).status).toBe(
      200,
    );
  });

  it("returns 404 for an unknown invitation", async () => {
    const response = await postAuth(
      "/invitation/revoke",
      { invitationId: "no-such-invitation" },
      { ip: nextInviteTestIp(), cookie: ownerCookie },
    );

    expect(response.status).toBe(404);
  });
});

describe("concurrent acceptance", () => {
  it("activates exactly one membership for two simultaneous requests", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const responses = await Promise.all([
      acceptInvitationRequest({ token, ...ACCEPT_BODY }),
      acceptInvitationRequest({ token, ...ACCEPT_BODY, name: "Second Racer" }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(await countRows("member")).toBe(2);
    expect(await countRows("user")).toBe(2);
    expect(await countRows("account")).toBe(2);
    expect(await countRows("spike_actor")).toBe(2);
    expect(
      (await auditActions()).filter((action) => action === INVITATION_AUDIT_ACTIONS.accepted),
    ).toHaveLength(1);
  });

  it("lets only one of two service-level batches commit", async () => {
    const { token } = await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "cto");
    const hashPassword = async (password: string) => `synthetic-hash:${password}`;

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        acceptInvitation(
          env.DB,
          { token, name: `Racer ${index}`, password: TEST_INVITEE.password },
          { hashPassword },
        ),
      ),
    );

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array.from({ length: 4 }, () => ({ ok: false, reason: "INVALID_INVITATION" })),
    );
    expect(await countRows("member")).toBe(2);
  });
});

describe("invitation table constraints", () => {
  const insertInvitation = (role: string, status: string, acceptedAt: string | null) =>
    env.DB.prepare(
      `INSERT INTO invitation (id, token_hash, email, role, status, invited_by_user_id,
         expires_at, accepted_at, last_mutation_id)
       VALUES (?, ?, 'x@dotteam.test', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 day'), ?, 'm')`,
    )
      .bind(crypto.randomUUID(), crypto.randomUUID(), role, status, ownerUserId, acceptedAt)
      .run();

  it("rejects an owner role and inconsistent lifecycle state at the database", async () => {
    await expect(insertInvitation("owner", "pending", null)).rejects.toThrow(/CHECK/);
    await expect(
      insertInvitation("staff", "pending", "2026-01-01T00:00:00Z"),
    ).rejects.toThrow(/CHECK/);
    await expect(insertInvitation("staff", "accepted", null)).rejects.toThrow(/CHECK/);
    expect(await countRows("invitation")).toBe(0);
  });
});

describe("sign-in boundary", () => {
  it("does not let an invited but unaccepted email sign in", async () => {
    await createInvitationAsOwner(ownerCookie, TEST_INVITEE.email, "staff");

    const response = await signIn(
      { email: TEST_INVITEE.email, password: TEST_INVITEE.password },
      { ip: nextInviteTestIp() },
    );

    expect(response.status).toBe(401);
  });
});
