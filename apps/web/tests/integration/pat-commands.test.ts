import {
  INTEGRATION_REJECTION_REASONS,
  PAT_SCOPES,
  PAT_TOKEN_PATTERN,
  githubMappingSchema,
  personalAccessTokenSchema,
} from "@dotteam/shared/contracts/integrations";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { authenticatePat } from "../../src/lib/auth/pat-auth";
import { hashPatToken } from "../../src/lib/auth/pat-token";
import { createGithubMapping, revokeGithubMapping } from "../../src/lib/integrations/github-mapping-commands";
import { deriveWebhookSecret } from "../../src/lib/integrations/github-signature";
import {
  TOKEN_MEMBER_INACTIVE_MESSAGE,
  createPersonalAccessToken,
  revokePersonalAccessToken,
} from "../../src/lib/integrations/pat-commands";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { countRows } from "../helpers/db-mutation-coordination-fixture";
import {
  EXEC_PROJECTS,
  EXEC_TEAMS,
  EXEC_USERS,
  removeTeamMember,
  seedExecutionFixture,
} from "../helpers/db-mutation-execution-fixture";
import { readPat } from "../helpers/pat-fixture";

// TASK-123 token and mapping commands (`B05-L1-04`, `B05-L1-05`, `B05-L1-07`,
// `B05-L2-01`): who may, what is stored, what is shown once, what a retry gets
// and that every refusal leaves no row.

const { owner, director, staff, cto, suspended } = EXEC_USERS;
const { p: PROJECT, q: HIDDEN_PROJECT } = EXEC_PROJECTS;
const MASTER = "integration-only-synthetic-master-0123456789";

beforeEach(async () => {
  await resetIntegrationTables();
  await seedExecutionFixture();
});

const TABLES = ["personal_access_token", "github_repo_mapping", "audit_event", "mutation_receipt", "outbox_event"];
async function rowCounts(): Promise<number[]> {
  return Promise.all(TABLES.map((table) => countRows(table)));
}
const NO_ROWS = TABLES.map(() => 0);

/** Every audit, receipt and outbox row as text, to prove what never reaches them. */
async function ledgerText(): Promise<string> {
  const results = await env.DB.batch(
    ["audit_event", "mutation_receipt", "outbox_event"].map((table) => env.DB.prepare(`SELECT * FROM ${table}`)),
  );
  return JSON.stringify(results.map((result) => result.results));
}

const tokenRequest = (changes: Record<string, unknown> = {}) => ({
  userId: staff,
  label: "Laptop CLI",
  scopes: ["tasks:write", "projects:read"],
  transportScope: "cli",
  expiresInDays: 7,
  ...changes,
});

const createToken = (body: unknown = tokenRequest(), key = "pat-1", actorId: string = owner) =>
  createPersonalAccessToken(env.DB, { actorId, transport: "web", idempotencyKey: key, bodyText: JSON.stringify(body) });

const revokeToken = (tokenId: string, body: unknown, key = "revoke-1", actorId: string = owner) =>
  revokePersonalAccessToken(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: key,
    bodyText: JSON.stringify(body),
    tokenId,
  });

async function createdToken() {
  const outcome = await createToken();
  if (!outcome.ok) throw new Error(`create refused: ${JSON.stringify(outcome)}`);
  return outcome;
}

/**
 * `env.DB` for a command that reads its row, and only then sees `interleave`
 * run to the end: the window between its check and its commit.
 */
function afterRowRead(table: string, interleave: () => Promise<void>): D1Database {
  let pending: (() => Promise<void>) | null = interleave;
  const later = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(statement, property) {
        const value: unknown = Reflect.get(statement, property, statement);
        if (typeof value !== "function") return value;
        const call = value.bind(statement) as (...args: unknown[]) => unknown;
        if (property === "bind") return (...args: unknown[]) => later(call(...args) as object);
        return async (...args: unknown[]) => {
          const rows = await call(...args);
          const run = pending;
          pending = null;
          await run?.();
          return rows;
        };
      },
    });
  return new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => {
          const statement = target.prepare(sql);
          return pending !== null && sql.includes(`from "${table}"`) ? later(statement) : statement;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
}

const auditsOf = (action: string) => countRows("audit_event", `action = '${action}'`);

