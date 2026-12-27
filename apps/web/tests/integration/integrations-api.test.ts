import { PAGE_CURSOR_INVALID_MESSAGE } from "@dotteam/shared/contracts/common";
import { GITHUB_WEBHOOK_PATH_PREFIX } from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REJECTION_REASONS,
  PAT_SCOPES,
  createGithubMappingResponseSchema,
  createPersonalAccessTokenResponseSchema,
  githubMappingCommandResponseSchema,
  githubMappingListResponseSchema,
  personalAccessTokenCommandResponseSchema,
  personalAccessTokenListResponseSchema,
  revealGithubMappingSecretResponseSchema,
  type CreateGithubMappingResponse,
} from "@dotteam/shared/contracts/integrations";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPatToken } from "../../src/lib/auth/pat-token";
import { revealGithubMappingSecret } from "../../src/lib/integrations/github-mapping-commands";
import { deriveWebhookSecret } from "../../src/lib/integrations/github-signature";
import worker from "../../worker/index";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { COORD_PROJECTS, COORD_USERS, type CoordinationApiMember } from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import {
  countIsolationRows,
  isolationApi,
  resetIsolationRows,
  setupIsolationFixture,
  type IsolationFixture,
} from "../helpers/isolation-fixture";
import { insertPat, patApi } from "../helpers/pat-fixture";

// TASK-124 integrations routes (`B05-L1-05`, `B05-L1-07`, `B05-L2-01`, AC-11):
// tokens for the `owner`, GitHub mappings for the leaders who see the project.
// Delivery Director sees Shared, Delivery and Archive; Design CTO sees Shared
// and Design Private.

const TOKENS = "/api/v1/integrations/tokens";
const MAPPINGS = "/api/v1/integrations/github-mappings";
const REVEALED = "github_mapping.secret_revealed";
const NO_STORE = "private, no-store";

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

const tokenBody = (changes: Record<string, unknown> = {}) => ({
  userId: COORD_USERS.dualStaff,
  label: "Synthetic laptop",
  scopes: ["tasks:read"],
  transportScope: "cli",
  ...changes,
});

const mappingBody = (projectId: string, repoFullName = "synthetic-org/portal") => ({ projectId, repoFullName });

/** Counts of every table an integrations write can touch. */
async function writeCounts(): Promise<Record<string, number>> {
  const tables = ["personal_access_token", "github_repo_mapping", "audit_event", "outbox_event", "mutation_receipt"];
  return Object.fromEntries(await Promise.all(tables.map(async (table) => [table, await countIsolationRows(table)] as const)));
}

async function expectNoWrite(run: () => Promise<unknown>): Promise<void> {
  const before = await writeCounts();
  await run();
  expect(await writeCounts()).toEqual(before);
}

/** The text of every row a mapping or token write stores. */
async function storedText(): Promise<string> {
  const tables = ["personal_access_token", "github_repo_mapping", "audit_event", "outbox_event", "mutation_receipt"];
  const rows = await env.DB.batch(tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)));
  return JSON.stringify(rows.map(({ results }) => results));
}

/** Everything the audit, outbox and receipt rows store. */
async function ledgerText(): Promise<string> {
  const rows = await env.DB.batch(
    ["audit_event", "outbox_event", "mutation_receipt"].map((table) => env.DB.prepare(`SELECT * FROM ${table}`)),
  );
  return JSON.stringify(rows.map(({ results }) => results));
}

async function createMapping(
  member: CoordinationApiMember,
  projectId: string,
  repoFullName?: string,
): Promise<CreateGithubMappingResponse> {
  const response = await isolationApi(member, "POST", MAPPINGS, mappingBody(projectId, repoFullName));
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe(NO_STORE);
  return createGithubMappingResponseSchema.parse(await response.json());
}

async function errorWithoutId(response: Response): Promise<unknown> {
  return { ...(await response.json<Record<string, unknown>>()), status: response.status, requestId: "" };
}

