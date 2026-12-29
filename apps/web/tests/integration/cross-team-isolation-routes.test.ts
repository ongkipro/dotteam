/// <reference types="vite/client" />
import { beforeAll, describe, expect, it } from "vitest";
import { activityApi } from "../../worker/activity";
import { API_ME_PATH } from "../../worker/auth";
import { blockersApi } from "../../worker/blockers";
import { clientJourneyApi } from "../../worker/client-journey";
import { clientSharingApi } from "../../worker/client-sharing";
import { commentsApi } from "../../worker/comments";
import { conversationsApi } from "../../worker/conversations";
import { coordinationApi as coordinationSubApp } from "../../worker/coordination";
import {
  API_FILE_PATH,
  API_FILE_REVISIONS_PATH,
  API_FILES_PATH,
  FILE_DOWNLOAD_PATH,
  FILE_REVISION_DOWNLOAD_PATH,
} from "../../worker/files";
import { handoversApi } from "../../worker/handovers";
import { inboxApi } from "../../worker/inbox";
import { integrationsApi } from "../../worker/integrations";
import { jobsApi } from "../../worker/jobs";
import {
  API_MEMBER_OWNED_PROJECTS_PATH,
  API_MEMBER_REINSTATE_PATH,
  API_MEMBER_REMOVE_PATH,
  API_MEMBER_ROLE_PATH,
  API_MEMBER_SUSPEND_PATH,
  API_PROJECT_OWNER_PATH,
} from "../../worker/member-admin";
import { API_INVITATIONS_PATH, API_MEMBERS_PATH } from "../../worker/members";
import { projectPlanApi } from "../../worker/project-plan";
import { API_PROJECT_PATH, API_PROJECT_SUMMARY_PATH, API_PROJECTS_PATH } from "../../worker/projects";
import { searchApi } from "../../worker/search";
import { tasksApi } from "../../worker/tasks";
import { API_TEAM_MEMBER_PATH, API_TEAM_MEMBERS_PATH, API_TEAM_PATH, API_TEAMS_PATH } from "../../worker/teams";
import { updatesApi } from "../../worker/updates";
import workerIndexSource from "../../worker/index.ts?raw";
import { expectApiError } from "../helpers/api-envelope";
import type { CoordinationApiMember } from "../helpers/coordination-fixture";
import {
  ABSENT_TARGETS,
  isolationEffectCounts,
  isolationVersionSum,
  setupIsolationFixture,
  type IsolationFixture,
  type IsolationTargets,
} from "../helpers/isolation-fixture";
import { PROCESS_ROUTES, PROCESS_SUB_APPS, UNFINISHED_ROUTES } from "../helpers/isolation-process-apps";
import { seedIsolationRooms } from "../helpers/isolation-routes-conversations";
import {
  ISOLATION_ROUTES,
  ISOLATION_ROUTES_BY_MODULE,
  isolationRouteKey,
  sendIsolationRoute,
  type IsolationRoute,
} from "../helpers/isolation-routes";

// TASK-087 route matrix (AC-01, AC-14, DEC-020, `security.cross-team-verification`):
// the catalogue covers every route registered in `worker/index.ts` and the
// `/api/v1` module sub-apps, one `isolation-routes-<module>.ts` per module
// (TASK-097); for a reader outside a project every
// route naming one of its records answers exactly as for an absent id
// (detail reads `404 NOT_FOUND`, commands the same 403/404 code), with no
// row or version changed, while a reader inside the project gets `200`.

/**
 * Route constants `worker/index.ts` passes to `app.<method>()`, by the
 * identifier it uses; the registrations themselves are parsed from its
 * source, so a new route or mount there fails the catalogue test until it is
 * named here and catalogued.
 */
const INDEX_ROUTE_CONSTANTS: Readonly<Record<string, string>> = {
  API_ME_PATH,
  API_FILES_PATH,
  API_FILE_REVISIONS_PATH,
  API_FILE_PATH,
  API_PROJECT_SUMMARY_PATH,
  API_PROJECTS_PATH,
  API_PROJECT_PATH,
  API_TEAMS_PATH,
  API_TEAM_PATH,
  API_TEAM_MEMBERS_PATH,
  API_TEAM_MEMBER_PATH,
  API_MEMBERS_PATH,
  API_INVITATIONS_PATH,
  API_MEMBER_OWNED_PROJECTS_PATH,
  API_MEMBER_ROLE_PATH,
  API_MEMBER_SUSPEND_PATH,
  API_MEMBER_REINSTATE_PATH,
  API_MEMBER_REMOVE_PATH,
  API_PROJECT_OWNER_PATH,
  FILE_DOWNLOAD_PATH,
  FILE_REVISION_DOWNLOAD_PATH,
};

