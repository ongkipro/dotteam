import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  OWNER_BREAK_GLASS_AUDIT_ACTION,
  breakGlassOwner,
} from "../../src/lib/auth/bootstrap-owner";
import { createAuth, RESET_PASSWORD_TOKEN_TTL_SECONDS } from "../../src/lib/auth/create-auth";
import { RECOVERY_AUDIT_ACTIONS } from "../../src/lib/auth/recovery";
import { PRIVATE_CACHE_CONTROL } from "../../worker/security-headers";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  countRows,
  getApi,
  postAuth,
  signIn,
} from "../helpers/auth-fixtures";
import {
  OWNER_CREDENTIALS,
  auditActions,
  inviteAndAcceptMember,
  nextInviteTestIp,
  setUpOwner,
  signedInCookie,
  tokenFromHandOffUrl,
  userIdByEmail,
} from "../helpers/invite-fixtures";

const STAFF = {
  email: "staff@dotteam.test",
  name: "Synthetic Staff",
  password: "synthetic-staff-passphrase-1",
};
const NEW_PASSWORD = "synthetic-recovered-passphrase-2";

let ownerUserId: string;
let ownerCookie: string;
let staffUserId: string;

beforeEach(async () => {
  ownerUserId = await setUpOwner();
  ownerCookie = await signedInCookie(OWNER_CREDENTIALS);
  await inviteAndAcceptMember(ownerCookie, "staff", STAFF);
  staffUserId = await userIdByEmail(STAFF.email);
});

function issueRecovery(
  cookie: string,
  userId: string,
  options: { origin?: string } = {},
): Promise<Response> {
  return postAuth("/recovery/issue", { userId }, { ip: nextInviteTestIp(), cookie, ...options });
}

async function issuedRecoveryToken(userId = staffUserId): Promise<string> {
  const response = await issueRecovery(ownerCookie, userId);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { resetUrl: string };
  return tokenFromHandOffUrl(body.resetUrl);
}

function resetPassword(token: string, newPassword = NEW_PASSWORD): Promise<Response> {
  return postAuth("/reset-password", { token, newPassword }, { ip: nextInviteTestIp() });
}

