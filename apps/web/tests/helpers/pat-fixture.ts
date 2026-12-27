import { PAT_SCOPES, type PatScope, type PatTransportScope } from "@dotteam/shared/contracts/integrations";
import { env, exports } from "cloudflare:workers";
import { generatePatToken, hashPatToken, patDisplayPrefix } from "../../src/lib/auth/pat-token";
import { AUTH_ORIGIN } from "./auth-fixtures";

// Synthetic personal access tokens (TASK-123), written with direct SQL so a
// test can also seed a revoked or expired one.

export interface PatSeed {
  userId: string;
  scopes?: readonly PatScope[];
  transportScope?: PatTransportScope;
  /** `expired` was valid for 30 days and ended a day ago (the expiry CHECK needs a past `created_at`). */
  state?: "active" | "expired" | "revoked";
}

export interface SeededPat {
  id: string;
  token: string;
}

const at = (daysFromNow: number) => new Date(Date.now() + daysFromNow * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");

export async function patInsert(seed: PatSeed): Promise<{ pat: SeededPat; statement: D1PreparedStatement }> {
  const { userId, scopes = PAT_SCOPES, transportScope = "both", state = "active" } = seed;
  const pat = { id: crypto.randomUUID(), token: generatePatToken() };
  const revoked = state === "revoked";
  const statement = env.DB.prepare(
    `INSERT INTO personal_access_token (id, token_hash, token_prefix, label, user_id, transport_scope, scopes_json, status,
       expires_at, created_at, updated_at, created_by_user_id, revoked_at, revoked_by_user_id, revoke_reason)
     VALUES (?, ?, ?, 'Synthetic token', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    pat.id,
    await hashPatToken(pat.token),
    patDisplayPrefix(pat.token),
    userId,
    transportScope,
    JSON.stringify(scopes),
    revoked ? "revoked" : "active",
    at(state === "expired" ? -1 : 29),
    at(state === "expired" ? -31 : -1),
    at(-1),
    userId,
    revoked ? at(0) : null,
    revoked ? userId : null,
    revoked ? "Synthetic revocation" : null,
  );
  return { pat, statement };
}

export async function insertPat(seed: PatSeed): Promise<SeededPat> {
  const { pat, statement } = await patInsert(seed);
  await statement.run();
  return pat;
}

export interface PatRowState {
  status: string;
  version: number;
  last_mutation_id: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by_user_id: string | null;
  revoke_reason: string | null;
  updated_at: string;
}

export async function readPat(id: string): Promise<PatRowState> {
  const row = await env.DB.prepare(
    `SELECT status, version, last_mutation_id, last_used_at, revoked_at, revoked_by_user_id, revoke_reason, updated_at
     FROM personal_access_token WHERE id = ?`,
  )
    .bind(id)
    .first<PatRowState>();
  if (row === null) {
    throw new Error(`token ${id} missing`);
  }
  return row;
}

export interface PatRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Calls the Worker with `Authorization: Bearer <token>`, as a terminal does: no cookie and no `Origin`. */
export function patApi(token: string, path: string, options: PatRequestOptions = {}): Promise<Response> {
  const { method = "GET", body, headers = {} } = options;
  const hasBody = method !== "GET" && method !== "HEAD";
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(hasBody ? { "Content-Type": "application/json", "Idempotency-Key": `pat-${crypto.randomUUID()}` } : {}),
      ...headers,
    },
    body: hasBody ? JSON.stringify(body ?? {}) : undefined,
  });
}