describe("create a token", () => {
  it("stores the hash only, shows the token once and audits neither", async () => {
    const outcome = await createdToken();
    expect(outcome.token).toMatch(PAT_TOKEN_PATTERN);
    expect(personalAccessTokenSchema.parse(outcome.personalAccessToken)).toMatchObject({
      label: "Laptop CLI",
      tokenPrefix: outcome.token.slice(0, 12),
      user: { id: staff },
      createdBy: { id: owner },
      transportScope: "cli",
      scopes: ["projects:read", "tasks:write"],
      status: "active",
      lastUsedAt: null,
      revokedAt: null,
      version: 1,
    });
    const hash = await hashPatToken(outcome.token);
    const row = await env.DB.prepare("SELECT * FROM personal_access_token").first<Record<string, unknown>>();
    expect(row).toMatchObject({ token_hash: hash, user_id: staff, created_by_user_id: owner, status: "active" });
    expect(JSON.stringify(row)).not.toContain(outcome.token);
    const lifetime = Date.parse(String(row?.expires_at)) - Date.now();
    expect(Math.abs(lifetime - 7 * 86_400_000)).toBeLessThan(60_000);
    const ledger = await ledgerText();
    expect(ledger).toContain("personal_access_token.created");
    expect(ledger).toContain("Laptop CLI");
    expect(ledger).not.toContain(hash);
    expect(ledger).not.toContain("token_hash");
    expect(ledger).not.toContain(outcome.token);
    const { token, ...shown } = outcome;
    expect(JSON.stringify(shown)).not.toContain(hash);
    expect(JSON.stringify(shown)).not.toContain(token);
    expect(await rowCounts()).toEqual([1, 0, 1, 1, 1]);
    expect((await authenticatePat(env.DB, outcome.token, "cli")).kind).toBe("allowed");
  });

  it("refuses a retry of the committed create without a second token, in any scope order", async () => {
    await createdToken();
    const before = await rowCounts();
    const reordered = tokenRequest({ scopes: ["projects:read", "tasks:write"] });
    for (const body of [tokenRequest(), reordered]) {
      expect(await createToken(body)).toEqual({
        ok: false,
        code: "TRANSITION_REJECTED",
        reason: INTEGRATION_REJECTION_REASONS.tokenAlreadyCreated,
      });
    }
    expect(await createToken(tokenRequest({ label: "Other" }))).toEqual({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
      reason: "PAYLOAD_MISMATCH",
    });
    expect(await rowCounts()).toEqual(before);
  });

  it.each([["a Director", director], ["a CTO", cto], ["Staff", staff], ["a suspended member", suspended], ["nobody", "no-user"]])(
    "is 403 for %s, before the request is read",
    async (_label, actorId) => {
      expect(await createToken(tokenRequest(), "pat-1", actorId)).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await createToken("not a request", "pat-1", actorId)).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await rowCounts()).toEqual(NO_ROWS);
    },
  );

  it.each([["suspended", suspended], ["removed", staff], ["unknown", "no-user"]])("refuses a token for a %s member", async (label, userId) => {
    if (label === "removed") {
      await env.DB.prepare("UPDATE member SET status = 'removed' WHERE user_id = ?").bind(userId).run();
    }
    expect(await createToken(tokenRequest({ userId }))).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { userId: [TOKEN_MEMBER_INACTIVE_MESSAGE] },
    });
    expect(await rowCounts()).toEqual(NO_ROWS);
  });

  it.each([
    ["no transport", { transportScope: undefined }, "transportScope"],
    ["an unknown scope", { scopes: ["admin:all"] }, "scopes"],
    ["no scope", { scopes: [] }, "scopes"],
    ["0 days", { expiresInDays: 0 }, "expiresInDays"],
    ["91 days", { expiresInDays: 91 }, "expiresInDays"],
    ["an extra field", { status: "active" }, "status"],
  ])("refuses %s", async (_label, changes, field) => {
    const outcome = await createToken(tokenRequest(changes));
    expect(outcome).toMatchObject({ ok: false, code: "VALIDATION_FAILED" });
    expect(outcome.ok || outcome.code !== "VALIDATION_FAILED" ? [] : Object.keys(outcome.fieldErrors)).toEqual([field]);
    expect(await rowCounts()).toEqual(NO_ROWS);
  });

  it.each([1, 90])("accepts %i days", async (expiresInDays) => {
    expect((await createToken(tokenRequest({ expiresInDays, scopes: [...PAT_SCOPES] }))).ok).toBe(true);
  });
});