/** Module sub-apps mounted with `app.route(API_V1_BASE_PATH, <name>)`, by that name. */
const MODULE_SUB_APPS: Readonly<Record<string, { routes: readonly { method: string; path: string }[] }>> = {
  tasksApi,
  blockersApi,
  commentsApi,
  updatesApi,
  inboxApi,
  projectPlanApi,
  handoversApi,
  searchApi,
  coordinationApi: coordinationSubApp,
  jobsApi,
  clientJourneyApi,
  clientSharingApi,
  integrationsApi,
  activityApi,
  conversationsApi,
  ...PROCESS_SUB_APPS,
};

/**
 * `app.route(<base>, <name>)` mounts outside `/api/v1`: the public journey
 * sub-app at `/p`, whose routes are public by design and covered by the
 * `public-journey-*` and `client-leakage-*` suites, not this matrix. The
 * GitHub webhook app (authenticated by signature) and the MCP app (token gate
 * only) hold no `/api/v1` route either; TASK-128 and TASK-125 cover them.
 */
const PUBLIC_MOUNTS = new Set([
  "PUBLIC_JOURNEY_BASE_PATH publicJourneyApp",
  "GITHUB_WEBHOOK_BASE_PATH githubWebhookApp",
  "MCP_BASE_PATH mcpApp",
]);

/**
 * The only `worker/index.ts` registrations outside the catalogue:
 * - `GET API_HEALTH_PATH`: public liveness probe, no data;
 * - `on "/api/auth/*"`: Better Auth plus the owner-only identity endpoints
 *   (`/api/auth/invitation/create`, `/invitation/revoke`, `/recovery/issue`,
 *   `IDENTITY_PATHS`), whose Director/CTO/Staff 403 is asserted in
 *   `cross-team-isolation-authority.test.ts`;
 * - `all` fallbacks: the 404 envelope, the neutral share denial and static assets.
 */
const INDEX_UNCATALOGUED = new Set([
  "get API_HEALTH_PATH",
  'on "/api/auth/*"',
  'all "/api/*"',
  'all "/mcp/*"',
  'all "/.well-known/*"',
  'all "/files/*"',
  'all "/p/*"',
  'all "*"',
]);

/** `app` calls `worker/index.ts` may make: the parsed registrations, middleware, error handler and fetch. */
const INDEX_APP_CALLS = new Set(["get", "post", "put", "patch", "delete", "on", "all", "route", "use", "onError", "fetch"]);

interface ParsedIndexRoutes {
  routeKeys: string[];
  mounts: string[];
  unknown: string[];
}

/** Every `app.<method>(...)` and `app.route(...)` registration in `worker/index.ts`. */
function parseIndexRoutes(source: string): ParsedIndexRoutes {
  const code = source
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const routeKeys: string[] = [];
  const unknown: string[] = [];
  for (const match of code.matchAll(/\bapp\.(get|post|put|patch|delete|on|all)\(\s*(?:\[[^\]]*\]\s*,\s*)?([^,)]+?)\s*[,)]/g)) {
    const method = match[1] ?? "";
    const target = (match[2] ?? "").trim();
    const label = `${method} ${target}`;
    if (INDEX_UNCATALOGUED.has(label)) {
      continue;
    }
    const path = INDEX_ROUTE_CONSTANTS[target];
    if (method === "on" || method === "all" || path === undefined) {
      unknown.push(label);
      continue;
    }
    routeKeys.push(`${method.toUpperCase()} ${path}`);
  }
  // Any other `app.<name>(` (for example `mount`, `options`, `basePath`) is unknown.
  for (const match of code.matchAll(/\bapp\.(\w+)\(/g)) {
    if (!INDEX_APP_CALLS.has(match[1] ?? "")) {
      unknown.push(`app.${match[1] ?? ""}`);
    }
  }
  const mounts: string[] = [];
  for (const match of code.matchAll(/\bapp\.route\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/g)) {
    if (PUBLIC_MOUNTS.has(`${match[1] ?? ""} ${match[2] ?? ""}`)) {
      continue;
    }
    if (match[1] !== "API_V1_BASE_PATH") {
      unknown.push(`route ${match[1] ?? ""}`);
    }
    mounts.push(match[2] ?? "");
  }
  return { routeKeys, mounts, unknown };
}

