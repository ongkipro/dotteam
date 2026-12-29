import {
  ACTIVITY_OWNER_RESOURCE_TYPES,
  ACTIVITY_PROJECT_RESOURCE_TYPES,
  ACTIVITY_RESOURCE_TYPES,
  ACTIVITY_TRANSPORTS,
  ACTIVITY_VALUE_MAX_LENGTH,
  activityListQuerySchema,
  activityListResponseSchema,
  type ActivityItem,
} from "@dotteam/shared/contracts/activity";
import {
  EVIDENCE_SOURCE_STATES,
  GITHUB_EVIDENCE_TASKS_MAX,
  GITHUB_WEBHOOK_BODY_MAX_BYTES,
  INTEGRATION_RECEIPT_OUTCOMES,
  evidenceProvenanceSchema,
  githubEvidenceAuditPayloadSchema,
  githubWebhookResponseSchema,
  type EvidenceProvenance,
} from "@dotteam/shared/contracts/github-evidence";
import {
  DRY_RUN_HEADER,
  DRY_RUN_QUERY_PARAM,
  DRY_RUN_ROUTES,
  DRY_RUN_VALUE,
  PAT_DISPLAY_PREFIX_LENGTH,
  PAT_LABEL_MAX_LENGTH,
  PAT_MCP_TRANSPORT_SCOPES,
  PAT_REFUSED_TRANSITION_TARGETS,
  PAT_REST_TRANSPORT_SCOPES,
  PAT_SCOPES,
  PAT_SCOPE_ROUTES,
  PAT_TOKEN_PATTERN,
  createGithubMappingRequestSchema,
  createGithubMappingResponseSchema,
  createPersonalAccessTokenRequestSchema,
  createPersonalAccessTokenResponseSchema,
  dryRunResponseSchema,
  githubMappingCommandResponseSchema,
  githubMappingListResponseSchema,
  meResponseSchema,
  patRouteAccess,
  patScopeSchema,
  personalAccessTokenCommandResponseSchema,
  personalAccessTokenListResponseSchema,
  revealGithubMappingSecretRequestSchema,
  revealGithubMappingSecretResponseSchema,
  revokeGithubMappingRequestSchema,
  revokePersonalAccessTokenRequestSchema,
  type GithubMapping,
  type PatScope,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { GUARDED_RESOURCE_TABLES } from "../../src/db/guarded-columns";
import { auditEvent } from "../../src/db/schema";

// TASK-122 integrations, activity and GitHub evidence contracts
// (`shared.integrations`). `integrations-contract-routes` compares the scope map
// with the routes the Worker serves.

const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;
const page = <T>(...items: T[]) => ({ ok: true, items, nextCursor: null });

/** The allowlist of the TASK-122 contract, paths without `/api/v1`. */
const CONTRACT_SCOPES: Record<PatScope, string> = {
  "projects:read": `
    GET /projects
    GET /projects/summary
    GET /projects/:projectId
    GET /projects/:projectId/milestones
    GET /projects/:projectId/baselines
    GET /projects/:projectId/health
    GET /projects/:projectId/handovers
    GET /handovers/:handoverId
    GET /projects/:projectId/dependencies
    GET /team-workspaces
    GET /team-workspaces/:teamId
    GET /calendar`,
  "tasks:read": `
    GET /projects/:projectId/tasks
    GET /tasks/:taskId
    GET /tasks/:taskId/activity
    GET /tasks/:taskId/comments
    GET /projects/:projectId/blockers
    GET /projects/:projectId/people
    GET /me/work
    GET /search`,
  "updates:read": `
    GET /updates
    GET /updates/:updateId
    GET /updates/:updateId/comments
    GET /projects/:projectId/updates
    GET /projects/:projectId/updates/suggestions
    GET /checkins/today
    GET /checkins
    GET /inbox
    GET /inbox/unread-count`,
  "reports:read": `
    GET /weekly-summary
    GET /checkins/missing`,
  "client:preview": `
    GET /projects/:projectId/client
    GET /projects/:projectId/client/preview`,
  "tasks:write": `
    POST /projects/:projectId/tasks
    PATCH /tasks/:taskId
    PUT /tasks/:taskId/assignee
    POST /tasks/:taskId/transitions
    POST /tasks/:taskId/blockers
    PATCH /blockers/:blockerId
    POST /tasks/:taskId/comments
    POST /tasks/:taskId/evidence`,
  "updates:write": `
    POST /projects/:projectId/updates
    PATCH /updates/:updateId
    POST /updates/:updateId/post
    PUT /checkins/today
    POST /updates/:updateId/comments`,
};

describe("personal access token scopes (B05-L1-05)", () => {
  it("are exactly the seven of the contract", () => {
    expect([...PAT_SCOPES]).toEqual([
      "projects:read",
      "tasks:read",
      "updates:read",
      "reports:read",
      "client:preview",
      "tasks:write",
      "updates:write",
    ]);
  });

  it.each([
    "admin:read",
    "members:write",
    "teams:read",
    "milestones:verify",
    "baselines:approve",
    "client:publish",
    "client:revoke",
    "finance:read",
    "evidence:accept",
    "tasks:approve",
    "tasks:*",
    "*",
    "Tasks:read",
    "",
  ])("refuse %j", (scope) => {
    expect(patScopeSchema.safeParse(scope).success).toBe(false);
  });

  it("open exactly the routes of the contract", () => {
    const expected = Object.fromEntries(
      Object.entries(CONTRACT_SCOPES).map(([scope, routes]) => [
        scope,
        routes
          .trim()
          .split("\n")
          .map((route) => route.trim().replace(" /", " /api/v1/")),
      ]),
    );
    expect(PAT_SCOPE_ROUTES).toEqual(expected);
  });

  it("open no route twice, no wildcard, no write for a read scope and no delete", () => {
    const pairs = Object.values(PAT_SCOPE_ROUTES).flat();
    expect(new Set(pairs).size).toBe(pairs.length);
    for (const [scope, routes] of Object.entries(PAT_SCOPE_ROUTES)) {
      for (const route of routes) {
        expect(route).toMatch(/^(?:GET|POST|PUT|PATCH) \/api\/v1(?:\/:?[A-Za-z][A-Za-z-]*)+$/);
        expect(route.startsWith("GET ")).toBe(!scope.endsWith(":write"));
      }
    }
  });

  it("never let a token finish or cancel a task", () => {
    expect([...PAT_REFUSED_TRANSITION_TARGETS]).toEqual(["done", "canceled"]);
  });
});

describe("patRouteAccess", () => {
  it("names the scope of a mapped route, and `any` for the caller's own account", () => {
    for (const scope of PAT_SCOPES) {
      for (const route of PAT_SCOPE_ROUTES[scope]) expect(patRouteAccess(route)).toBe(scope);
    }
    expect(patRouteAccess("GET /api/v1/me")).toBe("any");
  });

  it.each([
    "POST /api/v1/me",
    "DELETE /api/v1/projects/:projectId",
    "GET /api/v1/projects/",
    "GET /api/v1/projects/:id",
    "GET /api/v1/projects/project-1",
    "get /api/v1/projects",
    "GET /api/v1/*",
    "GET /api/v1/members",
    "POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept",
    "POST /mcp",
    "constructor",
    "",
  ])("refuses every token on %j", (route) => {
    expect(patRouteAccess(route)).toBeNull();
  });
});

describe("dry run (B05-L1-06)", () => {
  it("has one accepted value and exactly six routes, all of them open to a write scope", () => {
    expect([DRY_RUN_QUERY_PARAM, DRY_RUN_HEADER, DRY_RUN_VALUE]).toEqual(["dryRun", "X-Dotteam-Dry-Run", "1"]);
    expect([...DRY_RUN_ROUTES]).toEqual([
      "POST /api/v1/projects/:projectId/tasks",
      "PATCH /api/v1/tasks/:taskId",
      "POST /api/v1/tasks/:taskId/transitions",
      "POST /api/v1/tasks/:taskId/blockers",
      "POST /api/v1/projects/:projectId/updates",
      "PUT /api/v1/checkins/today",
    ]);
    for (const route of DRY_RUN_ROUTES) expect(patRouteAccess(route)).toMatch(/:write$/);
  });

  it("answers what the request would write and both versions", () => {
    const result = {
      ok: true,
      dryRun: true,
      wouldWrite: {
        action: "task.updated",
        resourceType: "task",
        resourceId: "task-1",
        changes: [
          { field: "title", value: "Draft the brief" },
          { field: "estimate_minutes", value: 90 },
          { field: "due_date", value: null },
          { field: "team_ids", value: ["team-1"] },
        ],
      },
      expectedVersion: 3,
      currentVersion: 3,
    };
    const created = {
      ...result,
      wouldWrite: { ...result.wouldWrite, action: "task.created", resourceId: null },
      expectedVersion: null,
      currentVersion: null,
    };
    expect(dryRunResponseSchema.parse(result)).toEqual(result);
    expect(dryRunResponseSchema.parse(created)).toEqual(created);

    for (const invalid of [
      { ...result, dryRun: false },
      { ...result, mutationId: "mutation-1" },
      { ...result, currentVersion: undefined },
      { ...result, wouldWrite: { ...result.wouldWrite, sql: "UPDATE task" } },
      { ...result, wouldWrite: { ...result.wouldWrite, resourceType: "mutation_receipt" } },
      { ...result, wouldWrite: { ...result.wouldWrite, action: "updated" } },
    ]) {
      expect(accepts(dryRunResponseSchema, invalid)).toBe(false);
    }
  });
});

describe("personal access token requests", () => {
  const REQUEST = {
    userId: "user-1",
    label: " Laptop CLI ",
    scopes: ["tasks:read", "tasks:write"],
    transportScope: "cli",
  };

  it("trims the label and expires after 30 days unless the owner chooses 1 to 90", () => {
    expect(createPersonalAccessTokenRequestSchema.parse(REQUEST)).toEqual({
      ...REQUEST,
      label: "Laptop CLI",
      expiresInDays: 30,
    });
    for (const expiresInDays of [1, 90]) {
      expect(createPersonalAccessTokenRequestSchema.parse({ ...REQUEST, expiresInDays }).expiresInDays).toBe(expiresInDays);
    }
  });

  it.each(["cli", "mcp", "both"])("accept the transport %s", (transportScope) => {
    expect(createPersonalAccessTokenRequestSchema.parse({ ...REQUEST, transportScope }).transportScope).toBe(transportScope);
  });

  it.each([
    ["no expiry", { expiresInDays: null }],
    ["an expiry of 0 days", { expiresInDays: 0 }],
    ["a negative expiry", { expiresInDays: -1 }],
    ["an expiry of 91 days", { expiresInDays: 91 }],
    ["an endless expiry", { expiresInDays: Infinity }],
    ["half a day", { expiresInDays: 1.5 }],
    ["a text expiry", { expiresInDays: "30" }],
    ["no scope", { scopes: [] }],
    ["a repeated scope", { scopes: ["tasks:read", "tasks:read"] }],
    ["a scope outside the seven", { scopes: ["tasks:read", "client:publish"] }],
    ["a scope list as text", { scopes: "tasks:read" }],
    ["no transport", { transportScope: undefined }],
    ["an unknown transport", { transportScope: "web" }],
    ["a blank label", { label: "  " }],
    ["an overlong label", { label: "x".repeat(PAT_LABEL_MAX_LENGTH + 1) }],
    ["no member", { userId: "" }],
    ["a chosen token", { token: `dtp_${"A".repeat(43)}` }],
    ["a chosen issuer", { createdByUserId: "user-2" }],
    ["a chosen expiry date", { expiresAt: "2099-01-01T00:00:00Z" }],
  ])("refuse %s", (_name, change) => {
    expect(accepts(createPersonalAccessTokenRequestSchema, { ...REQUEST, ...change })).toBe(false);
  });

  it("need a reason and the loaded version to revoke", () => {
    expect(revokePersonalAccessTokenRequestSchema.parse({ expectedVersion: 1, reason: " Lost laptop " })).toEqual({
      expectedVersion: 1,
      reason: "Lost laptop",
    });
    for (const invalid of [
      { expectedVersion: 1 },
      { expectedVersion: 1, reason: " " },
      { expectedVersion: 1, reason: "x".repeat(401) },
      { expectedVersion: 0, reason: "Lost laptop" },
      { reason: "Lost laptop" },
      { expectedVersion: 1, reason: "Lost laptop", status: "active" },
    ]) {
      expect(accepts(revokePersonalAccessTokenRequestSchema, invalid)).toBe(false);
    }
  });
});

const PERSON = { id: "user-1", name: "Synthetic Owner" };
const PAT: PersonalAccessToken = {
  id: "token-1",
  label: "Laptop CLI",
  tokenPrefix: "dtp_AbCd-_12",
  user: PERSON,
  transportScope: "both",
  scopes: ["tasks:read"],
  status: "active",
  createdAt: "2026-12-27T03:00:00Z",
  createdBy: PERSON,
  expiresAt: "2027-01-26T03:00:00Z",
  lastUsedAt: null,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  version: 1,
};
const MAPPING: GithubMapping = {
  id: "mapping-1",
  repoFullName: "example/site",
  project: { id: "project-1", name: "Synthetic project" },
  allowedEvents: ["pull_request", "check_run"],
  status: "active",
  createdAt: "2026-12-27T03:00:00Z",
  createdBy: PERSON,
  revokedAt: null,
  revokedBy: null,
  revokeReason: null,
  lastDelivery: { event: "check_run", outcome: "attached", receivedAt: "2026-12-27T04:00:00Z" },
  version: 1,
};
const TOKEN = `dtp_${"aZ09-_".repeat(7)}a`;
const WEBHOOK_SECRET = "s".repeat(43);

describe("tokens and secrets in responses", () => {
  it("use one token shape and show its first 12 characters", () => {
    expect(TOKEN).toHaveLength(47);
    expect(PAT_TOKEN_PATTERN.test(TOKEN)).toBe(true);
    for (const invalid of [
      TOKEN.slice(0, -1),
      `${TOKEN}a`,
      `${TOKEN}\n`,
      TOKEN.replace("dtp_", "DTP_"),
      TOKEN.replace("dtp_", "ghp_"),
      TOKEN.replace("-", "+"),
      ` ${TOKEN}`,
    ]) {
      expect(PAT_TOKEN_PATTERN.test(invalid)).toBe(false);
    }
    const listed = page({ ...PAT, tokenPrefix: TOKEN.slice(0, PAT_DISPLAY_PREFIX_LENGTH) });
    expect(personalAccessTokenListResponseSchema.parse(listed)).toEqual(listed);
  });

  it("send the plaintext token only when it is created", () => {
    const command = { ok: true, personalAccessToken: PAT, mutationId: "mutation-1" };
    const created = { ...command, token: TOKEN };
    expect(createPersonalAccessTokenResponseSchema.parse(created)).toEqual(created);
    expect(personalAccessTokenCommandResponseSchema.parse(command)).toEqual(command);

    expect(accepts(createPersonalAccessTokenResponseSchema, command)).toBe(false);
    expect(accepts(personalAccessTokenCommandResponseSchema, created)).toBe(false);
    for (const leak of [{ token: TOKEN }, { tokenHash: "0".repeat(64) }, { token_hash: "0".repeat(64) }, { tokenPrefix: TOKEN }]) {
      expect(accepts(personalAccessTokenListResponseSchema, page({ ...PAT, ...leak }))).toBe(false);
      expect(accepts(createPersonalAccessTokenResponseSchema, { ...created, personalAccessToken: { ...PAT, ...leak } })).toBe(false);
    }
  });

  it("send the webhook secret only when the mapping is created or the secret is revealed", () => {
    const created = {
      ok: true,
      mapping: MAPPING,
      webhookUrl: "https://dotteam.example.test/api/webhooks/github/mapping-1",
      webhookSecret: WEBHOOK_SECRET,
      mutationId: "mutation-1",
    };
    expect(createGithubMappingResponseSchema.parse(created)).toEqual(created);
    const revealed = { ok: true, webhookSecret: WEBHOOK_SECRET };
    expect(revealGithubMappingSecretResponseSchema.parse(revealed)).toEqual(revealed);
    const command = { ok: true, mapping: MAPPING, mutationId: "mutation-1" };
    expect(githubMappingCommandResponseSchema.parse(command)).toEqual(command);
    const listed = page(MAPPING, { ...MAPPING, lastDelivery: null });
    expect(githubMappingListResponseSchema.parse(listed)).toEqual(listed);

    expect(accepts(githubMappingCommandResponseSchema, { ...command, webhookSecret: WEBHOOK_SECRET })).toBe(false);
    const leaked = { ...MAPPING, webhookSecret: WEBHOOK_SECRET };
    expect(accepts(githubMappingListResponseSchema, page(leaked))).toBe(false);
    expect(accepts(createGithubMappingResponseSchema, { ...created, mapping: leaked })).toBe(false);
    expect(accepts(createGithubMappingResponseSchema, { ...created, webhookUrl: "https://dotteam.example.test/mapping-1" })).toBe(false);
  });

  it("list a revoked token and a revoked mapping with who revoked them, when and why", () => {
    const revocation = { status: "revoked", revokedAt: "2026-12-28T03:00:00Z", revokedBy: PERSON, revokeReason: "Lost laptop" };
    const tokens = page({ ...PAT, ...revocation });
    expect(personalAccessTokenListResponseSchema.parse(tokens)).toEqual(tokens);
    const mappings = page({ ...MAPPING, ...revocation }, { ...MAPPING, ...revocation, revokeReason: null });
    expect(githubMappingListResponseSchema.parse(mappings)).toEqual(mappings);
  });

  it("tell a token caller only its scopes and expiry", () => {
    const session = {
      ok: true,
      user: { id: "user-1", email: "owner@example.test", name: "Synthetic Owner" },
      membership: { role: "owner", status: "active" },
    };
    const pat = { scopes: ["tasks:read"], expiresAt: "2027-01-26T03:00:00Z" };
    expect(meResponseSchema.parse(session)).toEqual(session);
    expect(meResponseSchema.parse({ ...session, pat })).toEqual({ ...session, pat });
    expect(accepts(meResponseSchema, { ...session, pat: { ...pat, tokenPrefix: PAT.tokenPrefix } })).toBe(false);
    expect(accepts(meResponseSchema, { ...session, membership: { role: "owner", status: "suspended" } })).toBe(false);
  });

  it("keep REST and MCP tokens apart, `both` works on each", () => {
    expect([...PAT_REST_TRANSPORT_SCOPES]).toEqual(["cli", "both"]);
    expect([...PAT_MCP_TRANSPORT_SCOPES]).toEqual(["mcp", "both"]);
  });
});

describe("GitHub repository mapping requests", () => {
  const REQUEST = { projectId: "project-1", repoFullName: "example/site" };

  it("store the repository in lower case and allow both events unless some are chosen", () => {
    expect(createGithubMappingRequestSchema.parse({ ...REQUEST, repoFullName: " Example/Site.JS " })).toEqual({
      projectId: "project-1",
      repoFullName: "example/site.js",
      allowedEvents: ["pull_request", "check_run"],
    });
    expect(createGithubMappingRequestSchema.parse({ ...REQUEST, allowedEvents: ["check_run"] }).allowedEvents).toEqual(["check_run"]);
  });

  it.each([
    "site",
    "example/",
    "/site",
    "example/site/pulls",
    "https://github.com/example/site",
    "github.com/example/site",
    "example/site.git",
    "Example/Site.GIT",
    "example/site.Git",
    "example/..",
    "example/.",
    "-example/site",
    "exam ple/site",
    "example/site?tab=code",
    `${"a".repeat(40)}/site`,
    `example/${"a".repeat(101)}`,
    "",
  ])("refuse the repository %j", (repoFullName) => {
    expect(accepts(createGithubMappingRequestSchema, { ...REQUEST, repoFullName })).toBe(false);
  });

  it.each([
    ["no event", { allowedEvents: [] }],
    ["a repeated event", { allowedEvents: ["check_run", "check_run"] }],
    ["another event", { allowedEvents: ["push"] }],
    ["no project", { projectId: "" }],
    ["a chosen secret", { webhookSecret: WEBHOOK_SECRET }],
    ["a chosen creator", { createdByUserId: "user-2" }],
  ])("refuse %s", (_name, change) => {
    expect(accepts(createGithubMappingRequestSchema, { ...REQUEST, ...change })).toBe(false);
  });

  it("revoke with the loaded version and an optional reason, and reveal without any field", () => {
    expect(revokeGithubMappingRequestSchema.parse({ expectedVersion: 2 })).toEqual({ expectedVersion: 2 });
    expect(accepts(revokeGithubMappingRequestSchema, { expectedVersion: 2, reason: " " })).toBe(false);
    expect(accepts(revokeGithubMappingRequestSchema, { expectedVersion: 2, projectId: "project-2" })).toBe(false);
    expect(accepts(revokeGithubMappingRequestSchema, {})).toBe(false);
    expect(revealGithubMappingSecretRequestSchema.parse({})).toEqual({});
    expect(accepts(revealGithubMappingSecretRequestSchema, { rotate: true })).toBe(false);
  });
});

describe("GitHub evidence", () => {
  const PROVENANCE: EvidenceProvenance = {
    provider: "github",
    repoFullName: "example/site",
    externalId: "pr:42",
    event: "pull_request",
    sourceActor: "synthetic-octocat",
    sourceState: "merged",
    sourceUpdatedAt: "2026-12-27T04:00:00Z",
    url: "https://github.com/Example/Site/pull/42",
    accepted: null,
  };

  it("has the 12 source states, the 5 outcomes and the limits of the contract", () => {
    expect([...EVIDENCE_SOURCE_STATES].sort()).toEqual(
      [
        "open",
        "closed",
        "merged",
        "passed",
        "failed",
        "pending",
        "cancelled",
        "skipped",
        "neutral",
        "timed_out",
        "action_required",
        "stale",
      ].sort(),
    );
    expect([...INTEGRATION_RECEIPT_OUTCOMES]).toEqual(["attached", "duplicate", "out_of_order", "unmapped", "ignored"]);
    expect(GITHUB_WEBHOOK_BODY_MAX_BYTES).toBe(1_048_576);
    expect(GITHUB_EVIDENCE_TASKS_MAX).toBe(5);
  });

  it("is a candidate until a named person accepts it", () => {
    const accepted = { ...PROVENANCE, accepted: { at: "2026-12-27T05:00:00Z", by: PERSON } };
    expect(evidenceProvenanceSchema.parse(PROVENANCE)).toEqual(PROVENANCE);
    expect(evidenceProvenanceSchema.parse(accepted)).toEqual(accepted);
    expect(accepts(evidenceProvenanceSchema, { ...PROVENANCE, accepted: { at: "2026-12-27T05:00:00Z", by: null } })).toBe(false);
    expect(accepts(evidenceProvenanceSchema, { ...PROVENANCE, accepted: true })).toBe(false);
  });

  /** The same evidence as a check run. */
  const CHECK_RUN = { event: "check_run", externalId: "check:9001", sourceState: "passed" };

  it("accepts each state with the event it belongs to, and no other", () => {
    for (const sourceState of EVIDENCE_SOURCE_STATES) {
      const isPullRequest = ["open", "closed", "merged"].includes(sourceState);
      const pullRequest = { ...PROVENANCE, sourceState };
      const checkRun = { ...PROVENANCE, ...CHECK_RUN, sourceState };
      expect([sourceState, accepts(evidenceProvenanceSchema, pullRequest)]).toEqual([sourceState, isPullRequest]);
      expect([sourceState, accepts(evidenceProvenanceSchema, checkRun)]).toEqual([sourceState, !isPullRequest]);
    }
    const checkRun = { ...PROVENANCE, ...CHECK_RUN };
    expect(evidenceProvenanceSchema.parse(checkRun)).toEqual(checkRun);
  });

  it.each([
    ["a pull request with a check run id", { externalId: "check:42" }],
    ["a check run with a pull request id", { ...CHECK_RUN, externalId: "pr:42" }],
    ["an http link", { url: "http://github.com/example/site/pull/42" }],
    ["another host", { url: "https://github.com.example.test/example/site/pull/42" }],
    ["a host that only looks alike", { url: "https://githubxcom/example/site/pull/42" }],
    ["user info", { url: "https://user@github.com/example/site/pull/42" }],
    ["a port", { url: "https://github.com:8443/example/site/pull/42" }],
    ["a bare host", { url: "https://github.com/" }],
    ["a backslash", { url: "https://github.com/\\example.test" }],
    ["a bare number", { externalId: "42" }],
    ["an unknown kind of id", { externalId: "issue:42" }],
    ["a zero id", { externalId: "pr:0" }],
    ["an unknown state", { sourceState: "success" }],
    ["another event", { event: "push" }],
    ["another provider", { provider: "gitlab" }],
    ["a repository in upper case", { repoFullName: "Example/Site" }],
    ["a time that is not UTC", { sourceUpdatedAt: "2026-12-27T04:00:00+07:00" }],
    ["the delivery id", { deliveryId: "delivery-1" }],
  ])("refuses %s", (_name, change) => {
    expect(accepts(evidenceProvenanceSchema, { ...PROVENANCE, ...change })).toBe(false);
  });

  it("is audited without its link or who accepted it", () => {
    const { repoFullName, externalId, event, sourceActor, sourceState, sourceUpdatedAt } = PROVENANCE;
    const payload = { repoFullName, externalId, event, sourceActor, sourceState, sourceUpdatedAt };
    expect(githubEvidenceAuditPayloadSchema.parse(payload)).toEqual(payload);
    expect(githubEvidenceAuditPayloadSchema.parse({ ...payload, ...CHECK_RUN })).toEqual({ ...payload, ...CHECK_RUN });
    for (const invalid of [
      { url: PROVENANCE.url },
      { externalId: "check:42" },
      { sourceState: "passed" },
      { ...CHECK_RUN, sourceState: "merged" },
    ]) {
      expect(accepts(githubEvidenceAuditPayloadSchema, { ...payload, ...invalid })).toBe(false);
    }
  });

  it("answers a ping or an outcome, nothing else", () => {
    expect(githubWebhookResponseSchema.parse({ ok: true, event: "ping" })).toEqual({ ok: true, event: "ping" });
    for (const outcome of INTEGRATION_RECEIPT_OUTCOMES) {
      expect(githubWebhookResponseSchema.parse({ outcome })).toEqual({ outcome });
    }
    for (const invalid of [
      { ok: true, event: "push" },
      { ok: true, outcome: "attached" },
      { outcome: "rejected" },
      { outcome: "attached", taskIds: ["task-1"] },
    ]) {
      expect(accepts(githubWebhookResponseSchema, invalid)).toBe(false);
    }
  });
});

describe("activity log", () => {
  const ITEM: ActivityItem = {
    id: "audit-1",
    occurredAt: "2026-12-27T04:00:00Z",
    actor: PERSON,
    transport: "github",
    action: "task_evidence.github_attached",
    resource: { type: "task_evidence", id: "evidence-1", label: null, version: 1 },
    project: { id: "project-1", name: "Synthetic project" },
    task: { id: "task-1", title: "Synthetic task" },
    mutationId: "mutation-1",
    changes: [{ field: "sourceState", value: "merged" }],
  };
  const listed = (change: object) => page({ ...ITEM, ...change });

  it("covers every transport and resource the audit log can hold", () => {
    expect([...ACTIVITY_TRANSPORTS]).toEqual(auditEvent.transport.enumValues);
    expect(new Set(ACTIVITY_RESOURCE_TYPES).size).toBe(ACTIVITY_RESOURCE_TYPES.length);
    // The guarded root tables, and the three types written outside the guard.
    expect(ACTIVITY_RESOURCE_TYPES).toEqual(
      expect.arrayContaining([
        // A saved view is personal: its events are kept and never listed (DEC-041).
        ...Object.keys(GUARDED_RESOURCE_TABLES).filter((table) => table !== "saved_view"),
        "file_object",
        "user",
        "invitation",
      ]),
    );
    expect(accepts(activityListQuerySchema, { resourceType: "saved_view" })).toBe(false);
  });

  it("lists scoped records by project and module records for the owner (DEC-041)", () => {
    expect(ACTIVITY_PROJECT_RESOURCE_TYPES).toEqual(
      expect.arrayContaining(["document", "workflow_run", "workflow_run_step", "workflow_step_evidence", "intake_item", "scope_change"]),
    );
    expect(ACTIVITY_OWNER_RESOURCE_TYPES).toEqual(
      expect.arrayContaining(["workspace_module", "workflow", "client", "client_contact", "export"]),
    );
  });

  it("keeps organization, room and message events with the owner (B05-L2-01, DEC-037)", () => {
    for (const type of ["personal_access_token", "member", "team", "invitation", "user", "conversation", "message"]) {
      expect(ACTIVITY_OWNER_RESOURCE_TYPES).toContain(type);
      expect(ACTIVITY_PROJECT_RESOURCE_TYPES).not.toContain(type);
    }
  });

  it("puts every resource type in one of the two lists, never in both", () => {
    const ownerOnly: readonly string[] = ACTIVITY_OWNER_RESOURCE_TYPES;
    expect(ACTIVITY_PROJECT_RESOURCE_TYPES.filter((type) => ownerOnly.includes(type))).toEqual([]);
    expect([...ACTIVITY_PROJECT_RESOURCE_TYPES, ...ACTIVITY_OWNER_RESOURCE_TYPES].sort()).toEqual([...ACTIVITY_RESOURCE_TYPES].sort());
  });

  it("filters by transport, resource type and an ordered WIB date range", () => {
    const query = { transport: "cli", resourceType: "task", from: "2026-12-01", to: "2026-12-01" };
    expect(activityListQuerySchema.parse(query)).toEqual(query);
    expect(activityListQuerySchema.parse({})).toEqual({});
    expect(activityListQuerySchema.parse({ from: "2026-12-01" })).toEqual({ from: "2026-12-01" });
    expect(activityListQuerySchema.parse({ resourceType: "message" })).toEqual({ resourceType: "message" });
    for (const invalid of [
      { transport: "api" },
      { resourceType: "mutation_receipt" },
      { from: "2026-12-02", to: "2026-12-01" },
      { from: "2026-02-30" },
      { from: "2026-12-01T00:00:00Z" },
      { actor: "user-1" },
    ]) {
      expect(accepts(activityListQuerySchema, invalid)).toBe(false);
    }
  });

  it("carries only named, short and harmless values", () => {
    expect(activityListResponseSchema.parse(page(ITEM))).toEqual(page(ITEM));
    const text = "x".repeat(ACTIVITY_VALUE_MAX_LENGTH);
    expect(accepts(activityListResponseSchema, listed({ changes: [{ field: "name", value: text }] }))).toBe(true);
    expect(accepts(activityListResponseSchema, listed({ changes: [{ field: "name", value: `${text}x` }] }))).toBe(false);
    expect(accepts(activityListResponseSchema, listed({ changes: [{ field: "names", value: [`${text}x`] }] }))).toBe(false);
    expect(accepts(activityListResponseSchema, listed({ changes: [{ field: "nested", value: { name: "x" } }] }))).toBe(false);
    for (const leak of [{ payloadJson: "{}" }, { payload: {} }, { actor: { ...PERSON, email: "owner@example.test" } }]) {
      expect(accepts(activityListResponseSchema, listed(leak))).toBe(false);
    }
  });

  it.each(["tokenPrefix", "webhookSecret", "payload_hash", "payload_digest", "password", "x_hub_signature", "cookie", "sessionId"])(
    "refuses a field named %s",
    (field) => {
      expect(accepts(activityListResponseSchema, listed({ changes: [{ field, value: "x" }] }))).toBe(false);
    },
  );
});