describe("revoke a token", () => {
  it("stops the token at once, keeps the first stamp and replays a retry", async () => {
    const { token, personalAccessToken: created } = await createdToken();
    const outcome = await revokeToken(created.id, { expectedVersion: 1, reason: "Lost laptop" });
    expect(outcome).toMatchObject({
      ok: true,
      personalAccessToken: { status: "revoked", revokedBy: { id: owner }, revokeReason: "Lost laptop", version: 2 },
    });
    expect((await authenticatePat(env.DB, token, "cli")).kind).toBe("unauthenticated");
    const hash = await hashPatToken(token);
    for (const text of [await ledgerText(), JSON.stringify(outcome)]) {
      expect(text).toContain("Lost laptop");
      expect(text).not.toContain(hash);
      expect(text).not.toContain("token_hash");
      expect(text).not.toContain(token);
    }
    const stamped = await readPat(created.id);
    const before = await rowCounts();
    expect(await revokeToken(created.id, { expectedVersion: 1, reason: "Lost laptop" })).toEqual(outcome);
    expect(await revokeToken(created.id, { expectedVersion: 2, reason: "Again" }, "revoke-2")).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: INTEGRATION_REJECTION_REASONS.tokenRevoked,
    });
    expect(await readPat(created.id)).toEqual(stamped);
    expect(await rowCounts()).toEqual(before);
  });

  it("keeps the first stamp when a request for a future version meets another revocation", async () => {
    const { personalAccessToken: created } = await createdToken();
    let first: unknown;
    const d1 = afterRowRead("personal_access_token", async () => {
      expect((await revokeToken(created.id, { expectedVersion: 1, reason: "Compromised" }, "revoke-a")).ok).toBe(true);
      first = await readPat(created.id);
    });
    const late = await revokePersonalAccessToken(d1, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "revoke-b",
      bodyText: JSON.stringify({ expectedVersion: 2, reason: "Overwritten" }),
      tokenId: created.id,
    });
    expect(first).toMatchObject({ version: 2, revoke_reason: "Compromised" });
    expect(await readPat(created.id)).toEqual(first);
    expect(late).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: INTEGRATION_REJECTION_REASONS.tokenRevoked });
    expect(await auditsOf("personal_access_token.revoked")).toBe(1);
  });

  it("refuses a version the token has not reached, and names a reused key as such", async () => {
    const { personalAccessToken: created } = await createdToken();
    const before = await readPat(created.id);
    expect(await revokeToken(created.id, { expectedVersion: 3, reason: "Early" }, "revoke-1")).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    expect(await readPat(created.id)).toEqual(before);
    expect((await revokeToken(created.id, { expectedVersion: 1, reason: "First" }, "revoke-2")).ok).toBe(true);
    expect(await revokeToken(created.id, { expectedVersion: 3, reason: "Other" }, "revoke-2")).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("does not conflict with the token's own use", async () => {
    const { personalAccessToken: created } = await createdToken();
    await env.DB.prepare("UPDATE personal_access_token SET last_used_at = created_at").run();
    expect((await revokeToken(created.id, { expectedVersion: 1, reason: "Unused" })).ok).toBe(true);
  });

  it("refuses a non-owner, an absent id, a stale version and a missing reason", async () => {
    const { personalAccessToken: created } = await createdToken();
    const before = await rowCounts();
    const body = { expectedVersion: 1, reason: "Refused" };
    expect(await revokeToken(created.id, body, "r-1", director)).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await revokeToken("absent", body, "r-2")).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await revokeToken(created.id, { ...body, expectedVersion: 7 }, "r-3")).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    expect(await revokeToken(created.id, { expectedVersion: 1 }, "r-4")).toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await readPat(created.id)).status).toBe("active");
    expect(await rowCounts()).toEqual(before);
  });
});

const mappingRequest = (changes: Record<string, unknown> = {}) => ({
  projectId: PROJECT,
  repoFullName: "Example-Org/Web.App",
  allowedEvents: ["check_run", "pull_request"],
  ...changes,
});

