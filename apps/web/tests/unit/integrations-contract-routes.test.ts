import { readFileSync } from "node:fs";
import {
  DRY_RUN_ROUTES,
  PAT_ANY_SCOPE_ROUTE,
  PAT_SCOPE_ROUTES,
  patRouteAccess,
} from "@dotteam/shared/contracts/integrations";
import { beforeAll, describe, expect, it, vi } from "vitest";

// TASK-122: the token allowlist and `docs/openapi.json` against the routes the
// Worker really serves (`B05-L1-02`, `B05-L1-05`). The routes come from the
// Hono app itself: a new route fails here until it is described, and a renamed
// one until the scope map follows.

type App = { routes: { method: string; path: string }[] };

const apps = vi.hoisted(() => [] as App[]);
vi.mock("hono", async (importOriginal) => {
  const original = await importOriginal<{ Hono: new () => App }>();
  class RecordedHono extends original.Hono {
    constructor() {
      super();
      apps.push(this);
    }
  }
  return { ...original, Hono: RecordedHono };
});

/** Batch 05 routes, described before the Worker serves them (TASK-123 to TASK-128). */
const PLANNED = [
  "GET /api/v1/integrations/tokens",
  "POST /api/v1/integrations/tokens",
  "POST /api/v1/integrations/tokens/:tokenId/revoke",
  "GET /api/v1/integrations/github-mappings",
  "POST /api/v1/integrations/github-mappings",
  "POST /api/v1/integrations/github-mappings/:mappingId/revoke",
  "POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret",
  "GET /api/v1/activity",
  "POST /api/webhooks/github/:mappingId",
  "POST /mcp",
];

