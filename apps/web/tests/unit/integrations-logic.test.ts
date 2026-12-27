import {
  createPersonalAccessTokenRequestSchema,
  type GithubMapping,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  GITHUB_EVENT_DETAILS,
  githubSetupSteps,
  integrationCommandFailure,
  listLoadErrorDescription,
  parseExpiryDays,
  PAT_STATUS_DISPLAY,
  sortMappingsActiveFirst,
  sortTokensActiveFirst,
  splitWibInstant,
} from "../../src/app/features/integrations/integration-logic";

// TASK-130-C unit tests: strict expiry parsing (C1), neutral 503 webhook copy
// (C2), context-specific 404 copy and refresh triggers (C6), dynamic webhook
// setup steps (I3), WIB split (I4), shared Active tone (I5), active-first sort
// (I11), and non-connection server error copy (I12).

const GENERIC_UNAVAILABLE = "The service is temporarily unavailable. Try again shortly.";

function token(id: string, status: PersonalAccessToken["status"]): PersonalAccessToken {
  return {
    id,
    label: `Token ${id}`,
    tokenPrefix: "dtp_12345678",
    user: { id: "u-1", name: "Dara Delivery" },
    transportScope: "cli",
    scopes: ["projects:read"],
    status,
    createdAt: "2026-12-20T02:00:00Z",
    createdBy: { id: "u-0", name: "E2E Owner" },
    expiresAt: "2027-01-20T02:00:00Z",
    lastUsedAt: null,
    revokedAt: status === "revoked" ? "2026-12-22T02:00:00Z" : null,
    revokedBy: status === "revoked" ? { id: "u-0", name: "E2E Owner" } : null,
    revokeReason: status === "revoked" ? "Rotated" : null,
    version: 1,
  };
}

function mapping(id: string, status: GithubMapping["status"]): GithubMapping {
  return {
    id,
    repoFullName: `dotteam-ops/repo-${id}`,
    project: { id: "p-1", name: "Client Portal Refresh" },
    allowedEvents: ["pull_request", "check_run"],
    status,
    createdAt: "2026-12-20T02:00:00Z",
    createdBy: { id: "u-0", name: "E2E Owner" },
    revokedAt: status === "revoked" ? "2026-12-22T02:00:00Z" : null,
    revokedBy: status === "revoked" ? { id: "u-0", name: "E2E Owner" } : null,
    revokeReason: null,
    lastDelivery: null,
    version: 1,
  };
}

describe("parseExpiryDays (C1)", () => {
  it.each(["", "   ", "7.5", "7 days", "-1", "1e1"])(
    "rejects %j instead of silently defaulting to 30",
    (raw) => {
      const value = parseExpiryDays(raw);
      expect(Number.isNaN(value)).toBe(true);
      const parsed = createPersonalAccessTokenRequestSchema.safeParse({
        userId: "u-1",
        label: "CLI laptop",
        scopes: ["projects:read"],
        transportScope: "cli",
        expiresInDays: value,
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.some((issue) => issue.path[0] === "expiresInDays")).toBe(true);
      }
    },
  );

  it.each(["0", "91"])("rejects out-of-range integer %j", (raw) => {
    const parsed = createPersonalAccessTokenRequestSchema.safeParse({
      userId: "u-1",
      label: "CLI laptop",
      scopes: ["projects:read"],
      transportScope: "cli",
      expiresInDays: parseExpiryDays(raw),
    });
    expect(parsed.success).toBe(false);
  });

  it.each([
    ["1", 1],
    ["30", 30],
    ["90", 90],
  ])("accepts valid whole-day value %j", (raw, expected) => {
    const parsed = createPersonalAccessTokenRequestSchema.safeParse({
      userId: "u-1",
      label: "CLI laptop",
      scopes: ["projects:read"],
      transportScope: "cli",
      expiresInDays: parseExpiryDays(raw),
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.expiresInDays).toBe(expected);
    }
  });
});