const createMapping = (
  body: unknown = mappingRequest(),
  key = "map-1",
  actorId: string = director,
  masterSecret: string | undefined = MASTER,
) =>
  createGithubMapping(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: key,
    bodyText: JSON.stringify(body),
    masterSecret,
  });

const revokeMapping = (mappingId: string, body: unknown = { expectedVersion: 1 }, key = "unmap-1", actorId: string = director) =>
  revokeGithubMapping(env.DB, {
    actorId,
    transport: "web",
    idempotencyKey: key,
    bodyText: JSON.stringify(body),
    mappingId,
  });

async function createdMapping() {
  const outcome = await createMapping();
  if (!outcome.ok) throw new Error(`mapping refused: ${JSON.stringify(outcome)}`);
  return outcome;
}

describe("create a repository mapping", () => {
  it("stores the lowercase name and returns the derived secret, which no table holds", async () => {
    const outcome = await createMapping(mappingRequest({ repoFullName: "  Example-Org/Web.App " }));
    if (!outcome.ok) throw new Error("mapping refused");
    expect(githubMappingSchema.parse(outcome.mapping)).toMatchObject({
      repoFullName: "example-org/web.app",
      project: { id: PROJECT },
      allowedEvents: ["pull_request", "check_run"],
      status: "active",
      createdBy: { id: director },
      lastDelivery: null,
      version: 1,
    });
    expect(outcome.webhookPath).toBe(`/api/webhooks/github/${outcome.mapping.id}`);
    expect(outcome.webhookSecret).toBe(await deriveWebhookSecret(MASTER, outcome.mapping.id));
    const stored = await env.DB.prepare("SELECT * FROM github_repo_mapping").first();
    expect(`${JSON.stringify(stored)}${await ledgerText()}`).not.toContain(outcome.webhookSecret);
    expect(await rowCounts()).toEqual([0, 1, 1, 1, 1]);
  });

  it("answers a retry with the same mapping and secret", async () => {
    const first = await createdMapping();
    expect(await createMapping()).toEqual(first);
    expect(await rowCounts()).toEqual([0, 1, 1, 1, 1]);
  });

  it("gives a retry no secret once the caller lost the project, the role or the mapping", async () => {
    const { mapping } = await createdMapping();
    await removeTeamMember(EXEC_TEAMS.x, director);
    expect(await createMapping()).toEqual({ ok: false, code: "NOT_FOUND" });
    await env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES (?, ?)").bind(EXEC_TEAMS.x, director).run();
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = ?").bind(director).run();
    expect(await createMapping()).toEqual({ ok: false, code: "FORBIDDEN" });
    await env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(director).run();
    expect((await revokeMapping(mapping.id)).ok).toBe(true);
    expect(await createMapping()).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: INTEGRATION_REJECTION_REASONS.mappingRevoked,
    });
  });

  it.each([["missing", undefined], ["short", "x".repeat(31)], ["blank", " ".repeat(64)]])(
    "is unavailable with a %s master secret, before any write",
    async (_label, secret) => {
      const outcome = await createGithubMapping(env.DB, {
        actorId: director,
        transport: "web",
        idempotencyKey: "map-1",
        bodyText: JSON.stringify(mappingRequest()),
        masterSecret: secret,
      });
      expect(outcome).toEqual({ ok: false, code: "TEMPORARILY_UNAVAILABLE" });
      expect(await rowCounts()).toEqual(NO_ROWS);
    },
  );

  it("is 403 for Staff and an inactive member, and the same 404 for a hidden and an absent project", async () => {
    for (const actorId of [staff, suspended]) {
      expect(await createMapping(mappingRequest(), "map-1", actorId)).toEqual({ ok: false, code: "FORBIDDEN" });
    }
    for (const projectId of [HIDDEN_PROJECT, "absent-project"]) {
      expect(await createMapping(mappingRequest({ projectId }))).toEqual({ ok: false, code: "NOT_FOUND" });
    }
    expect(await rowCounts()).toEqual(NO_ROWS);
  });

  it("answers a repository that is taken with one bare conflict, visible project or not", async () => {
    const hidden = await createMapping(mappingRequest({ projectId: HIDDEN_PROJECT, repoFullName: "org/hidden" }), "map-h", cto);
    expect(hidden.ok).toBe(true);
    await createdMapping();
    const before = await rowCounts();
    const answers = [
      await createMapping(mappingRequest({ repoFullName: "ORG/Hidden" }), "map-2"),
      await createMapping(mappingRequest(), "map-3"),
    ];
    expect(answers).toEqual([
      { ok: false, code: "VERSION_CONFLICT" },
      { ok: false, code: "VERSION_CONFLICT" },
    ]);
    expect(await rowCounts()).toEqual(before);
  });

  it.each(["no-slash", "a/b/c", "org/repo.git", "org/..", "https://github.com/org/repo"])("refuses the name %j", async (repoFullName) => {
    expect(await createMapping(mappingRequest({ repoFullName }))).toMatchObject({
      ok: false,
      code: "VALIDATION_FAILED",
      fieldErrors: { repoFullName: expect.any(Array) },
    });
    expect(await rowCounts()).toEqual(NO_ROWS);
  });
});