/** One request to a Worker without `GITHUB_WEBHOOK_MASTER_SECRET`. */
async function withoutMasterSecret(member: CoordinationApiMember, path: string, body: unknown): Promise<Response> {
  const context = createExecutionContext();
  const request = new Request(`${AUTH_ORIGIN}${path}`, {
    method: "POST",
    headers: {
      Cookie: member.cookie,
      Origin: AUTH_ORIGIN,
      "Content-Type": "application/json",
      "Idempotency-Key": `no-secret-${crypto.randomUUID()}`,
    },
    body: JSON.stringify(body),
  });
  const response = await worker.fetch(
    request as Parameters<typeof worker.fetch>[0],
    { ...env, GITHUB_WEBHOOK_MASTER_SECRET: undefined } as unknown as typeof env,
    context,
  );
  await waitOnExecutionContext(context);
  return response;
}

describe("tokens", () => {
  it("are created, listed, used and revoked by the owner; the plaintext is in one answer only", async () => {
    const created = await isolationApi(fixture.owner, "POST", TOKENS, tokenBody());
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe(NO_STORE);
    const createdText = await created.text();
    const { token, personalAccessToken: pat } = createPersonalAccessTokenResponseSchema.parse(JSON.parse(createdText));
    expect(pat).toMatchObject({ user: { id: COORD_USERS.dualStaff }, status: "active", lastUsedAt: null, version: 1 });

    const hash = await hashPatToken(token);
    expect(createdText).not.toContain(hash);
    const list = await isolationApi(fixture.owner, "GET", TOKENS);
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe(NO_STORE);
    const listText = await list.text();
    expect(personalAccessTokenListResponseSchema.parse(JSON.parse(listText))).toEqual({ ok: true, items: [pat], nextCursor: null });
    expect(listText).not.toContain(token);
    expect(listText).not.toContain(hash);
    expect(await storedText()).not.toContain(token);
    const ledger = await ledgerText();
    expect(ledger).toContain("Synthetic laptop");
    expect(ledger).not.toContain(hash);

    expect((await patApi(token, "/api/v1/me")).status).toBe(200);
    const revokePath = `${TOKENS}/${pat.id}/revoke`;
    await expectApiError(
      await isolationApi(fixture.owner, "POST", revokePath, { expectedVersion: 9, reason: "Lost laptop" }),
      409,
      "VERSION_CONFLICT",
    );
    const revoked = await isolationApi(fixture.owner, "POST", revokePath, { expectedVersion: 1, reason: "Lost laptop" });
    expect(revoked.status).toBe(200);
    const revokedText = await revoked.text();
    for (const text of [revokedText, await ledgerText()]) {
      expect(text).not.toContain(hash);
      expect(text).not.toContain(token);
    }
    expect(personalAccessTokenCommandResponseSchema.parse(JSON.parse(revokedText)).personalAccessToken).toMatchObject({
      id: pat.id,
      status: "revoked",
      revokedBy: { id: fixture.owner.userId },
      revokeReason: "Lost laptop",
      version: 2,
    });
    await expectApiError(await patApi(token, "/api/v1/me"), 401, "AUTH_REQUIRED");
    await expectApiError(
      await isolationApi(fixture.owner, "POST", revokePath, { expectedVersion: 2, reason: "Again" }),
      422,
      "TRANSITION_REJECTED",
      { reason: INTEGRATION_REJECTION_REASONS.tokenRevoked },
    );
  });

  it("answer a retried create without a second token", async () => {
    const send = () =>
      exports.default.fetch(`${AUTH_ORIGIN}${TOKENS}`, {
        method: "POST",
        headers: {
          Cookie: fixture.owner.cookie,
          Origin: AUTH_ORIGIN,
          "Content-Type": "application/json",
          "Idempotency-Key": "same-token-key",
        },
        body: JSON.stringify(tokenBody()),
      });
    expect((await send()).status).toBe(201);
    await expectNoWrite(async () => {
      await expectApiError(await send(), 422, "TRANSITION_REJECTED", {
        reason: INTEGRATION_REJECTION_REASONS.tokenAlreadyCreated,
      });
    });
  });

  it("are 403 for every other role, before the request is read", async () => {
    const pat = await insertPat({ userId: COORD_USERS.dualStaff });
    for (const member of [fixture.deliveryDirector, fixture.designCto, fixture.dualStaff]) {
      await expectNoWrite(async () => {
        await expectApiError(await isolationApi(member, "GET", TOKENS), 403, "FORBIDDEN");
        await expectApiError(await isolationApi(member, "GET", `${TOKENS}?limit=nope`), 403, "FORBIDDEN");
        await expectApiError(await isolationApi(member, "POST", TOKENS, tokenBody()), 403, "FORBIDDEN");
        await expectApiError(await isolationApi(member, "POST", TOKENS, { nope: 1 }), 403, "FORBIDDEN");
        const revoke = { expectedVersion: 1, reason: "No" };
        await expectApiError(await isolationApi(member, "POST", `${TOKENS}/${pat.id}/revoke`, revoke), 403, "FORBIDDEN");
      });
    }
  });

  it("list newest first in pages, with an expired token shown as expired", async () => {
    const active = await insertPat({ userId: COORD_USERS.dualStaff });
    const expired = await insertPat({ userId: COORD_USERS.dualStaff, state: "expired" });
    const revoked = await insertPat({ userId: COORD_USERS.opsStaff, state: "revoked" });
    // Same creation second as `active`: the id decides.
    await env.DB.prepare("UPDATE personal_access_token SET created_at = '2026-12-20T00:00:00Z' WHERE id IN (?, ?)")
      .bind(active.id, revoked.id)
      .run();
    const expected = [...[active.id, revoked.id].sort().reverse(), expired.id];
    const seen: { id: string; status: string }[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? "?limit=1" : `?limit=1&cursor=${encodeURIComponent(cursor)}`;
      const response = await isolationApi(fixture.owner, "GET", `${TOKENS}${query}`);
      const page = personalAccessTokenListResponseSchema.parse(await response.json());
      seen.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null && seen.length < 10);
    expect(seen.map(({ id }) => id)).toEqual(expected);
    expect(Object.fromEntries(seen.map(({ id, status }) => [id, status]))).toEqual({
      [active.id]: "active",
      [expired.id]: "expired",
      [revoked.id]: "revoked",
    });
  });

  it("answer an invalid body and an unknown token", async () => {
    const invalid = await isolationApi(fixture.owner, "POST", TOKENS, tokenBody({ scopes: ["admin"] }));
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ error: "VALIDATION_FAILED", fieldErrors: { scopes: [expect.any(String)] } });
    const revoke = { expectedVersion: 1, reason: "Gone" };
    await expectApiError(await isolationApi(fixture.owner, "POST", `${TOKENS}/absent/revoke`, revoke), 404, "NOT_FOUND");
  });
});