describe("owner-issued recovery (manual hand-off, DEC-032)", () => {
  it("returns a fragment reset link once, stores the token hashed and audits the issue", async () => {
    const response = await issueRecovery(ownerCookie, staffUserId);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    const body = (await response.json()) as {
      userId: string;
      resetUrl: string;
      expiresInSeconds: number;
    };
    expect(body.userId).toBe(staffUserId);
    expect(body.expiresInSeconds).toBe(RESET_PASSWORD_TOKEN_TTL_SECONDS);
    expect(body.resetUrl.startsWith("https://dotteam.test/reset-password#token=")).toBe(true);
    const token = tokenFromHandOffUrl(body.resetUrl);

    const rows = await env.DB.prepare(
      "SELECT identifier, value, expires_at, created_at FROM verification",
    ).all<{ identifier: string; value: string; expires_at: string; created_at: string }>();
    expect(rows.results).toHaveLength(1);
    const [stored] = rows.results;
    expect(stored?.value).toBe(staffUserId);
    expect(stored?.identifier).not.toContain(token);
    expect(stored?.identifier).not.toContain("reset-password");
    expect(Date.parse(stored?.expires_at ?? "") - Date.parse(stored?.created_at ?? "")).toBeLessThanOrEqual(
      RESET_PASSWORD_TOKEN_TTL_SECONDS * 1000,
    );

    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, resource_type, resource_id, payload_json FROM audit_event WHERE action = ?",
    )
      .bind(RECOVERY_AUDIT_ACTIONS.issued)
      .first<Record<string, string>>();
    expect(audit).toMatchObject({
      actor_id: ownerUserId,
      transport: "web",
      resource_type: "user",
      resource_id: staffUserId,
    });
    expect(audit?.payload_json).not.toContain(token);
  });

  it("resets the password through /api/auth/reset-password, ends sessions and audits the use", async () => {
    const staffCookie = await signedInCookie(STAFF);
    expect((await getApi("/api/v1/me", staffCookie)).status).toBe(200);
    const token = await issuedRecoveryToken();

    const reset = await resetPassword(token);

    expect(reset.status).toBe(200);
    expect((await getApi("/api/v1/me", staffCookie)).status).toBe(401);
    const oldPassword = await signIn(STAFF, { ip: nextInviteTestIp() });
    expect(oldPassword.status).toBe(401);
    const newPassword = await signIn(
      { email: STAFF.email, password: NEW_PASSWORD },
      { ip: nextInviteTestIp() },
    );
    expect(newPassword.status).toBe(200);

    const used = await env.DB.prepare(
      "SELECT actor_id, resource_id FROM audit_event WHERE action = ?",
    )
      .bind(RECOVERY_AUDIT_ACTIONS.used)
      .all<{ actor_id: string; resource_id: string }>();
    expect(used.results).toEqual([{ actor_id: staffUserId, resource_id: staffUserId }]);
  });

  it("rejects a reused, expired or unknown reset token", async () => {
    const token = await issuedRecoveryToken();
    expect((await resetPassword(token)).status).toBe(200);

    const reused = await resetPassword(token, "synthetic-third-passphrase-3");
    expect(reused.status).toBe(400);
    expect(await reused.json()).toMatchObject({ code: "INVALID_TOKEN" });

    const expiring = await issuedRecoveryToken();
    await env.DB.prepare(
      "UPDATE verification SET expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minute')",
    ).run();
    const expired = await resetPassword(expiring, "synthetic-fourth-passphrase-4");
    expect(expired.status).toBe(400);
    expect(await expired.json()).toMatchObject({ code: "INVALID_TOKEN" });

    const unknown = await resetPassword("unknownunknownunknown123");
    expect(unknown.status).toBe(400);

    // Only the first reset took effect.
    expect(
      (await signIn({ email: STAFF.email, password: NEW_PASSWORD }, { ip: nextInviteTestIp() }))
        .status,
    ).toBe(200);
    expect(
      (await auditActions()).filter((action) => action === RECOVERY_AUDIT_ACTIONS.used),
    ).toHaveLength(1);
  });

  it.each(["suspended", "removed"] as const)(
    "refuses a token whose target became %s with the neutral INVALID_TOKEN, without consuming it",
    async (status) => {
      const token = await issuedRecoveryToken();
      const credential = () =>
        env.DB.prepare("SELECT password, updated_at FROM account WHERE user_id = ?")
          .bind(staffUserId)
          .first<{ password: string; updated_at: string }>();
      const before = await credential();
      await env.DB.prepare("UPDATE member SET status = ? WHERE user_id = ?")
        .bind(status, staffUserId)
        .run();

      const refused = await resetPassword(token);
      const unknown = await resetPassword("unknownunknownunknown123");

      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual(await unknown.json());
      expect(await credential()).toEqual(before);
      expect(await auditActions()).not.toContain(RECOVERY_AUDIT_ACTIONS.used);
      expect(await countRows("verification")).toBe(1);

      // Control: the unconsumed token works again only once the member is active.
      await env.DB.prepare("UPDATE member SET status = 'active' WHERE user_id = ?")
        .bind(staffUserId)
        .run();
      expect((await resetPassword(token)).status).toBe(200);
      expect(await countRows("verification")).toBe(0);
    },
  );

  it("does not serve the GET /reset-password/:token callback", async () => {
    const token = await issuedRecoveryToken();

    const response = await exports.default.fetch(
      `${AUTH_ORIGIN}/api/auth/reset-password/${encodeURIComponent(token)}?callbackURL=/reset-password`,
      { headers: { "cf-connecting-ip": nextInviteTestIp() }, redirect: "manual" },
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).not.toContain(token);
    expect(await countRows("verification")).toBe(1);
  });

  it("rejects a foreign Origin on cookie-less reset completion", async () => {
    const token = await issuedRecoveryToken();

    const response = await postAuth(
      "/reset-password",
      { token, newPassword: NEW_PASSWORD },
      { ip: nextInviteTestIp(), origin: "https://attacker.example" },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await countRows("verification")).toBe(1);
    expect((await signIn(STAFF, { ip: nextInviteTestIp() })).status).toBe(200);
    expect(await auditActions()).not.toContain(RECOVERY_AUDIT_ACTIONS.used);
  });

  it("closes the self-service reset request for known and unknown emails alike", async () => {
    const known = await postAuth(
      "/request-password-reset",
      { email: STAFF.email },
      { ip: nextInviteTestIp() },
    );
    const unknown = await postAuth(
      "/request-password-reset",
      { email: "nobody@dotteam.test" },
      { ip: nextInviteTestIp() },
    );

    expect(known.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await known.text()).toBe(await unknown.text());
    expect(await countRows("verification")).toBe(0);
  });

  it("rate-limits password reset completion per client IP", async () => {
    const ip = "203.0.113.210";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await postAuth(
        "/reset-password",
        { token: `guess-${attempt}`, newPassword: NEW_PASSWORD },
        { ip },
      );
      expect(response.status).toBe(400);
    }
    const token = await issuedRecoveryToken();

    const limited = await postAuth("/reset-password", { token, newPassword: NEW_PASSWORD }, { ip });

    expect(limited.status).toBe(429);
    expect((await signIn(STAFF, { ip: nextInviteTestIp() })).status).toBe(200);
  });
});