describe("revoke a repository mapping", () => {
  it("frees the repository, keeps the row and replays a retry", async () => {
    const { mapping } = await createdMapping();
    const outcome = await revokeMapping(mapping.id, { expectedVersion: 1, reason: "Moved" });
    expect(outcome).toMatchObject({
      ok: true,
      mapping: { id: mapping.id, status: "revoked", revokedBy: { id: director }, revokeReason: "Moved", version: 2 },
    });
    expect(await revokeMapping(mapping.id, { expectedVersion: 1, reason: "Moved" })).toEqual(outcome);
    expect(await revokeMapping(mapping.id, { expectedVersion: 2 }, "unmap-2")).toEqual({
      ok: false,
      code: "TRANSITION_REJECTED",
      reason: INTEGRATION_REJECTION_REASONS.mappingRevoked,
    });
    const again = await createMapping(mappingRequest(), "map-2");
    expect(again.ok && again.mapping.id !== mapping.id).toBe(true);
    expect(await countRows("github_repo_mapping")).toBe(2);
  });

  it("keeps the first stamp when a request for a future version meets another revocation", async () => {
    const { mapping } = await createdMapping();
    const row = () => env.DB.prepare("SELECT * FROM github_repo_mapping WHERE id = ?").bind(mapping.id).first();
    let first: unknown;
    const d1 = afterRowRead("github_repo_mapping", async () => {
      expect((await revokeMapping(mapping.id, { expectedVersion: 1, reason: "Compromised" }, "unmap-a")).ok).toBe(true);
      first = await row();
    });
    const late = await revokeGithubMapping(d1, {
      actorId: owner,
      transport: "web",
      idempotencyKey: "unmap-b",
      bodyText: JSON.stringify({ expectedVersion: 2, reason: "Overwritten" }),
      mappingId: mapping.id,
    });
    expect(first).toMatchObject({ version: 2, revoke_reason: "Compromised", revoked_by_user_id: director });
    expect(await row()).toEqual(first);
    expect(late).toEqual({ ok: false, code: "TRANSITION_REJECTED", reason: INTEGRATION_REJECTION_REASONS.mappingRevoked });
    expect(await auditsOf("github_repo_mapping.revoked")).toBe(1);
  });

  it("refuses a version the mapping has not reached, and names a reused key as such", async () => {
    const { mapping } = await createdMapping();
    expect(await revokeMapping(mapping.id, { expectedVersion: 3 }, "unmap-1")).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect((await revokeMapping(mapping.id, { expectedVersion: 1, reason: "First" }, "unmap-2")).ok).toBe(true);
    expect(await revokeMapping(mapping.id, { expectedVersion: 3, reason: "Other" }, "unmap-2")).toMatchObject({
      ok: false,
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("is 403 for Staff, the same 404 for a hidden and an absent mapping, and 409 for a stale version", async () => {
    const { mapping } = await createdMapping();
    const before = await rowCounts();
    for (const id of [mapping.id, "absent-mapping"]) {
      expect(await revokeMapping(id, { expectedVersion: 1 }, "u-1", staff)).toEqual({ ok: false, code: "FORBIDDEN" });
      expect(await revokeMapping(id, { expectedVersion: 1 }, "u-2", cto)).toEqual({ ok: false, code: "NOT_FOUND" });
    }
    expect(await revokeMapping(mapping.id, { expectedVersion: 9 }, "u-3")).toEqual({ ok: false, code: "VERSION_CONFLICT" });
    expect(await rowCounts()).toEqual(before);
  });
});
