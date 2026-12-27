import { env, exports } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "../../src/lib/auth/create-auth";
import { apiError, assignRequestId } from "../../worker/api-error";
import type { WorkerEnv } from "../../worker/auth";
import worker from "../../worker/index";
import { REQUEST_ID_PATTERN, expectApiError } from "../helpers/api-envelope";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  getApi,
  resetAuthTables,
  signIn,
} from "../helpers/auth-fixtures";

// TASK-035: one error envelope and a fresh `X-Request-Id` on every private
// route class; Better Auth bodies under `/api/auth/*` stay unchanged.

const ME_PATH = "/api/v1/me";

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `192.0.2.${ipCounter}`;
}

async function signedInOwnerCookie(): Promise<string> {
  const response = await signIn(
    { email: TEST_OWNER.email, password: TEST_OWNER.password },
    { ip: nextIp() },
  );
  expect(response.status).toBe(200);
  return cookieHeaderFrom(response);
}

/** Calls the Worker with an `env` override, as the deployed entry point would. */
async function callWorker(
  request: Request<unknown, IncomingRequestCfProperties>,
  overrides: Partial<Env> = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, { ...env, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/** A D1 binding whose every call fails with driver text naming SQL and tables. */
function failingDb(): D1Database {
  const fail = (): never => {
    throw new Error(
      "D1_ERROR: no such table: member: SQLITE_ERROR SELECT user_id, role, status FROM member WHERE user_id = ?",
    );
  };
  return {
    prepare: fail,
    batch: fail,
    exec: fail,
    dump: fail,
    withSession: fail,
  } as unknown as D1Database;
}

beforeEach(async () => {
  await resetAuthTables();
  const result = await bootstrapTestOwner();
  expect(result.ok).toBe(true);
});

describe("X-Request-Id on private route classes", () => {
  it.each([
    "/api/health",
    "/api/unknown",
    "/api/auth/get-session",
    ME_PATH,
    "/mcp",
    "/.well-known/oauth-protected-resource",
    "/files/file-1",
  ])("sends a fresh UUID request ID on %s", async (path) => {
    const first = await getApi(path);
    const second = await getApi(path);

    const firstId = first.headers.get("x-request-id");
    const secondId = second.headers.get("x-request-id");
    expect(firstId).toMatch(REQUEST_ID_PATTERN);
    expect(secondId).toMatch(REQUEST_ID_PATTERN);
    expect(firstId).not.toBe(secondId);
  });

  it("never reuses a client-sent X-Request-Id", async () => {
    const clientId = "11111111-1111-4111-8111-111111111111";

    const response = await exports.default.fetch(`${AUTH_ORIGIN}/api/unknown`, {
      headers: { "X-Request-Id": clientId },
    });

    const body = await expectApiError(response, 404, "NOT_FOUND");
    expect(body.requestId).not.toBe(clientId);
  });

  it("adds a fresh server request ID to the share-link denial, never the client's", async () => {
    const clientId = "client-chosen-share-id";
    const response = await exports.default.fetch(`${AUTH_ORIGIN}/p/synthetic-token`, {
      headers: { "X-Request-Id": clientId },
    });

    expect(response.status).toBe(404);
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(requestId).not.toBe(clientId);
  });
});

describe("error envelope", () => {
  it("answers 401 AUTH_REQUIRED without a session", async () => {
    await expectApiError(await getApi(ME_PATH), 401, "AUTH_REQUIRED");
  });

  it("answers 403 FORBIDDEN for a suspended member", async () => {
    const cookie = await signedInOwnerCookie();
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();

    await expectApiError(await getApi(ME_PATH, cookie), 403, "FORBIDDEN");
  });

  it("keeps the ORIGIN_MISMATCH reason on a cross-site write", async () => {
    const cookie = await signedInOwnerCookie();

    const response = await exports.default.fetch(`${AUTH_ORIGIN}/api/v1/files/file-1`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: "https://attacker.example" },
    });

    await expectApiError(response, 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
  });

  it.each(["/api", "/api/unknown", "/.well-known/unknown-thing"])(
    "answers 404 NOT_FOUND on %s",
    async (path) => {
      await expectApiError(await getApi(path), 404, "NOT_FOUND");
    },
  );

  it("answers 401 AUTH_REQUIRED on /mcp/session without a token, before the 404 behind its gate (TASK-123)", async () => {
    await expectApiError(await getApi("/mcp/session"), 401, "AUTH_REQUIRED");
    await expectApiError(await getApi("/mcp/session", await signedInOwnerCookie()), 401, "AUTH_REQUIRED");
  });

  it("answers 404 NOT_FOUND for an unknown file of an active member", async () => {
    const cookie = await signedInOwnerCookie();

    await expectApiError(await getApi(`/files/${crypto.randomUUID()}`, cookie), 404, "NOT_FOUND");
  });

  it("answers 404 NOT_FOUND for auth on another origin", async () => {
    const response = await exports.default.fetch("https://other-host.test/api/auth/get-session");

    await expectApiError(response, 404, "NOT_FOUND");
  });

  it("answers 422 VALIDATION_FAILED with the upload reason", async () => {
    const cookie = await signedInOwnerCookie();
    const url = new URL(`${AUTH_ORIGIN}/api/v1/files`);
    url.searchParams.set("filename", " leading-space.png");

    const response = await exports.default.fetch(url, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: AUTH_ORIGIN,
        "Content-Type": "application/octet-stream",
        "Content-Length": "4",
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });

    await expectApiError(response, 422, "VALIDATION_FAILED", { reason: "FILENAME_INVALID" });
  });

  it("answers 503 TEMPORARILY_UNAVAILABLE without SQL text when D1 fails", async () => {
    const cookie = await signedInOwnerCookie();

    const response = await callWorker(
      new Request(`${AUTH_ORIGIN}${ME_PATH}`, { headers: { Cookie: cookie } }),
      { DB: failingDb() },
    );

    const raw = await response.clone().text();
    await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(raw).not.toMatch(/D1_ERROR|SQLITE|SELECT|member|user_id/);
  });

  it("answers 503 for an unexpected handler error without its text", async () => {
    // `createAuth` throws inside the `/api/auth/*` handler for an unusable
    // secret; the error handler must not echo the exception message.
    const response = await callWorker(new Request(`${AUTH_ORIGIN}/api/auth/get-session`), {
      BETTER_AUTH_SECRET: "",
    });

    const raw = await response.clone().text();
    await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(raw).not.toMatch(/BETTER_AUTH_SECRET|32 characters/i);
  });

  it("omits an empty fieldErrors object from the envelope", async () => {
    const app = new Hono<WorkerEnv>();
    app.use("/api/*", assignRequestId);
    app.get("/api/v1/probe", (c) => apiError(c, "VALIDATION_FAILED", { fieldErrors: {} }));

    const response = await app.request(`${AUTH_ORIGIN}/api/v1/probe`, {}, env);

    await expectApiError(response, 422, "VALIDATION_FAILED");
  });

  it("keeps the GET /api/v1/me success shape", async () => {
    const cookie = await signedInOwnerCookie();

    const response = await getApi(ME_PATH, cookie);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toMatch(REQUEST_ID_PATTERN);
    expect(await response.json()).toEqual({
      ok: true,
      user: { id: expect.any(String), email: TEST_OWNER.email, name: TEST_OWNER.name },
      membership: { role: "owner", status: "active" },
    });
  });
});

