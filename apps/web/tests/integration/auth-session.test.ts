import { env, exports } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "../../src/lib/auth/create-auth";
import worker from "../../worker/index";
import { PRIVATE_CACHE_CONTROL } from "../../worker/security-headers";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  countRows,
  getApi,
  postJson,
  resetAuthTables,
  signIn,
} from "../helpers/auth-fixtures";

const ME_PATH = "/api/v1/me";
const OWNER_CREDENTIALS = { email: TEST_OWNER.email, password: TEST_OWNER.password };

let ipCounter = 0;
/** A fresh client IP per call keeps each test in its own rate-limit bucket. */
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

async function signedInOwnerCookie(): Promise<string> {
  const response = await signIn(OWNER_CREDENTIALS, { ip: nextIp() });
  expect(response.status).toBe(200);
  return cookieHeaderFrom(response);
}

async function sessionExpiresAt(): Promise<string | undefined> {
  const row = await env.DB.prepare("SELECT expires_at FROM session").first<{
    expires_at: string;
  }>();
  return row?.expires_at;
}

/** Moves the session close enough to expiry that Better Auth would refresh it. */
async function ageSessionIntoRefreshWindow(): Promise<string> {
  await env.DB.prepare(
    "UPDATE session SET expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+2 days')",
  ).run();
  const expiresAt = await sessionExpiresAt();
  if (!expiresAt) throw new Error("session row missing");
  return expiresAt;
}

beforeEach(async () => {
  await resetAuthTables();
  const result = await bootstrapTestOwner();
  expect(result.ok).toBe(true);
});

describe("email + password sign-in through /api/auth/*", () => {
  it("signs the owner in with a secure HttpOnly session cookie", async () => {
    const response = await signIn(OWNER_CREDENTIALS, { ip: nextIp() });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    const sessionCookie = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("__Secure-better-auth.session_token="));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toMatch(/;\s*HttpOnly/i);
    expect(sessionCookie).toMatch(/;\s*Secure/i);
    expect(sessionCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(sessionCookie).toMatch(/;\s*Path=\//i);
    expect(await countRows("session")).toBe(1);

    const stored = await env.DB.prepare("SELECT expires_at, created_at FROM session").first<{
      expires_at: string;
      created_at: string;
    }>();
    expect(stored?.expires_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(stored?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("returns one generic 401 for a wrong password and for an unknown email", async () => {
    const wrongPassword = await signIn(
      { email: TEST_OWNER.email, password: "wrong-synthetic-passphrase" },
      { ip: nextIp() },
    );
    const unknownEmail = await signIn(
      { email: "nobody@dotteam.test", password: "wrong-synthetic-passphrase" },
      { ip: nextIp() },
    );

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    const wrongPasswordBody = await wrongPassword.json();
    expect(wrongPasswordBody).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await unknownEmail.json()).toEqual(wrongPasswordBody);
    expect(wrongPassword.headers.getSetCookie()).toEqual([]);
    expect(await countRows("session")).toBe(0);
  });

  it("rejects a foreign Origin before checking credentials", async () => {
    const response = await signIn(OWNER_CREDENTIALS, {
      ip: nextIp(),
      origin: "https://attacker.example",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await countRows("session")).toBe(0);
  });

  it("blocks a cross-site navigation sign-in (CSRF)", async () => {
    const response = await exports.default.fetch(
      `${new URL(env.BETTER_AUTH_URL).origin}/api/auth/sign-in/email`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": nextIp(),
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
        },
        body: JSON.stringify(OWNER_CREDENTIALS),
      },
    );

    expect(response.status).toBe(403);
    expect(await countRows("session")).toBe(0);
  });

  it("does not serve auth on an origin other than BETTER_AUTH_URL", async () => {
    const response = await exports.default.fetch("https://other-host.test/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://other-host.test",
        "cf-connecting-ip": nextIp(),
      },
      body: JSON.stringify(OWNER_CREDENTIALS),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
    expect(await countRows("session")).toBe(0);
  });
});

describe("protected /api/v1/* with next-request D1 revocation", () => {
  it("requires a session", async () => {
    const response = await getApi(ME_PATH);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(await response.json()).toEqual({ ok: false, error: "AUTH_REQUIRED" });
  });

  it("rejects a forged session cookie", async () => {
    const response = await getApi(
      ME_PATH,
      "__Secure-better-auth.session_token=forged-token.forged-signature",
    );

    expect(response.status).toBe(401);
  });

  it("returns the caller and membership for an active member", async () => {
    const cookie = await signedInOwnerCookie();

    const response = await getApi(ME_PATH, cookie);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(await response.json()).toMatchObject({
      ok: true,
      user: { email: TEST_OWNER.email, name: TEST_OWNER.name },
      membership: { role: "owner", status: "active" },
    });
  });

  it.each(["suspended", "removed"] as const)(
    "denies the very next request after the member is %s, with the same cookie",
    async (status) => {
      const cookie = await signedInOwnerCookie();
      expect((await getApi(ME_PATH, cookie)).status).toBe(200);

      // The committed suspension only touches `member`; the session row and
      // cookie stay valid, so the denial proves the per-request D1 check.
      await env.DB.prepare("UPDATE member SET status = ?").bind(status).run();
      expect(await countRows("session")).toBe(1);

      const denied = await getApi(ME_PATH, cookie);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({ ok: false, error: "FORBIDDEN" });

      await env.DB.prepare("UPDATE member SET status = 'active'").run();
      expect((await getApi(ME_PATH, cookie)).status).toBe(200);
    },
  );

  it("denies a session whose user has no membership row", async () => {
    const cookie = await signedInOwnerCookie();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM audit_event"),
      env.DB.prepare("DELETE FROM member"),
    ]);

    const response = await getApi(ME_PATH, cookie);

    expect(response.status).toBe(403);
  });

  it("refuses to create a session for a suspended member", async () => {
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();

    const response = await signIn(OWNER_CREDENTIALS, { ip: nextIp() });

    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await countRows("session")).toBe(0);
  });

  it("ends the session on sign-out", async () => {
    const cookie = await signedInOwnerCookie();

    const signOut = await postJson("/api/auth/sign-out", {}, { ip: nextIp(), cookie });
    expect(signOut.status).toBe(200);

    expect(await countRows("session")).toBe(0);
    expect((await getApi(ME_PATH, cookie)).status).toBe(401);
  });
});