function registeredRouteKeys(): string[] {
  const parsed = parseIndexRoutes(workerIndexSource);
  const moduleKeys = parsed.mounts.flatMap((name) =>
    (MODULE_SUB_APPS[name]?.routes ?? []).map((entry) => `${entry.method} /api/v1${entry.path}`),
  );
  return [...parsed.routeKeys, ...moduleKeys].sort();
}

let fixture: IsolationFixture;

beforeAll(async () => {
  fixture = await setupIsolationFixture();
  await seedIsolationRooms(fixture.owner.userId);
}, 60_000);

const ID_ROUTES = ISOLATION_ROUTES.filter((entry) => entry.kind !== "collection");
const DETAIL_ROUTES = ISOLATION_ROUTES.filter((entry) => entry.kind === "detail");
const RESTRICTED_ROUTES = ISOLATION_ROUTES.filter((entry) => entry.kind === "restricted-detail");
const DIRECTORY_ROUTES = ISOLATION_ROUTES.filter((entry) => entry.kind === "org-directory");

/** Whether `member` reads the directory of `entry`, so its answers are no refusals to compare. */
const readsDirectory = (member: CoordinationApiMember, { kind, reader }: IsolationRoute) =>
  kind === "org-directory" &&
  (member === fixture.owner || (reader === "leader" && [fixture.deliveryDirector, fixture.designCto].includes(member)));

/** The statuses a route may refuse a hidden record with. */
function refusalsOf({ kind, refusal }: IsolationRoute): readonly number[] {
  if (kind === "org-directory") return [403];
  if (kind === "detail" || kind === "restricted-detail") return [404];
  return refusal === undefined ? [403, 404] : [refusal];
}

/** A refusal: the status and every envelope field except the per-request `requestId`. */
interface Answer {
  status: number;
  error: string | null;
  message: string | null;
  reason: string | null;
  fieldErrors: string | null;
  envelope: boolean;
}

/** The JSON object `text` holds, or `{}` for anything else. */
function parsedObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text();
  const parsed = parsedObject(text);
  const envelope =
    parsed.ok === false &&
    typeof parsed.error === "string" &&
    typeof parsed.message === "string" &&
    typeof parsed.requestId === "string" &&
    (parsed.reason === undefined || typeof parsed.reason === "string");
  return {
    status: response.status,
    error: typeof parsed.error === "string" ? parsed.error : null,
    message: typeof parsed.message === "string" ? parsed.message : null,
    reason: typeof parsed.reason === "string" ? parsed.reason : null,
    fieldErrors: parsed.fieldErrors === undefined ? null : JSON.stringify(parsed.fieldErrors),
    envelope,
  };
}

function describeAnswer(answer: Answer): string {
  return JSON.stringify(answer);
}

/**
 * Every id route as `member` against `hidden` and against absent ids: both
 * must be the JSON error envelope with the same status, `error`, `message`,
 * `reason` and `fieldErrors`; a detail read and an unfinished route `404
 * NOT_FOUND`, a directory `403`, a create with `refusal` that status, a command
 * or a member-scoped read 403 or 404; and nothing may change.
 */
async function expectHiddenLikeAbsent(member: CoordinationApiMember, hidden: IsolationTargets): Promise<void> {
  const counts = await isolationEffectCounts();
  const versions = await isolationVersionSum();
  const mismatches: string[] = [];
  for (const entry of ID_ROUTES.filter((candidate) => !readsDirectory(member, candidate))) {
    const key = isolationRouteKey(entry);
    const hiddenAnswer = await answerOf(await sendIsolationRoute(member, entry, hidden));
    const absentAnswer = await answerOf(await sendIsolationRoute(member, entry, ABSENT_TARGETS));
    if (!hiddenAnswer.envelope || !absentAnswer.envelope) {
      mismatches.push(`${key}: not the error envelope: hidden ${describeAnswer(hiddenAnswer)} absent ${describeAnswer(absentAnswer)}`);
      continue;
    }
    if (describeAnswer(hiddenAnswer) !== describeAnswer(absentAnswer)) {
      mismatches.push(`${key}: hidden ${describeAnswer(hiddenAnswer)} vs absent ${describeAnswer(absentAnswer)}`);
    }
    if (!refusalsOf(entry).includes(hiddenAnswer.status) || (hiddenAnswer.status === 404 && hiddenAnswer.error !== "NOT_FOUND")) {
      mismatches.push(`${key}: ${entry.kind} answered ${hiddenAnswer.status} ${hiddenAnswer.error}, not ${refusalsOf(entry).join(" or ")}`);
    }
  }
  expect(mismatches).toEqual([]);
  expect(await isolationEffectCounts()).toEqual(counts);
  expect(await isolationVersionSum()).toBe(versions);
}