describe("command failure copy and refresh hints (C2, C6, I12)", () => {
  it("uses neutral webhook copy on 503 with the generic server envelope message", () => {
    const error = new ApiError({
      status: 503,
      code: "TEMPORARILY_UNAVAILABLE",
      message: GENERIC_UNAVAILABLE,
      requestId: "req-1",
    });
    for (const context of ["mapping-create", "mapping-reveal"] as const) {
      expect(integrationCommandFailure(error, context)).toEqual({
        kind: "message",
        message: "Webhooks are temporarily unavailable. If this continues, check the server webhook secret.",
      });
    }
  });

  it("uses distinct 404 messages for create versus revoke/reveal contexts", () => {
    const notFound = new ApiError({
      status: 404,
      code: "NOT_FOUND",
      message: "The requested resource was not found.",
      requestId: "req-2",
    });
    expect(integrationCommandFailure(notFound, "token-create")).toEqual({
      kind: "refusal",
      message: "That member is no longer available. Close this dialog to refresh the list.",
    });
    expect(integrationCommandFailure(notFound, "token-revoke")).toEqual({
      kind: "refusal",
      message: "This token is no longer available. Close this dialog to refresh the list.",
    });
    expect(integrationCommandFailure(notFound, "mapping-create")).toEqual({
      kind: "refusal",
      message: "That project is no longer available. Close this dialog to refresh the list.",
    });
    expect(integrationCommandFailure(notFound, "mapping-revoke")).toEqual({
      kind: "refusal",
      message: "This repository mapping is no longer available. Close this dialog to refresh the list.",
    });
  });

  it("asks dialogs to refresh after a timeout, offline lost answer (D4), or replay conflict", () => {
    const timeout = new DOMException("Timed out", "TimeoutError");
    const offline = new ApiError({
      status: 0,
      code: "TEMPORARILY_UNAVAILABLE",
      message: GENERIC_UNAVAILABLE,
      requestId: null,
    });
    const replay = new ApiError({
      status: 409,
      code: "IDEMPOTENCY_CONFLICT",
      message: "This idempotency key was already used for a different request.",
      requestId: "req-3",
    });
    expect(integrationCommandFailure(timeout, "token-create")).toMatchObject({
      kind: "message",
      refresh: true,
    });
    expect(integrationCommandFailure(offline, "token-revoke")).toMatchObject({
      kind: "message",
      refresh: true,
    });
    expect(integrationCommandFailure(offline, "mapping-revoke")).toMatchObject({
      kind: "message",
      refresh: true,
    });
    expect(integrationCommandFailure(replay, "mapping-create")).toMatchObject({
      kind: "refusal",
      refresh: true,
    });
  });

  it("uses suggested evidence wording instead of candidate evidence (D6)", () => {
    expect(GITHUB_EVENT_DETAILS.pull_request.description).toMatch(/suggested evidence/i);
    expect(GITHUB_EVENT_DETAILS.check_run.description).toMatch(/suggested evidence/i);
    expect(GITHUB_EVENT_DETAILS.pull_request.description).not.toMatch(/candidate evidence/i);
    expect(GITHUB_EVENT_DETAILS.check_run.description).not.toMatch(/candidate evidence/i);
  });

  it("names the connection only for offline errors, not 5xx server failures", () => {
    const offline = new ApiError({
      status: 0,
      code: "TEMPORARILY_UNAVAILABLE",
      message: GENERIC_UNAVAILABLE,
      requestId: null,
    });
    const serverError = new ApiError({
      status: 503,
      code: "TEMPORARILY_UNAVAILABLE",
      message: GENERIC_UNAVAILABLE,
      requestId: "req-4",
    });
    expect(listLoadErrorDescription(offline)).toMatch(/offline/i);
    expect(listLoadErrorDescription(serverError)).not.toMatch(/connection|offline/i);
  });
});

describe("presentation helpers (I3, I4, I5, I11)", () => {
  it("names the mapping's chosen events in GitHub setup step 3", () => {
    expect(githubSetupSteps(["pull_request", "check_run"])[2]).toBe(
      'Paste the Secret above. Choose "Let me select individual events", then tick Pull requests and Check runs.',
    );
    expect(githubSetupSteps(["pull_request"])[2]).toBe(
      'Paste the Secret above. Choose "Let me select individual events", then tick Pull requests.',
    );
    expect(githubSetupSteps(["check_run"])[2]).toBe(
      'Paste the Secret above. Choose "Let me select individual events", then tick Check runs.',
    );
  });

  it("splits WIB instant before HH:mm WIB so time and zone stay together", () => {
    expect(splitWibInstant("2026-12-26T08:30:00Z")).toEqual({
      date: "Dec 26, 2026,",
      time: "15:30 WIB",
    });
  });

  it("uses info tone for Active tokens to match GitHub mappings", () => {
    expect(PAT_STATUS_DISPLAY.active.tone).toBe("info");
  });

  it("sorts active rows before expired and revoked rows while keeping relative order", () => {
    expect(
      sortTokensActiveFirst([
        token("rev-1", "revoked"),
        token("exp-1", "expired"),
        token("act-1", "active"),
        token("act-2", "active"),
      ]).map((item) => item.id),
    ).toEqual(["act-1", "act-2", "rev-1", "exp-1"]);

    expect(
      sortMappingsActiveFirst([
        mapping("rev-1", "revoked"),
        mapping("act-1", "active"),
        mapping("act-2", "active"),
      ]).map((item) => item.id),
    ).toEqual(["act-1", "act-2", "rev-1"]);
  });
});
