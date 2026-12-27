import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
} from "@playwright/test";
import { E2E_ORIGIN, E2E_OWNER } from "../../../playwright.config";
import { E2E_STATE_PATH } from "./e2e-instance";

// Personas for browser suites (TASK-037 `session-*` helpers). Everything is
// synthetic (`example.test`) and goes through the Worker's own HTTP routes,
// except the two state changes no Batch 01 endpoint offers yet (member status
// and session revocation), which write the local e2e D1 directly.

const execFileAsync = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WRANGLER_BIN = path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
/** `persistState` path of `vite preview --mode e2e` (vite.config.ts, prepare-state.mjs). */
const E2E_STATE_DIR = path.join(WEB_ROOT, E2E_STATE_PATH);

export type PersonaRole = "owner" | "director" | "cto" | "staff";

export interface Persona {
  email: string;
  name: string;
  password: string;
  role: PersonaRole;
}

export const OWNER_PERSONA: Persona = { ...E2E_OWNER, role: "owner" };

/**
 * A fresh client IP from the 198.18.0.0/15 benchmark range. The local Worker
 * takes `cf-connecting-ip` from the request (on Cloudflare the edge sets it),
 * so each caller gets its own Better Auth rate-limit bucket and one suite's
 * sign-ins cannot exhaust another's.
 */
export function syntheticClientIp(): string {
  return `198.${randomInt(18, 20)}.${randomInt(0, 256)}.${randomInt(1, 255)}`;
}

/** Gives every later browser and `context.request` call one fresh synthetic client IP. */
export async function useSyntheticClientIp(context: BrowserContext): Promise<string> {
  const ip = syntheticClientIp();
  await context.setExtraHTTPHeaders({ "cf-connecting-ip": ip });
  return ip;
}

function authHeaders(ip = syntheticClientIp()): Record<string, string> {
  return { Origin: E2E_ORIGIN, "cf-connecting-ip": ip };
}

async function signInOn(api: APIRequestContext, persona: Persona): Promise<void> {
  const response = await api.post("/api/auth/sign-in/email", {
    headers: authHeaders(),
    data: { email: persona.email, password: persona.password },
  });
  expect(response.status(), `sign-in of ${persona.email}`).toBe(200);
}

/** Signs `persona` in inside a browser context: its pages share the session cookie. */
export async function signInPersona(context: BrowserContext, persona: Persona): Promise<void> {
  await signInOn(context.request, persona);
}

/** A standalone API client signed in as `persona`; dispose it after use. */
export async function openPersonaApi(persona: Persona): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: E2E_ORIGIN });
  await signInOn(api, persona);
  return api;
}

/** `GET /api/v1/me` user id of a signed-in API client. */
export async function userIdOf(api: APIRequestContext): Promise<string> {
  const response = await api.get("/api/v1/me");
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { user: { id: string } };
  return body.user.id;
}

/** Owner-issued invitation (`/api/auth/invitation/create`); returns the hand-off URL. */
export async function createInvitationUrl(
  owner: APIRequestContext,
  invitee: { email: string; role: Exclude<PersonaRole, "owner"> },
): Promise<string> {
  const response = await owner.post("/api/auth/invitation/create", {
    headers: authHeaders(),
    data: invitee,
  });
  expect(response.status(), `invitation for ${invitee.email}`).toBe(200);
  const body = (await response.json()) as { acceptUrl: string };
  return body.acceptUrl;
}

/** The fragment token of an invitation or recovery hand-off URL. */
export function handOffToken(handOffUrl: string): string {
  const token = new URLSearchParams(new URL(handOffUrl).hash.slice(1)).get("token");
  if (!token) {
    throw new Error("hand-off URL has no #token fragment");
  }
  return token;
}

/** A new, unused synthetic persona (not yet invited). */
export function newPersona(role: Exclude<PersonaRole, "owner"> = "staff"): Persona {
  const id = randomUUID().slice(0, 8);
  return {
    email: `member-${id}@example.test`,
    name: `Synthetic Member ${id}`,
    password: `e2e-only-member-password-${id}`,
    role,
  };
}

/**
 * Creates an active invited member through the owner's API: the owner issues
 * the invitation and the invitee accepts it over `/api/auth/invitation/accept`.
 */
export async function createInvitedMember(
  role: Exclude<PersonaRole, "owner"> = "staff",
): Promise<Persona> {
  const persona = newPersona(role);
  const owner = await openPersonaApi(OWNER_PERSONA);
  try {
    const acceptUrl = await createInvitationUrl(owner, { email: persona.email, role });
    const accepted = await owner.post("/api/auth/invitation/accept", {
      headers: authHeaders(),
      data: { token: handOffToken(acceptUrl), name: persona.name, password: persona.password },
    });
    expect(accepted.status(), `acceptance of ${persona.email}`).toBe(200);
  } finally {
    await owner.dispose();
  }
  return persona;
}

/** Owner-issued recovery link (`/api/auth/recovery/issue`) for another member. */
export async function issueRecoveryUrl(owner: APIRequestContext, userId: string): Promise<string> {
  const response = await owner.post("/api/auth/recovery/issue", {
    headers: authHeaders(),
    data: { userId },
  });
  expect(response.status(), "recovery issue").toBe(200);
  const body = (await response.json()) as { resetUrl: string };
  return body.resetUrl;
}

/** POSTs a Better Auth route from a fixed client IP (to fill its rate-limit bucket). */
export function postAuthFrom(
  api: APIRequestContext,
  ip: string,
  authPath: string,
  data: Record<string, string>,
) {
  return api.post(`/api/auth${authPath}`, { headers: authHeaders(ip), data });
}

const SYNTHETIC_EMAIL = /^[a-z0-9.+-]+@example\.test$/;

async function executeOnE2eState(sql: string): Promise<void> {
  await execFileAsync(
    process.execPath,
    [WRANGLER_BIN, "d1", "execute", "DB", "--local", "--persist-to", E2E_STATE_DIR, "--command", sql],
    { cwd: WEB_ROOT },
  );
}

function userIdSubquery(email: string): string {
  if (!SYNTHETIC_EMAIL.test(email)) {
    throw new Error(`only synthetic example.test emails are allowed: ${email}`);
  }
  return `(SELECT id FROM user WHERE email = '${email}')`;
}

/**
 * Sets a member's status in the local e2e D1 (suspension arrives as an API in
 * TASK-051). The Worker re-reads membership on every request, so the next
 * request carrying that member's cookie sees it.
 */
export async function setMemberStatus(
  persona: Persona,
  status: "active" | "suspended" | "removed",
): Promise<void> {
  await executeOnE2eState(
    `UPDATE member SET status = '${status}' WHERE user_id = ${userIdSubquery(persona.email)}`,
  );
}

/** Deletes every session row of a member in the local e2e D1 (server-side revocation). */
export async function revokeSessions(persona: Persona): Promise<void> {
  await executeOnE2eState(`DELETE FROM session WHERE user_id = ${userIdSubquery(persona.email)}`);
}
