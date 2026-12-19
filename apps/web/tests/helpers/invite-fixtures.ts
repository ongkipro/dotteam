import { env } from "cloudflare:workers";
import { expect } from "vitest";
import {
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  postAuth,
  resetAuthTables,
  signIn,
} from "./auth-fixtures";

// Synthetic identities only (public repository).
export const TEST_INVITEE = {
  email: "invitee@dotteam.test",
  name: "Synthetic Invitee",
  password: "synthetic-invitee-passphrase-1",
} as const;

export const OWNER_CREDENTIALS = { email: TEST_OWNER.email, password: TEST_OWNER.password };

let ipCounter = 0;
/** A fresh client IP per call keeps each request in its own rate-limit bucket. */
export function nextInviteTestIp(): string {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

/** Empties the invitation table, then the TASK-007 identity tables. */
export async function resetInviteTables(): Promise<void> {
  await env.DB.prepare("DELETE FROM invitation").run();
  await resetAuthTables();
}

/** Fresh identity tables with a bootstrapped owner. */
export async function setUpOwner(): Promise<string> {
  await resetInviteTables();
  const result = await bootstrapTestOwner();
  if (!result.ok) throw new Error("owner bootstrap failed");
  return result.userId;
}

export async function signedInCookie(credentials: {
  email: string;
  password: string;
}): Promise<string> {
  const response = await signIn(credentials, { ip: nextInviteTestIp() });
  expect(response.status).toBe(200);
  return cookieHeaderFrom(response);
}

export function createInvitationRequest(
  cookie: string,
  body: unknown,
  options: { origin?: string } = {},
): Promise<Response> {
  return postAuth("/invitation/create", body, { ip: nextInviteTestIp(), cookie, ...options });
}

export function acceptInvitationRequest(
  body: unknown,
  options: { ip?: string; origin?: string; cookie?: string } = {},
): Promise<Response> {
  return postAuth("/invitation/accept", body, {
    ip: options.ip ?? nextInviteTestIp(),
    origin: options.origin,
    cookie: options.cookie,
  });
}

/** Reads the token from a `#token=` hand-off URL fragment. */
export function tokenFromHandOffUrl(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
  if (!token) throw new Error("hand-off URL carries no token");
  return token;
}

export interface CreatedInvitation {
  id: string;
  token: string;
  acceptUrl: string;
  expiresAt: string;
}

/** Creates an invitation as the signed-in owner and returns its hand-off token. */
export async function createInvitationAsOwner(
  ownerCookie: string,
  email: string,
  role: "director" | "cto" | "staff",
): Promise<CreatedInvitation> {
  const response = await createInvitationRequest(ownerCookie, { email, role });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    invitation: { id: string; expiresAt: string };
    acceptUrl: string;
  };
  return {
    id: body.invitation.id,
    acceptUrl: body.acceptUrl,
    expiresAt: body.invitation.expiresAt,
    token: tokenFromHandOffUrl(body.acceptUrl),
  };
}

/** Invites and accepts a member with `role`; returns their credentials. */
export async function inviteAndAcceptMember(
  ownerCookie: string,
  role: "director" | "cto" | "staff",
  identity: { email: string; name: string; password: string },
): Promise<{ email: string; password: string }> {
  const { token } = await createInvitationAsOwner(ownerCookie, identity.email, role);
  const accepted = await acceptInvitationRequest({
    token,
    name: identity.name,
    password: identity.password,
  });
  expect(accepted.status).toBe(200);
  return { email: identity.email, password: identity.password };
}

export async function userIdByEmail(email: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM user WHERE email = ?")
    .bind(email)
    .first<{ id: string }>();
  if (!row) throw new Error(`no user ${email}`);
  return row.id;
}

export async function auditActions(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT action FROM audit_event ORDER BY occurred_at, rowid",
  ).all<{ action: string }>();
  return results.map((row) => row.action);
}
