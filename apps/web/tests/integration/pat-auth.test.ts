/// <reference types="vite/client" />
import {
  DRY_RUN_ROUTES,
  INTEGRATION_REJECTION_REASONS,
  PAT_SCOPES,
  PAT_SCOPE_ROUTES,
  meResponseSchema,
  patRouteAccess,
  type PatScope,
} from "@dotteam/shared/contracts/integrations";
import { TASK_FLOW_REJECTION_REASONS } from "@dotteam/shared/contracts/tasks";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPatToken } from "../../src/lib/auth/pat-token";
import { requireActiveMember, type WorkerEnv } from "../../worker/auth";
import { COORD_UPDATES, type CoordinationApiMember } from "../helpers/coordination-fixture";
import worker from "../../worker/index";
import workerIndexSource from "../../worker/index.ts?raw";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  isolationApi,
  isolationEffectCounts,
  isolationVersionOf,
  isolationVersionSum,
  resetIsolationRows,
  setIsolationMemberStatus,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { ISOLATION_ROUTES, isolationRouteKey, type IsolationRoute } from "../helpers/isolation-routes";
import { insertPat, patApi, readPat, type SeededPat } from "../helpers/pat-fixture";

// TASK-123 token gate (AC-02, AC-11, AC-INT-02, `B05-L1-04`–`06`): a token is
// judged on every request from D1, never falls back to a cookie, opens only
// the routes its scopes map, and leaves nothing behind when it is refused.