describe("GitHub mappings", () => {
  it("are created by the owner and scoped leaders with a payload URL and a secret shown once", async () => {
    for (const [index, member] of [fixture.owner, fixture.deliveryDirector, fixture.designCto].entries()) {
      const created = await createMapping(member, COORD_PROJECTS.shared, `synthetic-org/repo-${index}`);
      expect(created.webhookUrl).toBe(`${AUTH_ORIGIN}${GITHUB_WEBHOOK_PATH_PREFIX}${created.mapping.id}`);
      expect(created.webhookSecret).toBe(await deriveWebhookSecret(env.GITHUB_WEBHOOK_MASTER_SECRET, created.mapping.id));
      expect(created.mapping).toMatchObject({
        project: { id: COORD_PROJECTS.shared, name: "Orbit Shared Launch" },
        createdBy: { id: member.userId },
        status: "active",
        lastDelivery: null,
        version: 1,
      });
      expect(await storedText()).not.toContain(created.webhookSecret);
      const list = await isolationApi(member, "GET", MAPPINGS);
      expect(list.headers.get("cache-control")).toBe(NO_STORE);
      expect(await list.text()).not.toContain(created.webhookSecret);
    }
  });

  it("take the payload URL from the configured origin, not from the request", async () => {
    const response = await exports.default.fetch(`${AUTH_ORIGIN}${MAPPINGS}`, {
      method: "POST",
      headers: {
        Cookie: fixture.owner.cookie,
        Origin: AUTH_ORIGIN,
        "Content-Type": "application/json",
        "Idempotency-Key": "origin-key",
        "X-Forwarded-Host": "evil.example.test",
        "X-Forwarded-Proto": "http",
      },
      body: JSON.stringify(mappingBody(COORD_PROJECTS.shared)),
    });
    expect(response.status).toBe(201);
    expect((await response.json<CreateGithubMappingResponse>()).webhookUrl.startsWith(`${AUTH_ORIGIN}/`)).toBe(true);
  });

  it("refuse Staff with 403 and a hidden or absent project with the same 404, and write nothing", async () => {
    await expectNoWrite(async () => {
      const staffCreate = await isolationApi(fixture.dualStaff, "POST", MAPPINGS, mappingBody(COORD_PROJECTS.shared));
      await expectApiError(staffCreate, 403, "FORBIDDEN");
      await expectApiError(await isolationApi(fixture.dualStaff, "GET", MAPPINGS), 403, "FORBIDDEN");
      const hidden = await isolationApi(fixture.deliveryDirector, "POST", MAPPINGS, mappingBody(COORD_PROJECTS.designPrivate));
      const absent = await isolationApi(fixture.deliveryDirector, "POST", MAPPINGS, mappingBody("no-such-project"));
      expect(await errorWithoutId(hidden)).toEqual(await errorWithoutId(absent));
      expect(hidden.status).toBe(404);
    });
  });

  it("answer a repository mapped in a hidden project with a bare 409", async () => {
    const hidden = await createMapping(fixture.designCto, COORD_PROJECTS.designPrivate);
    await expectNoWrite(async () => {
      const response = await isolationApi(fixture.deliveryDirector, "POST", MAPPINGS, mappingBody(COORD_PROJECTS.shared));
      const text = JSON.stringify(await expectApiError(response, 409, "VERSION_CONFLICT"));
      for (const secret of [hidden.mapping.id, COORD_PROJECTS.designPrivate, "Orbit Design Secret"]) {
        expect(text).not.toContain(secret);
      }
    });
  });

  it("list only mappings of visible projects, newest first, with the latest delivery", async () => {
    const shared = await createMapping(fixture.owner, COORD_PROJECTS.shared, "synthetic-org/shared");
    const design = await createMapping(fixture.owner, COORD_PROJECTS.designPrivate, "synthetic-org/design");
    const delivery = await createMapping(fixture.owner, COORD_PROJECTS.delivery, "synthetic-org/delivery");
    await env.DB.batch([
      env.DB.prepare("UPDATE github_repo_mapping SET created_at = '2026-12-01T00:00:00Z' WHERE id = ?").bind(shared.mapping.id),
      env.DB.prepare("UPDATE github_repo_mapping SET created_at = '2026-12-02T00:00:00Z' WHERE id = ?").bind(design.mapping.id),
      env.DB.prepare("UPDATE github_repo_mapping SET created_at = '2026-12-03T00:00:00Z' WHERE id = ?").bind(delivery.mapping.id),
      ...(
        [
          ["r1", shared.mapping.id, "push", "2026-12-04T00:00:00Z"],
          ["r2", shared.mapping.id, "pull_request", "2026-12-05T00:00:00Z"],
          ["r3", design.mapping.id, "push", "2026-12-06T00:00:00Z"],
        ] as const
      ).map(([id, mappingId, event, at]) =>
        env.DB.prepare(
          "INSERT INTO integration_receipt (id, provider, delivery_id, mapping_id, event_type, outcome, created_at) VALUES (?1, 'github', ?1, ?2, ?3, 'ignored', ?4)",
        ).bind(id, mappingId, event, at),
      ),
    ]);
    const read = async (member: CoordinationApiMember, query = "") => {
      const response = await isolationApi(member, "GET", `${MAPPINGS}${query}`);
      expect(response.status).toBe(200);
      return githubMappingListResponseSchema.parse(await response.json());
    };
    const ids = async (member: CoordinationApiMember) => (await read(member)).items.map(({ id }) => id);
    expect(await ids(fixture.owner)).toEqual([delivery.mapping.id, design.mapping.id, shared.mapping.id]);
    expect(await ids(fixture.deliveryDirector)).toEqual([delivery.mapping.id, shared.mapping.id]);
    expect(await ids(fixture.designCto)).toEqual([design.mapping.id, shared.mapping.id]);

    const deliveries = (await read(fixture.owner)).items.map(({ lastDelivery }) => lastDelivery);
    expect(deliveries).toEqual([
      null,
      { event: "push", outcome: "ignored", receivedAt: "2026-12-06T00:00:00Z" },
      { event: "pull_request", outcome: "ignored", receivedAt: "2026-12-05T00:00:00Z" },
    ]);

    const first = await read(fixture.deliveryDirector, "?limit=1");
    expect(first.items.map(({ id }) => id)).toEqual([delivery.mapping.id]);
    const cursor = encodeURIComponent(first.nextCursor ?? "");
    const second = await read(fixture.deliveryDirector, `?limit=1&cursor=${cursor}`);
    expect(second.items.map(({ id }) => id)).toEqual([shared.mapping.id]);
    expect(second.nextCursor).toBeNull();
    // A cursor belongs to one reader and one list.
    for (const [member, path] of [[fixture.designCto, MAPPINGS], [fixture.owner, MAPPINGS], [fixture.owner, TOKENS]] as const) {
      await expectApiError(await isolationApi(member, "GET", `${path}?limit=1&cursor=${cursor}`), 422, "VALIDATION_FAILED", {
        fieldErrors: { cursor: [PAGE_CURSOR_INVALID_MESSAGE] },
      });
    }
  });

  it("are revoked by a scoped leader; a hidden one is 404 and Staff are refused", async () => {
    const { mapping } = await createMapping(fixture.designCto, COORD_PROJECTS.designPrivate);
    const path = `${MAPPINGS}/${mapping.id}/revoke`;
    await expectNoWrite(async () => {
      await expectApiError(await isolationApi(fixture.designStaff, "POST", path, { expectedVersion: 1 }), 403, "FORBIDDEN");
      const hidden = await isolationApi(fixture.deliveryDirector, "POST", path, { expectedVersion: 1 });
      const absent = await isolationApi(fixture.deliveryDirector, "POST", `${MAPPINGS}/absent/revoke`, { expectedVersion: 1 });
      expect(await errorWithoutId(hidden)).toEqual(await errorWithoutId(absent));
      expect(hidden.status).toBe(404);
      await expectApiError(await isolationApi(fixture.designCto, "POST", path, { expectedVersion: 5 }), 409, "VERSION_CONFLICT");
    });
    const revoked = await isolationApi(fixture.designCto, "POST", path, { expectedVersion: 1, reason: "Moved" });
    expect(revoked.status).toBe(200);
    expect(githubMappingCommandResponseSchema.parse(await revoked.json()).mapping).toMatchObject({
      status: "revoked",
      revokeReason: "Moved",
      version: 2,
    });
    await expectApiError(await isolationApi(fixture.designCto, "POST", path, { expectedVersion: 2 }), 422, "TRANSITION_REJECTED", {
      reason: INTEGRATION_REJECTION_REASONS.mappingRevoked,
    });
  });

  it("are not created without the master secret", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expectNoWrite(async () => {
      const response = await withoutMasterSecret(fixture.owner, MAPPINGS, mappingBody(COORD_PROJECTS.shared));
      await expectApiError(response, 503, "TEMPORARILY_UNAVAILABLE");
    });
  });
});

