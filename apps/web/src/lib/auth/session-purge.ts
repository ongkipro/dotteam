/**
 * Ephemeral auth cleanup (DEC-027): session rows whose expiry is more than
 * `30 days` in the past are deleted (revoked sessions are already deleted by
 * Better Auth), and rate-limit windows that have ended are dropped. Bounds use
 * DEC-029 `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` text, matching the stored
 * column format, in one D1 `batch()`.
 */

export const EXPIRED_SESSION_RETENTION_DAYS = 30;

export interface AuthPurgeResult {
  sessionsDeleted: number;
  rateLimitWindowsDeleted: number;
}

export async function purgeExpiredAuthRows(d1: D1Database): Promise<AuthPurgeResult> {
  const [sessions, rateLimits] = await d1.batch([
    d1
      .prepare(
        "DELETE FROM session WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?)",
      )
      .bind(`-${EXPIRED_SESSION_RETENTION_DAYS} days`),
    d1.prepare(
      "DELETE FROM auth_rate_limit WHERE window_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
    ),
  ]);
  return {
    sessionsDeleted: sessions?.meta.changes ?? 0,
    rateLimitWindowsDeleted: rateLimits?.meta.changes ?? 0,
  };
}