let fixture: IsolationFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await resetIntegrationTables();
  await resetIsolationRows(fixture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const ME = "/api/v1/me";
const sharedTasks = () => `/api/v1/projects/${fixture.shared.projectId}/tasks`;
const { dryRunInvalid, dryRunUnsupported } = INTEGRATION_REJECTION_REASONS;

/** Everything a refused token request must leave unchanged. */
async function storedState(...tokens: SeededPat[]): Promise<unknown> {
  return {
    counts: await isolationEffectCounts(),
    versions: await isolationVersionSum(),
    tokens: await Promise.all(tokens.map((pat) => readPat(pat.id))),
  };
}

/** `run` against an unchanged database: same rows, versions and token columns before and after. */
async function expectNoWrite(tokens: SeededPat[], run: () => Promise<unknown>): Promise<void> {
  const before = await storedState(...tokens);
  await run();
  expect(await storedState(...tokens)).toEqual(before);
}

/** Runs one request through the Worker with a D1 binding that records every statement it prepares. */
async function withRecordedD1(
  request: Request,
  failWhen: (sql: string) => boolean = () => false,
): Promise<{ response: Response; statements: string[] }> {
  const statements: string[] = [];
  const db = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => {
          statements.push(sql);
          if (failWhen(sql)) {
            throw new Error("synthetic D1 failure");
          }
          return target.prepare(sql);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    request as Parameters<typeof worker.fetch>[0],
    { ...env, DB: db },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { response, statements };
}

function sendRouteWithToken(token: string, entry: IsolationRoute): Promise<Response> {
  return patApi(token, entry.path(fixture.shared), { method: entry.method, body: entry.body?.(fixture.shared) });
}

/** Only its author edits or posts an update, whatever a token's scopes. */
const AUTHOR_ONLY_ROUTES: readonly string[] = ["PATCH /api/v1/updates/:updateId", "POST /api/v1/updates/:updateId/post"];

async function sharedUpdateAuthor(): Promise<string> {
  const row = await env.DB.prepare("SELECT author_user_id AS id FROM project_update WHERE id = ?")
    .bind(fixture.shared.updateId)
    .first<{ id: string }>();
  if (row === null) throw new Error("the shared update is missing");
  return row.id;
}

/** Everything logged through `spy`, error objects included, as one text. */
function loggedText(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls
    .flat()
    .map((value) => (value instanceof Error ? `${value.message} ${value.stack ?? ""}` : (JSON.stringify(value) ?? "")))
    .join("\n");
}

async function expectNoCredentialIn(text: string, pat: SeededPat): Promise<void> {
  expect(text).not.toContain(pat.token);
  expect(text).not.toContain(await hashPatToken(pat.token));
}

describe("a valid token", () => {
  it.each(["cli", "both"] as const)("reads GET /me with %s: its member, scopes and expiry only", async (transportScope) => {
    const pat = await insertPat({ userId: fixture.deliveryStaff.userId, scopes: ["client:preview"], transportScope });
    const response = await patApi(pat.token, ME);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    const body = meResponseSchema.parse(await response.json());
    const stored = await env.DB.prepare("SELECT expires_at FROM personal_access_token WHERE id = ?")
      .bind(pat.id)
      .first<{ expires_at: string }>();
    expect(body).toEqual({
      ok: true,
      user: {
        id: fixture.deliveryStaff.userId,
        email: `${fixture.deliveryStaff.userId}@dotteam.test`,
        name: fixture.deliveryStaff.name,
      },
      membership: { role: "staff", status: "active" },
      pat: { scopes: ["client:preview"], expiresAt: stored?.expires_at },
    });
  });

  it("keeps the cookie answer of GET /me without a pat field", async () => {
    const body = await (await isolationApi(fixture.deliveryStaff, "GET", ME)).json();
    expect(meResponseSchema.parse(body).pat).toBeUndefined();
  });

  it("answers from one D1 read of the token and its member", async () => {
    const pat = await insertPat({ userId: fixture.deliveryStaff.userId });
    const { response, statements } = await withRecordedD1(
      new Request(`${AUTH_ORIGIN}${ME}`, { headers: { Authorization: `Bearer ${pat.token}` } }),
    );
    expect(response.status).toBe(200);
    expect(statements.filter((sql) => sql.trimStart().startsWith("SELECT"))).toHaveLength(1);
    expect(statements.join("\n")).not.toContain('"session"');
  });

  it("sees what its member sees now, not more", async () => {
    const pat = await insertPat({ userId: fixture.opsStaff.userId });
    await expectApiError(await patApi(pat.token, sharedTasks()), 404, "NOT_FOUND");
    const inside = await insertPat({ userId: fixture.deliveryStaff.userId });
    expect((await patApi(inside.token, sharedTasks())).status).toBe(200);
  });
});

describe("credentials that are refused", () => {
  it.each([
    ["no scheme", (token: string) => token],
    ["another scheme", (token: string) => `Basic ${token}`],
    ["a short token", (token: string) => `Bearer ${token.slice(0, -1)}`],
    ["a long token", (token: string) => `Bearer ${token}A`],
    ["another prefix", (token: string) => `Bearer abc_${token.slice(4)}`],
    ["an empty header", () => ""],
  ])("401 without one D1 statement for %s, also beside a valid cookie", async (_label, authorization) => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    for (const cookie of [undefined, fixture.owner.cookie]) {
      const headers = new Headers({ Authorization: authorization(pat.token) });
      if (cookie !== undefined) headers.set("Cookie", cookie);
      const { response, statements } = await withRecordedD1(new Request(`${AUTH_ORIGIN}${ME}`, { headers }));
      await expectApiError(response, 401, "AUTH_REQUIRED");
      expect(statements).toEqual([]);
    }
  });

  it("never falls back from an unknown token to a valid cookie", async () => {
    const unknown = `dtp_${"A".repeat(43)}`;
    expect((await isolationApi(fixture.owner, "GET", ME)).status).toBe(200);
    await expectApiError(await patApi(unknown, ME, { headers: { Cookie: fixture.owner.cookie } }), 401, "AUTH_REQUIRED");
  });

  it.each(["revoked", "expired", "suspended", "removed"] as const)(
    "never falls back from the %s token of a known member to a valid cookie",
    async (state) => {
      const { userId } = fixture.deliveryStaff;
      const pat = await insertPat({ userId, state: state === "revoked" || state === "expired" ? state : "active" });
      if (state === "suspended" || state === "removed") await setIsolationMemberStatus(userId, state);
      const cookie = { Cookie: fixture.owner.cookie };
      expect((await isolationApi(fixture.owner, "GET", ME)).status).toBe(200);
      await expectApiError(await patApi(pat.token, ME, { headers: cookie }), 401, "AUTH_REQUIRED");
      const before = await isolationEffectCounts();
      const write = await patApi(pat.token, sharedTasks(), {
        method: "POST",
        body: { title: "Never written" },
        headers: { ...cookie, Origin: AUTH_ORIGIN },
      });
      await expectApiError(write, 401, "AUTH_REQUIRED");
      expect(await isolationEffectCounts()).toEqual(before);
    },
  );

  it.each(["token", "access_token", "pat", "TOKEN"])("401 for ?%s= with and without a cookie or header", async (name) => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    const url = `${AUTH_ORIGIN}${ME}?${name}=${pat.token}`;
    const attempts: Record<string, string>[] = [
      {},
      { Cookie: fixture.owner.cookie },
      { Authorization: `Bearer ${pat.token}` },
    ];
    for (const headers of attempts) {
      const { response, statements } = await withRecordedD1(new Request(url, { headers }));
      await expectApiError(response, 401, "AUTH_REQUIRED");
      expect(statements).toEqual([]);
    }
    expect((await readPat(pat.id)).last_used_at).toBeNull();
  });

  it("gives revoked, expired, suspended and removed the same 401 on the very next request", async () => {
    const { userId } = fixture.deliveryStaff;
    const answers: string[] = [];
    const refusal = async (token: string) => {
      const body = await expectApiError(await patApi(token, ME), 401, "AUTH_REQUIRED");
      answers.push(JSON.stringify({ ...body, requestId: "any" }));
    };
    for (const status of ["suspended", "removed"] as const) {
      const pat = await insertPat({ userId });
      expect((await patApi(pat.token, ME)).status).toBe(200);
      await setIsolationMemberStatus(userId, status);
      await refusal(pat.token);
      await setIsolationMemberStatus(userId, "active");
    }
    const revoked = await insertPat({ userId });
    expect((await patApi(revoked.token, ME)).status).toBe(200);
    await env.DB.prepare(
      "UPDATE personal_access_token SET status = 'revoked', revoked_at = created_at, revoked_by_user_id = user_id WHERE id = ?",
    )
      .bind(revoked.id)
      .run();
    await refusal(revoked.token);
    await refusal((await insertPat({ userId, state: "expired" })).token);
    await refusal(`dtp_${"A".repeat(43)}`);
    expect(new Set(answers).size).toBe(1);
  });

  it("refuses an active row whose scope list names no known scope", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId, scopes: ["admin:all" as PatScope] });
    await expectApiError(await patApi(pat.token, ME), 401, "AUTH_REQUIRED");
  });

  it("503 when D1 cannot answer, never a pass, and logs no credential", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pat = await insertPat({ userId: fixture.owner.userId });
    const { response } = await withRecordedD1(
      new Request(`${AUTH_ORIGIN}${ME}`, { headers: { Authorization: `Bearer ${pat.token}` } }),
      (sql) => sql.includes("personal_access_token"),
    );
    await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    expect(log.mock.calls.map(([message]) => message as unknown)).toEqual(["auth gate failed closed"]);
    await expectNoCredentialIn(loggedText(log), pat);
  });
});