describe("route catalogue", () => {
  it("parses every registration of worker/index.ts into a known route, mount or allowlisted entry", () => {
    const parsed = parseIndexRoutes(workerIndexSource);
    expect(parsed.unknown).toEqual([]);
    expect([...parsed.mounts].sort()).toEqual(Object.keys(MODULE_SUB_APPS).sort());
    // Every path constant in INDEX_ROUTE_CONSTANTS appears in at least one registration.
    const registeredPaths = new Set(parsed.routeKeys.map((key) => key.slice(key.indexOf(" ") + 1)));
    expect(registeredPaths.size).toBe(Object.keys(INDEX_ROUTE_CONSTANTS).length);
    // The parser sees a registration added to the source (self-check).
    const added = parseIndexRoutes(
      `${workerIndexSource}\napp.get("/api/v1/new", handler);\napp.route(API_V1_BASE_PATH, newApi);\napp.mount("/x", handler);`,
    );
    expect(added.unknown).toEqual(['get "/api/v1/new"', "app.mount"]);
    expect(added.mounts).toContain("newApi");
    // Only the named mounts outside `/api/v1` are allowlisted; any other base is unknown.
    const publicMount = parseIndexRoutes(`app.route(PUBLIC_JOURNEY_BASE_PATH, publicJourneyApp);\napp.route("/x", otherApi);`);
    expect(publicMount.mounts).toEqual(["otherApi"]);
    expect(publicMount.unknown).toEqual(['route "/x"']);
  });

  it("covers every route registered on the Worker, once", () => {
    const catalogued = ISOLATION_ROUTES.map(isolationRouteKey).sort();
    expect(new Set(catalogued).size).toBe(catalogued.length);
    expect(catalogued).toEqual(registeredRouteKeys());
  });

  it("catalogues each module's routes in its own module file", () => {
    expect(Object.keys(ISOLATION_ROUTES_BY_MODULE).sort()).toEqual(["index", ...Object.keys(MODULE_SUB_APPS)].sort());
    const parsed = parseIndexRoutes(workerIndexSource);
    expect(ISOLATION_ROUTES_BY_MODULE.index.map(isolationRouteKey).sort()).toEqual([...parsed.routeKeys].sort());
    for (const [name, subApp] of Object.entries(MODULE_SUB_APPS)) {
      const catalogued = (ISOLATION_ROUTES_BY_MODULE[name as keyof typeof ISOLATION_ROUTES_BY_MODULE] ?? [])
        .map(isolationRouteKey)
        .sort();
      const registered = subApp.routes.map((entry) => `${entry.method} /api/v1${entry.path}`).sort();
      expect(catalogued, name).toEqual(registered);
    }
  });
});

describe("routes of the process modules", () => {
  it("are restricted-detail exactly while their handler is not written", () => {
    const kinds = new Map(ISOLATION_ROUTES.map((entry) => [isolationRouteKey(entry), entry.kind]));
    // A finished route needs its final kind; a list or create that names no record has it from the start.
    expect(RESTRICTED_ROUTES.map(isolationRouteKey).filter((key) => !UNFINISHED_ROUTES.has(key))).toEqual([]);
    expect([...UNFINISHED_ROUTES].filter((key) => !["restricted-detail", "collection"].includes(kinds.get(key) ?? ""))).toEqual([]);
    // Everything of TASK-137 itself is finished.
    expect(PROCESS_ROUTES.filter(({ key }) => key.includes("modules") && UNFINISHED_ROUTES.has(key))).toEqual([]);
  });

  it("answer the neutral 404 to people inside too while they are not written, and write nothing", async () => {
    const counts = await isolationEffectCounts();
    const versions = await isolationVersionSum();
    const answers = new Set<string>();
    for (const member of [fixture.owner, fixture.deliveryDirector, fixture.dualStaff]) {
      for (const entry of ISOLATION_ROUTES.filter((candidate) => UNFINISHED_ROUTES.has(isolationRouteKey(candidate)))) {
        answers.add(describeAnswer(await answerOf(await sendIsolationRoute(member, entry, fixture.shared))));
      }
    }
    const unknownPath = await answerOf(await sendIsolationRoute(fixture.owner, { method: "GET", route: "", kind: "detail", path: () => "/api/v1/no-such-route" }, fixture.shared));
    expect(unknownPath.status).toBe(404);
    expect([...answers].filter((answer) => answer !== describeAnswer(unknownPath))).toEqual([]);
    expect(await isolationEffectCounts()).toEqual(counts);
    expect(await isolationVersionSum()).toBe(versions);
  }, 120_000);
});