describe("membership gate on session-authenticated /api/auth/* endpoints", () => {
  const CHANGED_NAME = "Mutated While Inactive";
  const NEW_PASSWORD = "synthetic-new-passphrase-2";

  const gatedRequests = {
    "GET /get-session": (cookie: string) => getApi("/api/auth/get-session", cookie),
    "GET /list-sessions": (cookie: string) => getApi("/api/auth/list-sessions", cookie),
    "POST /update-user": (cookie: string) =>
      postJson("/api/auth/update-user", { name: CHANGED_NAME }, { ip: nextIp(), cookie }),
    "POST /change-password": (cookie: string) =>
      postJson(
        "/api/auth/change-password",
        {
          currentPassword: TEST_OWNER.password,
          newPassword: NEW_PASSWORD,
          revokeOtherSessions: false,
        },
        { ip: nextIp(), cookie },
      ),
    "POST /revoke-sessions": (cookie: string) =>
      postJson("/api/auth/revoke-sessions", {}, { ip: nextIp(), cookie }),
  } as const;

  async function credentialState(): Promise<{ name: string; password: string } | null> {
    return env.DB.prepare(
      "SELECT user.name AS name, account.password AS password FROM user JOIN account ON account.user_id = user.id",
    ).first<{ name: string; password: string }>();
  }

  describe.each(["suspended", "removed"] as const)("for a %s member", (status) => {
    it.each(Object.keys(gatedRequests) as (keyof typeof gatedRequests)[])(
      "denies %s with the still-valid cookie and changes nothing",
      async (endpoint) => {
        const cookie = await signedInOwnerCookie();
        const before = await credentialState();
        const expiresAt = await ageSessionIntoRefreshWindow();
        await env.DB.prepare("UPDATE member SET status = ?").bind(status).run();

        const response = await gatedRequests[endpoint](cookie);

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "MEMBERSHIP_INACTIVE" });
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(await credentialState()).toEqual(before);
        expect(await countRows("session")).toBe(1);
        expect(await sessionExpiresAt()).toBe(expiresAt);
      },
    );
  });

  it("denies a session cookie whose user has no membership row", async () => {
    const cookie = await signedInOwnerCookie();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM audit_event"),
      env.DB.prepare("DELETE FROM member"),
    ]);

    const response = await getApi("/api/auth/get-session", cookie);

    expect(response.status).toBe(403);
  });

  it("serves the same endpoints for an active member", async () => {
    const cookie = await signedInOwnerCookie();

    const session = await gatedRequests["GET /get-session"](cookie);
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ user: { email: TEST_OWNER.email } });
    expect((await gatedRequests["GET /list-sessions"](cookie)).status).toBe(200);
    expect((await gatedRequests["POST /update-user"](cookie)).status).toBe(200);
    expect((await credentialState())?.name).toBe(CHANGED_NAME);
  });

  it("still lets a suspended member sign out, which deletes the session", async () => {
    const cookie = await signedInOwnerCookie();
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();

    const response = await postJson("/api/auth/sign-out", {}, { ip: nextIp(), cookie });

    expect(response.status).toBe(200);
    expect(await countRows("session")).toBe(0);
  });
});