describe("origin", () => {
  it("refuses a present foreign Origin on a read and a write, and accepts none or its own", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    await expectNoWrite([pat], async () => {
      for (const origin of ["https://evil.test", "null", `${AUTH_ORIGIN}.evil.test`]) {
        for (const [method, path] of [["GET", ME], ["POST", sharedTasks()]] as const) {
          const response = await patApi(pat.token, path, { method, body: { title: "Refused" }, headers: { Origin: origin } });
          await expectApiError(response, 403, "FORBIDDEN", { reason: "ORIGIN_MISMATCH" });
        }
      }
    });
    expect((await patApi(pat.token, ME, { headers: { Origin: AUTH_ORIGIN } })).status).toBe(200);
  });

  it("serves a token only on the serving origin", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    const response = await exports.default.fetch(`https://other.test${ME}`, {
      headers: { Authorization: `Bearer ${pat.token}` },
    });
    await expectApiError(response, 404, "NOT_FOUND");
  });
});

describe("transport scope", () => {
  it("refuses an mcp-only token on every REST route kind, whatever the client claims", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId, transportScope: "mcp" });
    await expectNoWrite([pat], async () => {
      for (const path of [ME, "/api/v1/projects", "/api/v1/unknown"]) {
        const response = await patApi(pat.token, path, { headers: { "X-Dotteam-Transport": "cli" } });
        await expectApiError(response, 403, "FORBIDDEN");
      }
    });
  });
});