describe("directories", () => {
  it("name their readers, and only a directory does", () => {
    expect(ISOLATION_ROUTES.filter((entry) => (entry.kind === "org-directory") !== (entry.reader !== undefined)).map(isolationRouteKey)).toEqual([]);
    expect(DIRECTORY_ROUTES.map(isolationRouteKey)).toEqual(expect.arrayContaining(["GET /api/v1/settings/modules", "PUT /api/v1/settings/modules/:moduleId"]));
  });

  it("give everybody below the reader one 403 for a known and an unknown id, and write nothing", async () => {
    const counts = await isolationEffectCounts();
    const versions = await isolationVersionSum();
    const answers = new Map<string, string[]>();
    for (const member of [fixture.deliveryDirector, fixture.designCto, fixture.deliveryStaff, fixture.designStaff, fixture.dualStaff, fixture.opsStaff]) {
      for (const entry of DIRECTORY_ROUTES.filter((candidate) => !readsDirectory(member, candidate))) {
        for (const targets of [fixture.shared, fixture.design, ABSENT_TARGETS]) {
          const answer = await answerOf(await sendIsolationRoute(member, entry, targets));
          expect(answer, `${member.userId} ${isolationRouteKey(entry)}`).toMatchObject({ status: 403, error: "FORBIDDEN", envelope: true });
          const seen = describeAnswer(answer);
          answers.set(seen, [...(answers.get(seen) ?? []), `${member.userId} ${isolationRouteKey(entry)}`]);
        }
      }
    }
    expect([...answers.keys()]).toHaveLength(1);
    expect(await isolationEffectCounts()).toEqual(counts);
    expect(await isolationVersionSum()).toBe(versions);
  }, 120_000);

  it("serve every read to their readers", async () => {
    for (const entry of DIRECTORY_ROUTES.filter(({ method }) => method === "GET")) {
      for (const member of [fixture.owner, fixture.deliveryDirector].filter((candidate) => readsDirectory(candidate, entry))) {
        const response = await sendIsolationRoute(member, entry, fixture.shared);
        expect(response.status, `${member.userId} ${isolationRouteKey(entry)}`).toBe(200);
        await response.arrayBuffer();
      }
    }
  });
});

describe("hidden records answer like absent ones", () => {
  it("Ops Staff gets the absent-id answer on every route naming a Shared project record", async () => {
    await expectHiddenLikeAbsent(fixture.opsStaff, fixture.shared);
  }, 120_000);

  it("Ops Staff gets the absent-id answer on every route naming a Design Private record", async () => {
    await expectHiddenLikeAbsent(fixture.opsStaff, fixture.design);
  }, 120_000);

  it("Delivery Staff gets the absent-id answer on every route naming a Design Private record", async () => {
    await expectHiddenLikeAbsent(fixture.deliveryStaff, fixture.design);
  }, 120_000);

  it("the Delivery Director gets the absent-id answer on every route naming a Design Private record", async () => {
    await expectHiddenLikeAbsent(fixture.deliveryDirector, fixture.design);
  }, 120_000);
});

describe("readers inside the project", () => {
  it("serve every detail read of the Shared project to Delivery and Design members alike", async () => {
    for (const member of [fixture.deliveryStaff, fixture.designStaff, fixture.dualStaff, fixture.owner]) {
      // A team and its workflow belong to one side of the Shared project.
      const { teamId, workflowId } = member === fixture.designStaff ? fixture.design : fixture.shared;
      const targets = { ...fixture.shared, teamId, workflowId };
      for (const entry of DETAIL_ROUTES) {
        const response = await sendIsolationRoute(member, entry, targets);
        expect(response.status, `${member.userId} ${isolationRouteKey(entry)}`).toBe(200);
        await response.arrayBuffer();
      }
    }
  }, 120_000);

  it("serve every detail read of the Design Private project to Design members only", async () => {
    for (const member of [fixture.designStaff, fixture.designCto, fixture.dualStaff]) {
      for (const entry of DETAIL_ROUTES) {
        const response = await sendIsolationRoute(member, entry, fixture.design);
        expect(response.status, `${member.userId} ${isolationRouteKey(entry)}`).toBe(200);
        await response.arrayBuffer();
      }
    }
  }, 120_000);

  it("refuses an unknown path below /api/v1 with the 404 envelope", async () => {
    await expectApiError(
      await sendIsolationRoute(fixture.opsStaff, { method: "GET", route: "", kind: "detail", path: () => "/api/v1/projects/x/secrets" }, fixture.shared),
      404,
      "NOT_FOUND",
    );
  });
});
