import { env, exports } from "cloudflare:workers";
import {
  bootstrapOwner,
  type BootstrapOwnerInput,
  type BootstrapOwnerResult,
} from "../../src/lib/auth/bootstrap-owner";
import { createAuth } from "../../src/lib/auth/create-auth";

// Synthetic identities only (public repository).
export const TEST_OWNER: BootstrapOwnerInput = {
  email: "owner@dotteam.test",
  name: "Synthetic Owner",
  password: "synthetic-owner-passphrase-1",
};

/** The serving origin the tests configure as BETTER_AUTH_URL. */
export const AUTH_ORIGIN = new URL(env.BETTER_AUTH_URL).origin;

// The Workers Vitest plugin shares one local D1 across the tests of a file.
// Children before parents because D1 enforces foreign keys.
const AUTH_TABLES_CHILD_FIRST = [
  "audit_event",
  "mutation_receipt",
  "member",
  "session",
  "account",
  "verification",
  "auth_rate_limit",
  "user",
] as const;

export async function resetAuthTables(): Promise<void> {
  await env.DB.batch(
    AUTH_TABLES_CHILD_FIRST.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
}

/** Runs the controlled bootstrap with Better Auth's own password hasher. */
export async function bootstrapTestOwner(
  input: BootstrapOwnerInput = TEST_OWNER,
): Promise<BootstrapOwnerResult> {
  const context = await createAuth(env).$context;
  return bootstrapOwner(env.DB, input, {
    hashPassword: (password) => context.password.hash(password),
  });
}

export interface AuthRequestOptions {
  /** Client IP the Cloudflare edge would set; isolates rate-limit buckets. */
  ip: string;
  origin?: string;
  cookie?: string;
}

function authHeaders({ ip, origin = AUTH_ORIGIN, cookie }: AuthRequestOptions): Headers {
  const headers = new Headers({
    "Content-Type": "application/json",
    Origin: origin,
    "cf-connecting-ip": ip,
  });
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  return headers;
}

/** POSTs JSON to a Worker path on the configured serving origin. */
export function postJson(
  path: string,
  body: unknown,
  options: AuthRequestOptions,
): Promise<Response> {
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method: "POST",
    headers: authHeaders(options),
    body: JSON.stringify(body),
  });
}

/** POSTs JSON to a Better Auth route below `/api/auth`. */
export function postAuth(
  path: string,
  body: unknown,
  options: AuthRequestOptions,
): Promise<Response> {
  return postJson(`/api/auth${path}`, body, options);
}

export function signIn(
  credentials: { email: string; password: string },
  options: AuthRequestOptions,
): Promise<Response> {
  return postAuth("/sign-in/email", credentials, options);
}

/** `name=value` pairs from Set-Cookie, ready for a Cookie request header. */
export function cookieHeaderFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

export function getApi(path: string, cookie?: string): Promise<Response> {
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

export async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS value FROM ${table}`).first<{
    value: number;
  }>();
  return row?.value ?? 0;
}
