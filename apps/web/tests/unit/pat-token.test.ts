import { createHash } from "node:crypto";
import {
  DRY_RUN_ROUTES,
  INTEGRATION_REJECTION_REASONS,
  PAT_SCOPES,
  PAT_SCOPE_ROUTES,
  PAT_TOKEN_PATTERN,
} from "@dotteam/shared/contracts/integrations";
import { describe, expect, it } from "vitest";
import {
  generatePatToken,
  hasTokenQueryParam,
  hashPatToken,
  isPatTokenShape,
  parsePatAuthorization,
  parsePatScopes,
  patDisplayPrefix,
  patMayCallRoute,
  readDryRun,
} from "../../src/lib/auth/pat-token";

// TASK-123 token helpers and the pure request rules of the token gate
// (`B05-L1-04`, `B05-L1-05`, `B05-L1-06`).

const TOKEN = `dtp_${"Ab9_-".repeat(8)}xyz`;

describe("token generation and storage form", () => {
  it("generates distinct dtp_ tokens of 256 random bits", () => {
    const tokens = Array.from({ length: 200 }, generatePatToken);
    expect(new Set(tokens).size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(PAT_TOKEN_PATTERN);
      expect(Buffer.from(token.slice(4), "base64url")).toHaveLength(32);
    }
  });

  it("hashes the whole token to SHA-256 hex and keeps 12 characters to recognize it", async () => {
    expect(await hashPatToken(TOKEN)).toBe(createHash("sha256").update(TOKEN).digest("hex"));
    expect(patDisplayPrefix(TOKEN)).toBe("dtp_Ab9_-Ab9");
  });
});

describe("Authorization header", () => {
  it("reads exactly `Bearer <token>`", () => {
    expect(parsePatAuthorization(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(isPatTokenShape(TOKEN)).toBe(true);
  });

  it.each([
    ["an empty header", ""],
    ["the scheme alone", "Bearer"],
    ["an empty token", "Bearer "],
    ["no scheme", TOKEN],
    ["another scheme", `Basic ${TOKEN}`],
    ["a lowercase scheme", `bearer ${TOKEN}`],
    ["two spaces", `Bearer  ${TOKEN}`],
    ["a trailing space", `Bearer ${TOKEN} `],
    ["a trailing newline", `Bearer ${TOKEN}\n`],
    ["another prefix", `Bearer xyz_${TOKEN.slice(4)}`],
    ["an uppercase prefix", `Bearer DTP_${TOKEN.slice(4)}`],
    ["42 characters", `Bearer ${TOKEN.slice(0, -1)}`],
    ["44 characters", `Bearer ${TOKEN}x`],
    ["a character outside base64url", `Bearer ${TOKEN.slice(0, -1)}+`],
    ["two credentials", `Bearer ${TOKEN}, Bearer ${TOKEN}`],
  ])("refuses %s", (_label, header) => {
    expect(parsePatAuthorization(header)).toBeNull();
  });
});

describe("token in the URL", () => {
  it.each(["token=x", "access_token=x", "pat=x", "a=1&token=", "TOKEN=x", "Access_Token=x", "%74oken=x"])(
    "finds one in ?%s",
    (query) => expect(hasTokenQueryParam(new URLSearchParams(query))).toBe(true),
  );
  it.each(["", "q=token", "tokens=x", "path=1"])("finds none in ?%s", (query) => {
    expect(hasTokenQueryParam(new URLSearchParams(query))).toBe(false);
  });
});

describe("stored scopes", () => {
  it("keeps known scopes in catalogue order and drops the rest", () => {
    expect(parsePatScopes('["tasks:write","admin:all","projects:read"]')).toEqual(["projects:read", "tasks:write"]);
  });
  it.each(["", "not json", "{}", "null", '"tasks:write"', "[]", "[1]"])("opens nothing for %j", (json) => {
    expect(parsePatScopes(json)).toEqual([]);
  });
});

describe("route scope", () => {
  it("opens a mapped route only to its own scope", () => {
    for (const owner of PAT_SCOPES) {
      for (const route of PAT_SCOPE_ROUTES[owner]) {
        for (const scope of PAT_SCOPES) {
          expect(patMayCallRoute([scope], route), `${scope} ${route}`).toBe(scope === owner);
        }
      }
    }
  });

  it("opens GET /me to any scope and nothing else by default", () => {
    expect(patMayCallRoute(["client:preview"], "GET /api/v1/me")).toBe(true);
    for (const route of [
      null,
      "HEAD /api/v1/me",
      "HEAD /api/v1/projects",
      "POST /api/v1/projects",
      "GET /api/v1/projects/",
      "GET /api/v1/members",
      "ALL /api/*",
    ]) {
      expect(patMayCallRoute(PAT_SCOPES, route), String(route)).toBe(false);
    }
  });
});

describe("strict dry-run flag", () => {
  const ROUTE = DRY_RUN_ROUTES[0];
  const read = (query: string, header: string | null, route: string | null = ROUTE) =>
    readDryRun(new URLSearchParams(query), new Headers(header === null ? {} : { "X-Dotteam-Dry-Run": header }), route);
  const { dryRunInvalid, dryRunUnsupported } = INTEGRATION_REJECTION_REASONS;

  it("is off without a flag, on any route", () => {
    expect(read("", null)).toEqual({ kind: "none" });
    expect(read("other=1", null, null)).toEqual({ kind: "none" });
  });

  it.each([
    ["dryRun=1", null],
    ["", "1"],
    ["dryRun=1", "1"],
  ])("accepts query %j with header %j on each allowlisted route", (query, header) => {
    for (const route of DRY_RUN_ROUTES) {
      expect(read(query, header, route), route).toEqual({ kind: "dry_run" });
    }
  });

  it.each([
    ["dryRun=true", null],
    ["dryRun=0", null],
    ["dryRun=", null],
    ["dryRun", null],
    ["dryRun=01", null],
    ["dryRun=1%20", null],
    ["dryRun=1&dryRun=1", null],
    ["dryRun=1&dryRun=0", null],
    ["dryRun=1", "0"],
    ["dryRun=0", "1"],
    ["", "true"],
    ["", ""],
    ["", "1, 1"],
    ["dryrun=1", null],
    ["DRYRUN=1", null],
    ["DryRun=true", null],
    ["dryRun=1&dryrun=1", null],
    ["dryrun=1", "1"],
  ])("refuses query %j with header %j on every route, naming the wrong one", (query, header) => {
    const queryIsRight = query === "" || query === "dryRun=1";
    for (const route of [ROUTE, "POST /api/v1/projects/:projectId/client/publish", "GET /api/v1/me", null]) {
      expect(read(query, header, route)).toEqual({
        kind: "refused",
        field: queryIsRight ? "X-Dotteam-Dry-Run" : "dryRun",
        reason: dryRunInvalid,
      });
    }
  });

  it.each([null, "GET /api/v1/me", "POST /api/v1/projects/:projectId/client/publish", "HEAD /api/v1/tasks/:taskId"])(
    "refuses a well-formed flag on %s",
    (route) => {
      const refused = { kind: "refused", reason: dryRunUnsupported };
      expect(read("dryRun=1", null, route)).toEqual({ ...refused, field: "dryRun" });
      expect(read("", "1", route)).toEqual({ ...refused, field: "X-Dotteam-Dry-Run" });
      expect(read("dryRun=1", "1", route)).toEqual({ ...refused, field: "dryRun" });
    },
  );
});