const document: {
  paths: Record<string, object>;
  components: { parameters: { IdempotencyKey: { schema: { pattern: string } } } };
} = JSON.parse(readFileSync(new URL("../../../../docs/openapi.json", import.meta.url), "utf8"));
const { paths } = document;
const described = Object.entries(paths).flatMap(([path, item]) =>
  Object.keys(item).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`),
);

/** Every `METHOD /path` with a handler of its own; Better Auth serves `/api/auth/*` itself. */
let served: string[];

// Compiles and loads the whole Worker: on a busy machine that can take longer than the 10 s of a hook.
beforeAll(async () => {
  // `as string` keeps the Worker and its runtime types out of this Node type check.
  await import("../../worker/index" as string);
  const root = apps.find((app) => app.routes.some((route) => route.path === "/api/health"));
  served = [
    ...new Set(
      root?.routes
        .filter((route) => route.method !== "ALL" && !route.path.startsWith("/api/auth/"))
        .map((route) => `${route.method} ${route.path}`),
    ),
  ];
}, 60_000);

describe("the Worker's own route list", () => {
  it("is read from the mounted app, sub-apps included", () => {
    expect(served).toEqual(
      expect.arrayContaining([
        "GET /api/health",
        "GET /api/v1/me",
        "POST /api/v1/files",
        "PATCH /api/v1/tasks/:taskId",
        "GET /files/:fileId",
        "GET /p/:token",
      ]),
    );
  });
});

describe("personal access token routes", () => {
  it("are all served by the Worker, with its own parameter names", () => {
    const mapped = [...Object.values(PAT_SCOPE_ROUTES).flat(), PAT_ANY_SCOPE_ROUTE, ...DRY_RUN_ROUTES];
    expect(mapped.filter((route) => !served.includes(route))).toEqual([]);
  });

  it("are the only ones a token may call: every other served route is refused", () => {
    const open: string[] = [...Object.values(PAT_SCOPE_ROUTES).flat(), PAT_ANY_SCOPE_ROUTE];
    const closed = served.filter((route) => !open.includes(route));
    expect(closed.length).toBeGreaterThan(50);
    expect(closed.filter((route) => patRouteAccess(route) !== null)).toEqual([]);
  });

  // `strictly 403 for ANY PAT actor` (B05-L1-05) and the exclusions of the contract.
  it.each([
    ["members and their roles", /^\w+ \/api\/v1\/members(?:\/|$)/],
    ["invitations", /^\w+ \/api\/v1\/invitations(?:\/|$)/],
    ["teams", /^\w+ \/api\/v1\/(?:teams|projects\/:projectId\/teams)(?:\/|$)/],
    ["project creation, owner, state, health override and archive", /^(?!GET)\w+ \/api\/v1\/projects(?:\/:projectId\/(?:owner|lifecycle|health\/override|archive|unarchive))?$/],
    ["the plan: baselines, milestones and KPIs", /^(?!GET)\w+ \/api\/v1\/projects\/:projectId\/(?:baselines|milestones|period-kpis)(?:\/|$)/],
    ["the client page: draft, publications, approvals and cadence", /^(?!GET)\w+ \/api\/v1\/projects\/:projectId\/(?:client\/|publication-cadence)/],
    ["client links", /^\w+ \/api\/v1\/projects\/:projectId\/share-links(?:\/|$)/],
    ["existing evidence", /^\w+ \/api\/v1\/tasks\/:taskId\/evidence\/:evidenceId\//],
    ["handover decisions", /^(?!GET)\w+ \/api\/v1\/.*handovers(?:\/|$)/],
    ["jobs", /^\w+ \/api\/v1\/jobs(?:\/|$)/],
    ["files", /^\w+ (?:\/api\/v1)?\/files(?:\/|$)/],
    ["every delete", /^DELETE /],
    ["every route outside /api/v1", /^\w+ (?!\/api\/v1\/)/],
  ])("never open %s", (_area, pattern) => {
    const area = served.filter((route) => pattern.test(route));
    // The Worker serves each area today, so the pattern is checked against real routes.
    expect(area).not.toEqual([]);
    expect(area.filter((route) => patRouteAccess(route) !== null)).toEqual([]);
  });

  it("never open the Batch 05 administration, activity log, webhook or evidence acceptance", () => {
    const closed = [...PLANNED, "POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept"];
    expect(closed.filter((route) => patRouteAccess(route) !== null)).toEqual([]);
  });
});

describe("docs/openapi.json", () => {
  it("describes every route the Worker serves", () => {
    expect(served.filter((route) => !described.includes(route))).toEqual([]);
  });

  it("describes nothing else but the Batch 05 routes, all of them", () => {
    expect(PLANNED.filter((route) => !described.includes(route))).toEqual([]);
    expect(described.filter((route) => !served.includes(route) && !PLANNED.includes(route))).toEqual([]);
  });

  it("repeats the Worker's upload limits", async () => {
    const upload = JSON.stringify(paths["/api/v1/files"]);
    const { MAX_UPLOAD_BYTES } = await import("../../src/lib/files/upload-stream" as string);
    const { MAX_FILENAME_LENGTH } = await import("../../src/lib/files/file-upload" as string);
    const { FILE_CONTENT_TYPES } = await import("../../src/db/files-schema" as string);
    expect(upload).toContain(`at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MiB`);
    expect(upload).toContain(`"maxLength":${MAX_FILENAME_LENGTH}`);
    expect(upload).toContain(`"enum":${JSON.stringify(FILE_CONTENT_TYPES)}`);
  });

  it("repeats the Worker's Idempotency-Key format", async () => {
    const { checkIdempotencyKey } = await import("../../src/lib/files/file-idempotency" as string);
    const format = new RegExp(document.components.parameters.IdempotencyKey.schema.pattern);
    for (const key of ["a", "Task.create:0_1-Z", "k".repeat(128)]) {
      expect([key, format.test(key), checkIdempotencyKey(key).ok]).toEqual([key, true, true]);
    }
    for (const key of ["", "k".repeat(129), "two words", "clé", "a/b", "a\n"]) {
      expect([key, format.test(key), checkIdempotencyKey(key).ok]).toEqual([key, false, false]);
    }
  });
});