describe("recovery issue authority", () => {
  it("denies a non-owner issuing recovery", async () => {
    await inviteAndAcceptMember(ownerCookie, "director", {
      email: "director@dotteam.test",
      name: "Synthetic Director",
      password: "synthetic-director-passphrase-1",
    });
    const directorCookie = await signedInCookie({
      email: "director@dotteam.test",
      password: "synthetic-director-passphrase-1",
    });
    const staffCookie = await signedInCookie(STAFF);

    const byDirector = await issueRecovery(directorCookie, staffUserId);
    const byStaff = await issueRecovery(staffCookie, ownerUserId);

    expect(byDirector.status).toBe(403);
    expect(byStaff.status).toBe(403);
    expect(await countRows("verification")).toBe(0);
  });

  it("refuses an owner issuing recovery for their own account", async () => {
    const response = await issueRecovery(ownerCookie, ownerUserId);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "RECOVERY_SELF_ISSUE_FORBIDDEN" });
    expect(await countRows("verification")).toBe(0);
  });

  it("refuses unknown and inactive members", async () => {
    const unknown = await issueRecovery(ownerCookie, "no-such-user");
    expect(unknown.status).toBe(404);

    await env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?")
      .bind(staffUserId)
      .run();
    const suspended = await issueRecovery(ownerCookie, staffUserId);
    expect(suspended.status).toBe(409);
    expect(await countRows("verification")).toBe(0);
    expect(await auditActions()).not.toContain(RECOVERY_AUDIT_ACTIONS.issued);
  });

  it("rejects a foreign Origin on the owner's cookie request", async () => {
    const response = await issueRecovery(ownerCookie, staffUserId, {
      origin: "https://attacker.example",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await countRows("verification")).toBe(0);
  });

  it("is served only on the BETTER_AUTH_URL origin", async () => {
    const response = await exports.default.fetch("https://other-host.test/api/auth/recovery/issue", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://other-host.test",
        Cookie: ownerCookie,
        "cf-connecting-ip": nextInviteTestIp(),
      },
      body: JSON.stringify({ userId: staffUserId }),
    });

    expect(response.status).toBe(404);
    expect(await countRows("verification")).toBe(0);
  });
});

describe("owner break-glass through the controlled bootstrap command", () => {
  async function hashPassword(password: string): Promise<string> {
    return (await createAuth(env).$context).password.hash(password);
  }

  it("sets a new owner password, ends owner sessions and audits the reason", async () => {
    const result = await breakGlassOwner(
      env.DB,
      { email: TEST_OWNER.email, password: NEW_PASSWORD, reason: "  synthetic lost device  " },
      { hashPassword },
    );

    expect(result).toMatchObject({ ok: true, userId: ownerUserId, sessionsEnded: 1 });
    expect((await getApi("/api/v1/me", ownerCookie)).status).toBe(401);
    expect((await signIn(OWNER_CREDENTIALS, { ip: nextInviteTestIp() })).status).toBe(401);
    expect(
      (await signIn({ email: TEST_OWNER.email, password: NEW_PASSWORD }, { ip: nextInviteTestIp() }))
        .status,
    ).toBe(200);

    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, resource_id, payload_json FROM audit_event WHERE action = ?",
    )
      .bind(OWNER_BREAK_GLASS_AUDIT_ACTION)
      .first<Record<string, string>>();
    expect(audit).toMatchObject({ actor_id: ownerUserId, transport: "cli", resource_id: ownerUserId });
    expect(JSON.parse(audit?.payload_json ?? "{}")).toEqual({
      userId: ownerUserId,
      reason: "synthetic lost device",
    });
    expect(audit?.payload_json).not.toContain(NEW_PASSWORD);
  });

  it("refuses a non-owner email and leaves every account unchanged", async () => {
    const passwords = async () =>
      (await env.DB.prepare("SELECT password FROM account ORDER BY id").all()).results;
    const before = await passwords();

    const result = await breakGlassOwner(
      env.DB,
      { email: STAFF.email, password: NEW_PASSWORD, reason: "synthetic" },
      { hashPassword },
    );

    expect(result).toEqual({ ok: false, reason: "OWNER_NOT_FOUND" });
    expect(await passwords()).toEqual(before);
    expect(await auditActions()).not.toContain(OWNER_BREAK_GLASS_AUDIT_ACTION);
  });

  it("requires a non-empty reason", async () => {
    await expect(
      breakGlassOwner(
        env.DB,
        { email: TEST_OWNER.email, password: NEW_PASSWORD, reason: "   " },
        { hashPassword },
      ),
    ).rejects.toThrow(/reason/);
  });
});
