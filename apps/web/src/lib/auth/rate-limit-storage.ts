/**
 * Better Auth `rateLimit.customStorage` backed by the D1 `auth_rate_limit`
 * table (DEC-032). Per-isolate memory does not hold across Worker requests, so
 * every decision is one atomic SQLite UPSERT: a fixed window per key starts on
 * the first request, every request inside it increments the counter, and the
 * request is allowed while the counter is at most `rule.max`. Window bounds are
 * DEC-029 `strftime('%Y-%m-%dT%H:%M:%SZ', ...)` text.
 */

export interface RateLimitRule {
  window: number;
  max: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfter: number | null;
}

interface ConsumeRow {
  request_count: number;
  retry_after_seconds: number;
}

const CONSUME_SQL = `INSERT INTO auth_rate_limit (key, request_count, window_started_at, window_expires_at)
VALUES (?1, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?2))
ON CONFLICT (key) DO UPDATE SET
  request_count = CASE
    WHEN auth_rate_limit.window_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now') THEN 1
    ELSE auth_rate_limit.request_count + 1
  END,
  window_started_at = CASE
    WHEN auth_rate_limit.window_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now') THEN excluded.window_started_at
    ELSE auth_rate_limit.window_started_at
  END,
  window_expires_at = CASE
    WHEN auth_rate_limit.window_expires_at <= strftime('%Y-%m-%dT%H:%M:%SZ', 'now') THEN excluded.window_expires_at
    ELSE auth_rate_limit.window_expires_at
  END
RETURNING
  request_count,
  CAST(strftime('%s', window_expires_at) - strftime('%s', 'now') AS INTEGER) AS retry_after_seconds`;

/** Shared per-IP bucket for every path that is not a mounted auth route. */
export const UNKNOWN_AUTH_PATH_BUCKET = "__other__" as const;

/**
 * Maps Better Auth's `${ip}|${path}` rate-limit key to a bounded bucket key,
 * so one client IP can create at most one D1 row per mounted route:
 * - a static route path (`/sign-in/email`) is kept;
 * - a path matching a parameterised route collapses to the route pattern
 *   (`/reset-password/<token>` becomes `/reset-password/:token`);
 * - any other path collapses into {@link UNKNOWN_AUTH_PATH_BUCKET}.
 * `routePaths` is read on first use, because the route list is only known
 * once the Better Auth instance that owns this storage exists.
 */
export function createRateLimitKeyNormalizer(
  routePaths: () => readonly string[],
): (key: string) => string {
  let routes:
    | { staticPaths: ReadonlySet<string>; patterns: { path: string; regex: RegExp }[] }
    | undefined;

  const compile = () => {
    const staticPaths = new Set<string>();
    const patterns: { path: string; regex: RegExp }[] = [];
    for (const path of routePaths()) {
      const segments = path.split("/");
      if (!segments.some((segment) => segment.startsWith(":"))) {
        staticPaths.add(path);
        continue;
      }
      const source = segments
        .map((segment) =>
          segment.startsWith(":") ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        )
        .join("/");
      patterns.push({ path, regex: new RegExp(`^${source}$`) });
    }
    return { staticPaths, patterns };
  };

  return (key) => {
    routes ??= compile();
    const separator = key.indexOf("|");
    // Better Auth keys are `${ip}|${path}`; an IP never contains `|`.
    const ip = separator === -1 ? "" : key.slice(0, separator);
    const path = separator === -1 ? key : key.slice(separator + 1);
    if (routes.staticPaths.has(path)) {
      return `${ip}|${path}`;
    }
    const pattern = routes.patterns.find(({ regex }) => regex.test(path));
    return `${ip}|${pattern ? pattern.path : UNKNOWN_AUTH_PATH_BUCKET}`;
  };
}

export function createD1RateLimitStorage(
  d1: D1Database,
  toBucketKey: (key: string) => string,
) {
  return {
    async consume(key: string, rule: RateLimitRule): Promise<RateLimitDecision> {
      if (!Number.isSafeInteger(rule.window) || rule.window < 1) {
        throw new RangeError(`rate-limit window must be a positive integer, got ${rule.window}`);
      }
      const row = await d1
        .prepare(CONSUME_SQL)
        .bind(toBucketKey(key), `+${rule.window} seconds`)
        .first<ConsumeRow>();
      if (!row) {
        throw new Error("auth_rate_limit UPSERT returned no row");
      }
      if (row.request_count <= rule.max) {
        return { allowed: true, retryAfter: null };
      }
      return { allowed: false, retryAfter: Math.max(1, row.retry_after_seconds) };
    },
  };
}