describe("revealing a webhook secret", () => {
  const revealPath = (id: string) => `${MAPPINGS}/${id}/reveal-secret`;

  it("shows the same secret and writes one audit row without it, each time", async () => {
    const created = await createMapping(fixture.owner, COORD_PROJECTS.shared);
    const before = await writeCounts();
    for (const [index, member] of [fixture.owner, fixture.deliveryDirector, fixture.designCto].entries()) {
      const response = await isolationApi(member, "POST", revealPath(created.mapping.id));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe(NO_STORE);
      expect(revealGithubMappingSecretResponseSchema.parse(await response.json())).toEqual({
        ok: true,
        webhookSecret: created.webhookSecret,
      });
      expect(await writeCounts()).toEqual({ ...before, audit_event: (before.audit_event ?? 0) + index + 1 });
    }
    const { results } = await env.DB.prepare(
      `SELECT actor_id, transport, resource_type, resource_id, resource_version, payload_json FROM audit_event
       WHERE action = ? ORDER BY actor_id`,
    )
      .bind(REVEALED)
      .all();
    expect(results).toEqual(
      [fixture.owner, fixture.deliveryDirector, fixture.designCto]
        .map(({ userId }) => userId)
        .sort()
        .map((actor_id) => ({
          actor_id,
          transport: "web",
          resource_type: "github_repo_mapping",
          resource_id: created.mapping.id,
          resource_version: 1,
          payload_json: "{}",
        })),
    );
    expect(await storedText()).not.toContain(created.webhookSecret);
  });

  it("needs no Idempotency-Key and takes no field", async () => {
    const { mapping } = await createMapping(fixture.owner, COORD_PROJECTS.shared);
    const send = (body?: string) =>
      exports.default.fetch(`${AUTH_ORIGIN}${revealPath(mapping.id)}`, {
        method: "POST",
        headers: { Cookie: fixture.owner.cookie, Origin: AUTH_ORIGIN, "Content-Type": "application/json" },
        body,
      });
    expect((await send()).status).toBe(200);
    expect((await send("{}")).status).toBe(200);
    await expectNoWrite(async () => {
      for (const body of [`{"force":true}`, "[]", "not json", "null"]) {
        expect((await send(body)).status).toBe(422);
      }
    });
  });

  it("is 403 for Staff, 404 for a hidden or absent mapping, also a revoked one, and writes nothing", async () => {
    const { mapping, webhookSecret } = await createMapping(fixture.designCto, COORD_PROJECTS.designPrivate);
    const probe = () =>
      expectNoWrite(async () => {
        await expectApiError(await isolationApi(fixture.designStaff, "POST", revealPath(mapping.id)), 403, "FORBIDDEN");
        const hidden = await isolationApi(fixture.deliveryDirector, "POST", revealPath(mapping.id));
        const absent = await isolationApi(fixture.deliveryDirector, "POST", revealPath("absent"));
        expect(await errorWithoutId(hidden)).toEqual(await errorWithoutId(absent));
        expect(hidden.status).toBe(404);
      });
    await probe();
    const revoked = await isolationApi(fixture.designCto, "POST", `${MAPPINGS}/${mapping.id}/revoke`, { expectedVersion: 1 });
    expect(revoked.status).toBe(200);
    await probe();
    await expectNoWrite(async () => {
      const refused = await isolationApi(fixture.designCto, "POST", revealPath(mapping.id));
      const refusedText = await refused.clone().text();
      expect(refusedText).not.toContain(webhookSecret);
      expect(refusedText).not.toContain("webhookSecret");
      await expectApiError(refused, 422, "VALIDATION_FAILED", {
        reason: INTEGRATION_REJECTION_REASONS.mappingRevoked,
      });
      // The revoked state is answered before the secret is needed.
      const unset = await withoutMasterSecret(fixture.designCto, revealPath(mapping.id), {});
      await expectApiError(unset, 422, "VALIDATION_FAILED", { reason: INTEGRATION_REJECTION_REASONS.mappingRevoked });
    });
  });

  it("is 503 without the master secret and writes nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { mapping } = await createMapping(fixture.owner, COORD_PROJECTS.shared);
    await expectNoWrite(async () => {
      await expectApiError(await withoutMasterSecret(fixture.owner, revealPath(mapping.id), {}), 503, "TEMPORARILY_UNAVAILABLE");
    });
  });

  it.each([
    [
      "the mapping is revoked",
      `UPDATE github_repo_mapping SET status = 'revoked', version = 2, revoked_at = '2026-12-10T00:00:00Z', revoked_by_user_id = created_by_user_id`,
      { ok: false, code: "VALIDATION_FAILED", reason: "mapping_revoked" },
    ],
    [
      "the Director leaves the team",
      `DELETE FROM team_membership WHERE user_id = '${COORD_USERS.deliveryDirector}'`,
      { ok: false, code: "NOT_FOUND" },
    ],
    [
      "the Director becomes Staff",
      `UPDATE member SET role = 'staff' WHERE user_id = '${COORD_USERS.deliveryDirector}'`,
      { ok: false, code: "FORBIDDEN" },
    ],
    [
      "the Director is suspended",
      `UPDATE member SET status = 'suspended' WHERE user_id = '${COORD_USERS.deliveryDirector}'`,
      { ok: false, code: "FORBIDDEN" },
    ],
  ])("shows nothing and writes nothing when %s after the check", async (_label, change, expected) => {
    const { mapping } = await createMapping(fixture.owner, COORD_PROJECTS.shared);
    // The change commits just before the audit INSERT, after every check read.
    const d1 = new Proxy(env.DB, {
      get(target, property) {
        if (property !== "prepare") {
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? (value.bind(target) as unknown) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.startsWith('INSERT INTO "audit_event"')) return statement;
          return {
            bind: (...params: unknown[]) => ({
              run: async () => {
                await target.prepare(change).run();
                return statement.bind(...params).run();
              },
            }),
          };
        };
      },
    });
    const outcome = await revealGithubMappingSecret(d1, {
      actorId: COORD_USERS.deliveryDirector,
      transport: "web",
      bodyText: "",
      mappingId: mapping.id,
      masterSecret: env.GITHUB_WEBHOOK_MASTER_SECRET,
    });
    expect(outcome).toEqual(expected);
    expect(await countIsolationRows("audit_event", "action = ?", REVEALED)).toBe(0);
  });
});

it("refuses every token on every integrations route, also the owner's with all scopes", async () => {
  const { mapping } = await createMapping(fixture.owner, COORD_PROJECTS.shared);
  const pat = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES });
  const target = await insertPat({ userId: COORD_USERS.dualStaff });
  const requests: [string, string, unknown?][] = [
    ["GET", TOKENS],
    ["POST", TOKENS, tokenBody()],
    ["POST", `${TOKENS}/${target.id}/revoke`, { expectedVersion: 1, reason: "No" }],
    ["GET", MAPPINGS],
    ["POST", MAPPINGS, mappingBody(COORD_PROJECTS.shared, "synthetic-org/other")],
    ["POST", `${MAPPINGS}/${mapping.id}/revoke`, { expectedVersion: 1 }],
    ["POST", `${MAPPINGS}/${mapping.id}/reveal-secret`, {}],
  ];
  await expectNoWrite(async () => {
    for (const [method, path, body] of requests) {
      await expectApiError(await patApi(pat.token, path, { method, body }), 403, "FORBIDDEN");
    }
  });
});