describe("route scopes (deny by default)", () => {
  const isMapped = (entry: IsolationRoute) => patRouteAccess(isolationRouteKey(entry)) !== null;

  it("refuses the owner's token with all 7 scopes on every catalogued route outside the map, with no write", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES });
    const closed = ISOLATION_ROUTES.filter((entry) => !isMapped(entry));
    expect(closed.length).toBeGreaterThan(50);
    await expectNoWrite([pat], async () => {
      const wrong: string[] = [];
      for (const entry of closed) {
        const response = await sendRouteWithToken(pat.token, entry);
        const { error } = (await response.json()) as { error?: string };
        if (response.status !== 403 || error !== "FORBIDDEN") {
          wrong.push(`${isolationRouteKey(entry)}: ${response.status} ${error ?? ""}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  }, 60_000);

  it("refuses every mapped route to a token with the other 6 scopes, with no write", async () => {
    const withoutScope = (userId: string, scope: PatScope) =>
      insertPat({ userId, scopes: PAT_SCOPES.filter((other) => other !== scope) });
    const lacking = new Map<PatScope, SeededPat>();
    for (const scope of PAT_SCOPES) {
      lacking.set(scope, await withoutScope(fixture.owner.userId, scope));
    }
    // On an author-only route another person's token would be 403 in the handler too.
    const authorLacking = await withoutScope(await sharedUpdateAuthor(), "updates:write");
    await expectNoWrite([...lacking.values(), authorLacking], async () => {
      const wrong: string[] = [];
      let checked = 0;
      for (const entry of ISOLATION_ROUTES) {
        const access = patRouteAccess(isolationRouteKey(entry));
        if (access === null || access === "any") continue;
        checked += 1;
        const pat = AUTHOR_ONLY_ROUTES.includes(isolationRouteKey(entry)) ? authorLacking : lacking.get(access);
        const response = await sendRouteWithToken(pat?.token ?? "", entry);
        const { error } = (await response.json()) as { error?: string };
        if (response.status !== 403 || error !== "FORBIDDEN") {
          wrong.push(`${isolationRouteKey(entry)}: ${response.status} ${error ?? ""}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(checked).toBe(PAT_SCOPES.flatMap((scope) => ISOLATION_ROUTES.filter((entry) => patRouteAccess(isolationRouteKey(entry)) === scope)).length);
      expect(checked).toBeGreaterThan(40);
    });
  }, 60_000);

  it("lets every mapped route through to its handler with the scope", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    const authorPat = await insertPat({ userId: await sharedUpdateAuthor() });
    const wrong: string[] = [];
    for (const entry of ISOLATION_ROUTES.filter(isMapped)) {
      const { token } = AUTHOR_ONLY_ROUTES.includes(isolationRouteKey(entry)) ? authorPat : pat;
      const response = await sendRouteWithToken(token, entry);
      await response.arrayBuffer();
      if ([401, 403, 404, 503].includes(response.status) || (entry.kind === "detail" && response.status !== 200)) {
        wrong.push(`${isolationRouteKey(entry)}: ${response.status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it("keeps projects:read away from the client preview and the task list", async () => {
    const pat = await insertPat({ userId: fixture.deliveryDirector.userId, scopes: ["projects:read"] });
    const project = `/api/v1/projects/${fixture.shared.projectId}`;
    expect((await patApi(pat.token, project)).status).toBe(200);
    await expectApiError(await patApi(pat.token, `${project}/client/preview`), 403, "FORBIDDEN");
    await expectApiError(await patApi(pat.token, `${project}/tasks`), 403, "FORBIDDEN");
  });

  it("judges the route Hono matched, not the spelling of the path", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    for (const path of [
      "/api/v1/unknown",
      "/api/v1/projects/",
      "/api/v1//projects",
      "/api/v1/projects/x/secrets",
      "/api/v1/%6Dembers",
      `/files/${fixture.shared.fileId}`,
      `/files/${fixture.shared.fileId}/revisions/${fixture.shared.revisionId}`,
    ]) {
      await expectApiError(await patApi(pat.token, path), 403, "FORBIDDEN");
    }
    const head = await patApi(pat.token, ME, { method: "HEAD" });
    expect(head.status).toBe(403);
    // `summary` is its own route beside `:projectId`, each judged as itself.
    expect((await patApi(pat.token, "/api/v1/projects/summary")).status).toBe(200);
  });
});

describe("finishing a task is a person's decision", () => {
  it.each(["done", "canceled"])("refuses a token's transition to %s before any write, also for the owner", async (to) => {
    const { taskId } = fixture.shared;
    await env.DB.prepare("UPDATE task SET status = 'in_review' WHERE id = ?").bind(taskId).run();
    const pat = await insertPat({ userId: fixture.owner.userId, scopes: ["tasks:write"] });
    const before = await isolationEffectCounts();
    const response = await patApi(pat.token, `/api/v1/tasks/${taskId}/transitions`, {
      method: "POST",
      body: { to, reason: "Synthetic", expectedVersion: 1 },
    });
    await expectApiError(response, 403, "FORBIDDEN");
    expect(await isolationEffectCounts()).toEqual(before);
    expect(await env.DB.prepare("SELECT status, version FROM task WHERE id = ?").bind(taskId).first()).toEqual({
      status: "in_review",
      version: 1,
    });
  });
});

describe("writes with a token", () => {
  it("cannot submit a task for review on GitHub evidence nobody accepted", async () => {
    const member = fixture.deliveryStaff;
    const { taskId } = fixture.shared;
    const at = "strftime('%Y-%m-%dT%H:%M:%SZ', 'now')";
    await env.DB.batch([
      env.DB.prepare("UPDATE task_evidence SET withdrawn_at = created_at, withdrawn_by_user_id = added_by_user_id WHERE task_id = ?").bind(taskId),
      env.DB.prepare("UPDATE task SET status = 'in_progress', assignee_user_id = ? WHERE id = ?").bind(member.userId, taskId),
      env.DB.prepare(
        `INSERT INTO task_evidence (id, task_id, kind, url, label, added_by_user_id)
         VALUES ('candidate', ?, 'external_url', 'https://example.test/pull/1', 'PR 1', ?)`,
      ).bind(taskId, member.userId),
      env.DB.prepare(
        `INSERT INTO task_evidence_provenance (id, task_evidence_id, task_id, provider, repo_full_name, external_id,
           event_type, source_actor, source_state, source_updated_at, delivery_id)
         VALUES ('candidate-source', 'candidate', ?, 'github', 'org/repo', 'pr:1', 'pull_request', 'synthetic', 'open', ${at}, 'd-1')`,
      ).bind(taskId),
    ]);
    const pat = await insertPat({ userId: member.userId, scopes: ["tasks:write"] });
    const submit = (key: string) =>
      patApi(pat.token, `/api/v1/tasks/${taskId}/transitions`, {
        method: "POST",
        body: { to: "in_review", expectedVersion: 1 },
        headers: { "Idempotency-Key": key },
      });
    const before = await isolationEffectCounts();
    await expectApiError(await submit("submit-1"), 422, "TRANSITION_REJECTED", {
      reason: TASK_FLOW_REJECTION_REASONS.evidenceRequired,
    });
    expect(await isolationEffectCounts()).toEqual(before);
    await env.DB.prepare(`UPDATE task_evidence_provenance SET accepted_at = ${at}, accepted_by_user_id = ?`).bind(member.userId).run();
    expect((await submit("submit-2")).status).toBe(200);
  });

  // Derived from the scope map: a new token-writable route without a working request here fails.
  it.each([...PAT_SCOPE_ROUTES["tasks:write"], ...PAT_SCOPE_ROUTES["updates:write"]])(
    "audits %s as cli with the token's person as actor",
    async (key) => {
      // The author of the shared updates, and a leader of every task in the project.
      const actor = fixture.deliveryDirector;
      const pat = await insertPat({ userId: actor.userId, scopes: ["tasks:write", "updates:write"] });
      const entry = ISOLATION_ROUTES.find((candidate) => isolationRouteKey(candidate) === key);
      if (entry === undefined) throw new Error(`${key} is not catalogued`);
      // The shared update is posted already; an edit and a post need the author's draft.
      const target = {
        ...fixture.shared,
        // Not the current assignee, so the assignment is a change.
        userId: fixture.deliveryStaff.userId,
        ...(AUTHOR_ONLY_ROUTES.includes(key) ? { updateId: COORD_UPDATES.deliveryDraft } : {}),
      };
      const response = await patApi(pat.token, entry.path(target), {
        method: entry.method,
        body: entry.body?.(target) ?? { note: "From a terminal" },
        headers: { "X-Dotteam-Transport": "web" },
      });
      expect([200, 201], await response.text()).toContain(response.status);
      const { results } = await env.DB.prepare("SELECT actor_id, transport FROM audit_event").all();
      expect(results).toEqual([{ actor_id: actor.userId, transport: "cli" }]);
    },
  );

  it("keep web for the same write with a cookie", async () => {
    const response = await isolationApi(fixture.deliveryStaff, "POST", sharedTasks(), { title: "Created in the browser" });
    expect(response.status).toBe(201);
    const { results } = await env.DB.prepare("SELECT transport FROM audit_event").all();
    expect(results).toEqual([{ transport: "web" }]);
  });
});

describe("strict dry-run gate", () => {
  const callers: [string, () => Promise<(method: string, path: string, headers?: Record<string, string>) => Promise<Response>>][] = [
    [
      "a cookie",
      async () => (method, path, headers = {}) =>
        exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
          method,
          headers: {
            Cookie: fixture.owner.cookie,
            Origin: AUTH_ORIGIN,
            "Content-Type": "application/json",
            "Idempotency-Key": `dry-${crypto.randomUUID()}`,
            ...headers,
          },
          body: method === "GET" ? undefined : JSON.stringify({ title: "Never written" }),
        }),
    ],
    [
      "a token",
      async () => {
        const pat = await insertPat({ userId: fixture.owner.userId });
        return (method, path, headers = {}) => patApi(pat.token, path, { method, headers, body: { title: "Never written" } });
      },
    ],
  ];

  it.each(callers)("422 with no write for %s when the flag is not exactly 1", async (_label, caller) => {
    const send = await caller();
    const counts = await isolationEffectCounts();
    const versions = await isolationVersionSum();
    for (const query of ["dryRun=true", "dryRun=0", "dryRun=", "dryRun=1&dryRun=1", "dryRun=1&dryRun=true", "dryrun=1", "DRYRUN=1"]) {
      const body = await expectApiErrorReason(await send("POST", `${sharedTasks()}?${query}`));
      expect(body).toBe(dryRunInvalid);
    }
    for (const value of ["true", "0", "1, 1"]) {
      expect(await expectApiErrorReason(await send("POST", sharedTasks(), { "X-Dotteam-Dry-Run": value }))).toBe(dryRunInvalid);
      expect(await expectApiErrorReason(await send("POST", `${sharedTasks()}?dryRun=1`, { "X-Dotteam-Dry-Run": value }))).toBe(
        dryRunInvalid,
      );
    }
    expect(await isolationEffectCounts()).toEqual(counts);
    expect(await isolationVersionSum()).toBe(versions);
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM personal_access_token WHERE last_used_at IS NOT NULL").first<{ n: number }>();
    expect(used?.n).toBe(0);
  });

  it.each(callers)("422 with no write for %s on a route without a dry run, before the scope check", async (_label, caller) => {
    const send = await caller();
    const counts = await isolationEffectCounts();
    const versions = await isolationVersionSum();
    const project = `/api/v1/projects/${fixture.shared.projectId}`;
    for (const [method, path] of [
      ["POST", `${project}/client/publish`],
      ["POST", `${project}/archive`],
      ["GET", ME],
      ["GET", project],
      ["GET", "/api/v1/unknown"],
      ["POST", `/api/v1/tasks/${fixture.shared.taskId}/comments`],
    ] as const) {
      expect(await expectApiErrorReason(await send(method, `${path}?dryRun=1`)), path).toBe(dryRunUnsupported);
      expect(await expectApiErrorReason(await send(method, path, { "X-Dotteam-Dry-Run": "1" })), path).toBe(dryRunUnsupported);
      expect(await expectApiErrorReason(await send(method, `${path}?dryRun=true`)), path).toBe(dryRunInvalid);
      expect(await expectApiErrorReason(await send(method, `${path}?dryrun=1`)), path).toBe(dryRunInvalid);
      expect(await expectApiErrorReason(await send(method, path, { "X-Dotteam-Dry-Run": "0" })), path).toBe(dryRunInvalid);
    }
    expect(await isolationEffectCounts()).toEqual(counts);
    expect(await isolationVersionSum()).toBe(versions);
    const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM personal_access_token WHERE last_used_at IS NOT NULL").first<{ n: number }>();
    expect(used?.n).toBe(0);
  });

  const flags = [
    ["the query", "?dryRun=1", {}],
    ["the header", "", { "X-Dotteam-Dry-Run": "1" }],
  ] as const;

  it.each(flags)("with %s reaches the 6 allowlisted handlers as true and records no use", async (_label, query, headers) => {
    // The real gate before handlers that succeed, so only the flag can keep `last_used_at` empty.
    const app = new Hono<WorkerEnv>();
    app.use("/api/v1/*", requireActiveMember);
    for (const key of DRY_RUN_ROUTES) {
      const [method = "", path = ""] = key.split(" ");
      app.on(method, path, (c) => c.json({ route: key, dryRun: c.get("dryRun") }));
    }
    const pat = await insertPat({ userId: fixture.owner.userId });
    const send = async (key: string, suffix: string, extra: Record<string, string>) => {
      const [method = "", path = ""] = key.split(" ");
      const url = `${AUTH_ORIGIN}${path.replace(/:[A-Za-z]+/g, "x")}${suffix}`;
      const response = await app.request(url, { method, headers: { Authorization: `Bearer ${pat.token}`, ...extra } }, env);
      expect(response.status, key).toBe(200);
      return response.json();
    };
    for (const key of DRY_RUN_ROUTES) {
      expect(await send(key, query, headers)).toEqual({ route: key, dryRun: true });
    }
    expect((await readPat(pat.id)).last_used_at).toBeNull();
    expect(await send(DRY_RUN_ROUTES[0], "", {})).toEqual({ route: DRY_RUN_ROUTES[0], dryRun: false });
    expect((await readPat(pat.id)).last_used_at).not.toBeNull();
  });

  it.each(flags)("with %s still needs the scope and a REST transport on the 6 allowlisted routes", async (_label, query, headers) => {
    const { userId } = fixture.owner;
    const readOnly = await insertPat({ userId, scopes: PAT_SCOPES.filter((scope) => !scope.endsWith(":write")) });
    const mcpOnly = await insertPat({ userId, transportScope: "mcp" });
    const allowed = await insertPat({ userId });
    await expectNoWrite([readOnly, mcpOnly, allowed], async () => {
      for (const key of DRY_RUN_ROUTES) {
        const entry = ISOLATION_ROUTES.find((candidate) => isolationRouteKey(candidate) === key);
        if (entry === undefined) throw new Error(`${key} is not catalogued`);
        // An empty idempotency key, so a request that passes the gate still writes nothing.
        const send = (token: string) =>
          patApi(token, `${entry.path(fixture.shared)}${query}`, {
            method: entry.method,
            headers: { "Idempotency-Key": "", ...headers },
            body: {},
          });
        await expectApiError(await send(readOnly.token), 403, "FORBIDDEN");
        await expectApiError(await send(mcpOnly.token), 403, "FORBIDDEN");
        expect(await expectApiErrorReason(await send(allowed.token)), key).toBeUndefined();
      }
    });
  });
});

async function expectApiErrorReason(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: string; reason?: string };
  expect(response.status).toBe(422);
  expect(body.error).toBe("VALIDATION_FAILED");
  return body.reason;
}

describe("last_used_at", () => {
  it("is written at most once a minute and never touches version, stamp or updated_at", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    const fresh = await readPat(pat.id);
    expect((await patApi(pat.token, ME)).status).toBe(200);
    const used = await readPat(pat.id);
    expect(used.last_used_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(used).toEqual({ ...fresh, last_used_at: used.last_used_at });

    const setLastUsed = async (modifier: string) => {
      await env.DB.prepare(
        "UPDATE personal_access_token SET last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?) WHERE id = ?",
      )
        .bind(modifier, pat.id)
        .run();
      return (await readPat(pat.id)).last_used_at;
    };
    const recent = await setLastUsed("-30 seconds");
    expect((await patApi(pat.token, ME)).status).toBe(200);
    expect((await readPat(pat.id)).last_used_at).toBe(recent);
    const old = await setLastUsed("-61 seconds");
    expect((await patApi(pat.token, ME)).status).toBe(200);
    expect((await readPat(pat.id)).last_used_at).not.toBe(old);
  });

  it("stays unset after 401, 403 and 422", async () => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    expect((await patApi(pat.token, `${ME}?token=x`)).status).toBe(401);
    expect((await patApi(pat.token, "/api/v1/members")).status).toBe(403);
    expect((await patApi(pat.token, ME, { headers: { Origin: "https://evil.test" } })).status).toBe(403);
    expect((await patApi(pat.token, `${ME}?dryRun=true`)).status).toBe(422);
    expect((await readPat(pat.id)).last_used_at).toBeNull();
  });

  it("is logged and never fails the request when its write fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pat = await insertPat({ userId: fixture.owner.userId });
    const { response } = await withRecordedD1(
      new Request(`${AUTH_ORIGIN}${ME}`, { headers: { Authorization: `Bearer ${pat.token}` } }),
      (sql) => sql.includes('SET "last_used_at"'),
    );
    expect(response.status).toBe(200);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe("token last use not recorded");
    await expectNoCredentialIn(loggedText(log), pat);
  });
});

describe("/mcp gate and the pre-mounted sub-apps", () => {
  it.each(["mcp", "both"] as const)("lets a %s token through to the endpoint and records its use", async (transportScope) => {
    const pat = await insertPat({ userId: fixture.deliveryStaff.userId, scopes: ["tasks:read"], transportScope });
    // `{}` is no MCP message, so the protocol handler refuses it (TASK-125).
    expect((await patApi(pat.token, "/mcp", { method: "POST" })).status).toBe(400);
    await expectApiError(await patApi(pat.token, "/mcp/x", { method: "POST" }), 404, "NOT_FOUND");
    expect((await readPat(pat.id)).last_used_at).not.toBeNull();
  });

  it.each(["GET", "POST", "DELETE"])("401 for %s without a token and without a cookie", async (method) => {
    for (const path of ["/mcp", "/mcp/x"]) {
      await expectApiError(await exports.default.fetch(`${AUTH_ORIGIN}${path}`, { method }), 401, "AUTH_REQUIRED");
    }
  });

  it("refuses a cookie, a cli token, a URL token, a foreign Origin and a dead token", async () => {
    const cli = await insertPat({ userId: fixture.owner.userId, transportScope: "cli" });
    const both = await insertPat({ userId: fixture.owner.userId });
    const revoked = await insertPat({ userId: fixture.owner.userId, state: "revoked" });
    const cookieOnly = await exports.default.fetch(`${AUTH_ORIGIN}/mcp`, {
      method: "POST",
      headers: { Cookie: fixture.owner.cookie, Origin: AUTH_ORIGIN },
    });
    await expectApiError(cookieOnly, 401, "AUTH_REQUIRED");
    await expectApiError(await patApi(cli.token, "/mcp", { method: "POST" }), 403, "FORBIDDEN");
    await expectApiError(await patApi(both.token, `/mcp?token=${both.token}`, { method: "POST" }), 401, "AUTH_REQUIRED");
    await expectApiError(
      await patApi(both.token, "/mcp", { method: "POST", headers: { Origin: "https://evil.test" } }),
      403,
      "FORBIDDEN",
      { reason: "ORIGIN_MISMATCH" },
    );
    await expectApiError(
      await patApi(revoked.token, "/mcp", { method: "POST", headers: { Cookie: fixture.owner.cookie } }),
      401,
      "AUTH_REQUIRED",
    );
    for (const pat of [cli, both, revoked]) {
      expect((await readPat(pat.id)).last_used_at).toBeNull();
    }
  });

  it.each(["/mcp", ME])("answers %s on a host that is not the app's as absent, whatever the credential", async (path) => {
    const pat = await insertPat({ userId: fixture.owner.userId });
    for (const token of [pat.token, "malformed"]) {
      const response = await exports.default.fetch(`https://other-host.example.test${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await expectApiError(response, 404, "NOT_FOUND");
    }
    expect((await readPat(pat.id)).last_used_at).toBeNull();
  });

  it("answers the neutral 404 on the webhook path without a session, and 401 on /api/v1", async () => {
    for (const path of ["/api/webhooks/github", "/api/webhooks/github/mapping-1"]) {
      const response = await exports.default.fetch(`${AUTH_ORIGIN}${path}`, { method: "POST", body: "{}" });
      await expectApiError(response, 404, "NOT_FOUND");
    }
    for (const path of ["/api/v1/integrations/tokens", "/api/v1/activity"]) {
      await expectApiError(await exports.default.fetch(`${AUTH_ORIGIN}${path}`), 401, "AUTH_REQUIRED");
    }
  });

  it("mounts each sub-app once, on the right side of its gate", () => {
    const at = (line: string) => {
      expect(workerIndexSource.split(line)).toHaveLength(2);
      return workerIndexSource.indexOf(line);
    };
    const memberGate = at('app.use("/api/v1/*", requireActiveMember);');
    expect(at("app.route(API_V1_BASE_PATH, integrationsApi);")).toBeGreaterThan(memberGate);
    expect(at("app.route(API_V1_BASE_PATH, activityApi);")).toBeGreaterThan(memberGate);
    const apiFallback = at('app.all("/api/*", (c) => apiError(c, "NOT_FOUND"));');
    expect(at("app.route(GITHUB_WEBHOOK_BASE_PATH, githubWebhookApp);")).toBeLessThan(apiFallback);
    const mcpGate = at('app.use("/mcp/*", requireMcpToken);');
    const mcpMount = at("app.route(MCP_BASE_PATH, mcpApp);");
    expect(mcpMount).toBeGreaterThan(mcpGate);
    expect(at('app.all("/mcp/*", (c) => apiError(c, "NOT_FOUND"));')).toBeGreaterThan(mcpMount);
  });
});

describe("a member's live authority", () => {
  it("changes a token's rights with the next request after a role change", async () => {
    const member: CoordinationApiMember = fixture.deliveryDirector;
    const pat = await insertPat({ userId: member.userId, scopes: ["client:preview"] });
    const path = `/api/v1/projects/${fixture.shared.projectId}/client`;
    expect((await patApi(pat.token, path)).status).toBe(200);
    const response = await isolationApi(fixture.owner, "PUT", `/api/v1/members/${member.userId}/role`, {
      role: "staff",
      expectedVersion: await isolationVersionOf("member", member.userId),
      transfers: [],
    });
    expect(response.status).toBe(200);
    expect((await readPat(pat.id)).status).toBe("active");
    await expectApiError(await patApi(pat.token, path), 403, "FORBIDDEN");
    expect((await patApi(pat.token, ME)).status).toBe(200);
  });
});
