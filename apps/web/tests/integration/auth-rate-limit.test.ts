import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  UNKNOWN_AUTH_PATH_BUCKET,
  createD1RateLimitStorage,
  createRateLimitKeyNormalizer,
} from "../../src/lib/auth/rate-limit-storage";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  countRows,
  resetAuthTables,
  signIn,
} from "../helpers/auth-fixtures";

// Matches the "/sign-in/email" custom rule in src/lib/auth/create-auth.ts.
const SIGN_IN_MAX_PER_WINDOW = 5;
const WRONG_PASSWORD = { email: TEST_OWNER.email, password: "wrong-synthetic-passphrase" };
const UTC_ISO_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// Matches the "/reset-password/*" custom rule in src/lib/auth/create-auth.ts.
const RESET_TOKEN_MAX_PER_WINDOW = 3;

async function rateLimitKeys(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT key FROM auth_rate_limit ORDER BY key",
  ).all<{ key: string }>();
  return results.map((row) => row.key);
}

function signInWithHeaders(headers: Record<string, string>): Promise<Response> {
  return exports.default.fetch(`${AUTH_ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: AUTH_ORIGIN, ...headers },
    body: JSON.stringify(WRONG_PASSWORD),
  });
}

beforeEach(async () => {
  await resetAuthTables();
  expect((await bootstrapTestOwner()).ok).toBe(true);
});

describe("sign-in rate limit on D1 storage (onRequestRateLimit)", () => {
  it("returns 429 after the per-window maximum, even for the right password", async () => {
    const ip = "192.0.2.10";
    for (let attempt = 1; attempt <= SIGN_IN_MAX_PER_WINDOW; attempt += 1) {
      const response = await signIn(WRONG_PASSWORD, { ip });
      expect(response.status).toBe(401);
    }

    const limited = await signIn(WRONG_PASSWORD, { ip });
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("X-Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);

    const rightPassword = await signIn(
      { email: TEST_OWNER.email, password: TEST_OWNER.password },
      { ip },
    );
    expect(rightPassword.status).toBe(429);
    expect(await countRows("session")).toBe(0);

    const otherClient = await signIn(WRONG_PASSWORD, { ip: "192.0.2.11" });
    expect(otherClient.status).toBe(401);
  });

  it("stores counters in D1 with DEC-029 window bounds", async () => {
    await signIn(WRONG_PASSWORD, { ip: "192.0.2.20" });

    const row = await env.DB.prepare(
      "SELECT key, request_count, window_started_at, window_expires_at FROM auth_rate_limit",
    ).first<{
      key: string;
      request_count: number;
      window_started_at: string;
      window_expires_at: string;
    }>();
    expect(row?.key).toContain("192.0.2.20");
    expect(row?.key).toContain("/sign-in/email");
    expect(row?.request_count).toBe(1);
    expect(row?.window_started_at).toMatch(UTC_ISO_SECOND);
    expect(row?.window_expires_at).toMatch(UTC_ISO_SECOND);
    expect(
      Date.parse(row?.window_expires_at ?? "") - Date.parse(row?.window_started_at ?? ""),
    ).toBe(60_000);
  });

  it("starts a new window once the previous one has ended", async () => {
    const ip = "192.0.2.30";
    for (let attempt = 0; attempt <= SIGN_IN_MAX_PER_WINDOW; attempt += 1) {
      await signIn(WRONG_PASSWORD, { ip });
    }
    expect((await signIn(WRONG_PASSWORD, { ip })).status).toBe(429);

    await env.DB.prepare(
      "UPDATE auth_rate_limit SET window_started_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-120 seconds'), window_expires_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-60 seconds')",
    ).run();

    expect((await signIn(WRONG_PASSWORD, { ip })).status).toBe(401);
    const row = await env.DB.prepare("SELECT request_count FROM auth_rate_limit").first<{
      request_count: number;
    }>();
    expect(row?.request_count).toBe(1);
  });

  it("decides concurrent requests atomically", async () => {
    const storage = createD1RateLimitStorage(env.DB, (key) => key);
    const rule = { window: 60, max: 3 };

    const decisions = await Promise.all(
      Array.from({ length: 10 }, () => storage.consume("concurrency-key", rule)),
    );

    expect(decisions.filter((decision) => decision.allowed)).toHaveLength(3);
    expect(decisions.filter((decision) => !decision.allowed)).toHaveLength(7);
  });
});

describe("rate-limit client identity (cf-connecting-ip only)", () => {
  it("ignores rotating X-Forwarded-For, X-Real-IP and True-Client-IP", async () => {
    for (let attempt = 1; attempt <= SIGN_IN_MAX_PER_WINDOW; attempt += 1) {
      const response = await signInWithHeaders({
        "cf-connecting-ip": "192.0.2.40",
        "X-Forwarded-For": `198.51.100.${attempt}`,
        "X-Real-IP": `198.51.100.${attempt + 50}`,
        "True-Client-IP": `198.51.100.${attempt + 100}`,
      });
      expect(response.status).toBe(401);
    }

    const limited = await signInWithHeaders({
      "cf-connecting-ip": "192.0.2.40",
      "X-Forwarded-For": "198.51.100.200",
      "X-Real-IP": "198.51.100.201",
      "True-Client-IP": "198.51.100.202",
    });
    expect(limited.status).toBe(429);
    expect(await rateLimitKeys()).toEqual(["192.0.2.40|/sign-in/email"]);
  });

  it("puts requests without cf-connecting-ip in one shared bucket despite spoofed headers", async () => {
    for (let attempt = 1; attempt <= SIGN_IN_MAX_PER_WINDOW; attempt += 1) {
      const response = await signInWithHeaders({
        "X-Forwarded-For": `198.51.100.${attempt}`,
        "X-Real-IP": `198.51.100.${attempt + 50}`,
        "True-Client-IP": `198.51.100.${attempt + 100}`,
      });
      expect(response.status).toBe(401);
    }

    const limited = await signInWithHeaders({ "X-Forwarded-For": "198.51.100.250" });
    expect(limited.status).toBe(429);
    expect(await countRows("auth_rate_limit")).toBe(1);
  });
});

describe("rate-limit key path normalization", () => {
  function getFromIp(path: string, ip: string): Promise<Response> {
    return exports.default.fetch(`${AUTH_ORIGIN}/api/auth${path}`, {
      headers: { "cf-connecting-ip": ip },
      redirect: "manual",
    });
  }

  it("limits reset-token guesses across distinct tokens in one D1 row", async () => {
    const ip = "192.0.2.50";
    for (let attempt = 1; attempt <= RESET_TOKEN_MAX_PER_WINDOW; attempt += 1) {
      const response = await getFromIp(
        `/reset-password/guess-token-${attempt}?callbackURL=/reset`,
        ip,
      );
      expect(response.status).not.toBe(429);
    }

    const limited = await getFromIp("/reset-password/guess-token-99?callbackURL=/reset", ip);
    expect(limited.status).toBe(429);
    expect(await rateLimitKeys()).toEqual([`${ip}|/reset-password/:token`]);
  });

  it("collapses unknown /api/auth paths into one bucket per client IP", async () => {
    const ip = "192.0.2.60";
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await getFromIp(`/random-path-${attempt}/nested`, ip);
      expect(response.status).toBe(404);
    }

    expect(await rateLimitKeys()).toEqual([`${ip}|${UNKNOWN_AUTH_PATH_BUCKET}`]);
    const row = await env.DB.prepare("SELECT request_count FROM auth_rate_limit").first<{
      request_count: number;
    }>();
    expect(row?.request_count).toBe(5);
  });

  it("keeps static routes, collapses parameterised routes and buckets the rest", () => {
    const normalize = createRateLimitKeyNormalizer(() => [
      "/sign-in/email",
      "/get-session",
      "/reset-password",
      "/reset-password/:token",
      "/callback/:id",
    ]);

    expect(normalize("192.0.2.1|/sign-in/email")).toBe("192.0.2.1|/sign-in/email");
    expect(normalize("192.0.2.1|/reset-password")).toBe("192.0.2.1|/reset-password");
    expect(normalize("192.0.2.1|/reset-password/abc")).toBe("192.0.2.1|/reset-password/:token");
    expect(normalize("192.0.2.1|/reset-password/abc/extra")).toBe(
      `192.0.2.1|${UNKNOWN_AUTH_PATH_BUCKET}`,
    );
    expect(normalize("2001:db8::|/callback/provider")).toBe("2001:db8::|/callback/:id");
    expect(normalize("no-trusted-ip|/sign-in/email/../x")).toBe(
      `no-trusted-ip|${UNKNOWN_AUTH_PATH_BUCKET}`,
    );
    expect(normalize("192.0.2.1|/get-session.")).toBe(`192.0.2.1|${UNKNOWN_AUTH_PATH_BUCKET}`);
  });
});