describe("session lifetime on /api/v1/*", () => {
  it("does not extend a suspended member's session expiry", async () => {
    const cookie = await signedInOwnerCookie();
    const expiresAt = await ageSessionIntoRefreshWindow();
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();

    const denied = await getApi(ME_PATH, cookie);

    expect(denied.status).toBe(403);
    expect(denied.headers.getSetCookie()).toEqual([]);
    expect(await sessionExpiresAt()).toBe(expiresAt);

    // Control: the same aged session is refreshed once the member is active.
    await env.DB.prepare("UPDATE member SET status = 'active'").run();
    const allowed = await getApi(ME_PATH, cookie);
    expect(allowed.status).toBe(200);
    expect(Date.parse((await sessionExpiresAt()) ?? "")).toBeGreaterThan(Date.parse(expiresAt));
  });

  it("rejects an expired session with 401 and deletes the row", async () => {
    const cookie = await signedInOwnerCookie();
    await env.DB.prepare(
      "UPDATE session SET expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minute')",
    ).run();

    const response = await getApi(ME_PATH, cookie);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "AUTH_REQUIRED" });
    expect(await countRows("session")).toBe(0);
  });

  it("is not served on an origin other than BETTER_AUTH_URL", async () => {
    const cookie = await signedInOwnerCookie();

    const response = await exports.default.fetch(`https://other-host.test${ME_PATH}`, {
      headers: { Cookie: cookie },
    });

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_CACHE_CONTROL);
    expect(await response.json()).toEqual({ ok: false, error: "NOT_FOUND" });
  });

  it("fails closed with 503 when D1 cannot answer", async () => {
    const cookie = await signedInOwnerCookie();
    const unavailable = (): never => {
      throw new Error("synthetic D1 outage");
    };
    const failingDb = {
      prepare: unavailable,
      batch: unavailable,
      exec: unavailable,
      dump: unavailable,
      withSession: unavailable,
    } as unknown as D1Database;
    const ctx = createExecutionContext();

    const response = await worker.fetch(
      new Request(`${AUTH_ORIGIN}${ME_PATH}`, { headers: { Cookie: cookie } }),
      { ...env, DB: failingDb },
      ctx,
    );
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "TEMPORARILY_UNAVAILABLE" });
  });
});

describe("sign-out CSRF protection", () => {
  it.each([
    ["a missing Origin", undefined],
    ["an opaque null Origin", "null"],
  ] as const)("rejects a cookie-authenticated sign-out with %s", async (_label, origin) => {
    const cookie = await signedInOwnerCookie();
    const headers = new Headers({
      "Content-Type": "application/json",
      "cf-connecting-ip": nextIp(),
      Cookie: cookie,
    });
    if (origin) {
      headers.set("Origin", origin);
    }

    const response = await exports.default.fetch(`${AUTH_ORIGIN}/api/auth/sign-out`, {
      method: "POST",
      headers,
      body: "{}",
    });

    expect(response.status).toBe(403);
    expect(await countRows("session")).toBe(1);
  });
});

describe("BETTER_AUTH_SECRET validation", () => {
  it("rejects the .dev.vars.example placeholder", () => {
    expect(() =>
      createAuth({
        ...env,
        BETTER_AUTH_SECRET: "replace-with-local-random-secret-of-32-plus-characters",
      }),
    ).toThrow(/placeholder/);
  });

  it("measures the length after trimming whitespace", () => {
    expect(() =>
      createAuth({ ...env, BETTER_AUTH_SECRET: `${" ".repeat(24)}short-secret${" ".repeat(24)}` }),
    ).toThrow(/at least 32 characters/);
    expect(() =>
      createAuth({ ...env, BETTER_AUTH_SECRET: `  ${env.BETTER_AUTH_SECRET}\n` }),
    ).not.toThrow();
  });
});
