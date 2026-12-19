import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { purgeExpiredAuthRows } from "../../src/lib/auth/session-purge";
import { bootstrapTestOwner, resetAuthTables } from "../helpers/auth-fixtures";

let ownerId = "";

beforeEach(async () => {
  await resetAuthTables();
  const result = await bootstrapTestOwner();
  if (!result.ok) throw new Error("owner bootstrap failed");
  ownerId = result.userId;
});

function insertSession(id: string, expiresAtModifier: string): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO session (id, token, user_id, expires_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?))",
  ).bind(id, `token-${id}`, ownerId, expiresAtModifier);
}

describe("expired auth row purge (DEC-027)", () => {
  it("deletes sessions expired more than 30 days ago and keeps the rest", async () => {
    await env.DB.batch([
      insertSession("expired-31-days", "-31 days"),
      insertSession("expired-29-days", "-29 days"),
      insertSession("active", "+7 days"),
    ]);

    const result = await purgeExpiredAuthRows(env.DB);

    expect(result.sessionsDeleted).toBe(1);
    const { results } = await env.DB.prepare("SELECT id FROM session ORDER BY id").all<{
      id: string;
    }>();
    expect(results.map((row) => row.id)).toEqual(["active", "expired-29-days"]);
  });

  it("deletes ended rate-limit windows only", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO auth_rate_limit (key, request_count, window_started_at, window_expires_at) VALUES ('ended', 3, strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 minutes'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minutes'))",
      ),
      env.DB.prepare(
        "INSERT INTO auth_rate_limit (key, request_count, window_started_at, window_expires_at) VALUES ('open', 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+1 minutes'))",
      ),
    ]);

    const result = await purgeExpiredAuthRows(env.DB);

    expect(result.rateLimitWindowsDeleted).toBe(1);
    const { results } = await env.DB.prepare("SELECT key FROM auth_rate_limit").all<{
      key: string;
    }>();
    expect(results.map((row) => row.key)).toEqual(["open"]);
  });

  it("rejects a non-canonical session timestamp at the database (DEC-029)", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO session (id, token, user_id, expires_at) VALUES ('bad', 'bad-token', ?, '2026-12-20 00:00:00')",
      )
        .bind(ownerId)
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
  });
});