describe("Better Auth bodies under /api/auth/*", () => {
  function signInRequest(body: unknown, ip: string, origin = AUTH_ORIGIN): Request {
    return new Request(`${AUTH_ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, "cf-connecting-ip": ip },
      body: JSON.stringify(body),
    });
  }

  it.each([
    ["a wrong password", { email: TEST_OWNER.email, password: "wrong-synthetic-passphrase" }, AUTH_ORIGIN],
    ["a foreign Origin", { email: TEST_OWNER.email, password: TEST_OWNER.password }, "https://attacker.example"],
  ] as const)("passes the Better Auth error body for %s through unchanged", async (_label, credentials, origin) => {
    const viaWorker = await exports.default.fetch(signInRequest(credentials, nextIp(), origin));
    const direct = await createAuth(env).handler(signInRequest(credentials, nextIp(), origin));

    expect(viaWorker.status).toBe(direct.status);
    expect(viaWorker.status).toBeGreaterThanOrEqual(400);
    const workerBody = (await viaWorker.json()) as Record<string, unknown>;
    expect(workerBody).toEqual(await direct.json());
    expect(workerBody).not.toHaveProperty("ok");
    expect(workerBody).not.toHaveProperty("requestId");
    expect(viaWorker.headers.get("x-request-id")).toMatch(REQUEST_ID_PATTERN);
  });
});
