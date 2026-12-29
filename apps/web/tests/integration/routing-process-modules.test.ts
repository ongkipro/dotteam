/// <reference types="vite/client" />
import { DRY_RUN_HEADER, DRY_RUN_QUERY_PARAM, INTEGRATION_REJECTION_REASONS, PAT_SCOPES } from "@dotteam/shared/contracts/integrations";
import type { ModuleRegistryId } from "@dotteam/shared/contracts/modules";
import { beforeAll, describe, expect, it } from "vitest";
import { moduleOfHandler } from "../../worker/module-gate";
import workerIndexSource from "../../worker/index.ts?raw";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { callWorker, everyRow } from "../helpers/integrations-security-fixture";
import { setupIsolationFixture, type IsolationFixture } from "../helpers/isolation-fixture";
import { PROCESS_ROUTES, PROCESS_SUB_APPS } from "../helpers/isolation-process-apps";
import { ISOLATION_ROUTES, isolationRouteKey } from "../helpers/isolation-routes";
import { insertPat } from "../helpers/pat-fixture";

// TASK-137 mounts (AC-01, AC-14, DEC-018): the 64 routes of the process
// modules, each behind the member gate and marked with its module. The list
// below is written by hand from Register D, so neither the code nor the
// document can move it.

type Module = ModuleRegistryId | null;
const REGISTER_D: readonly (readonly [route: string, module: Module])[] = (
  [
    [null, ["GET /modules", "GET /settings/modules", "PUT /settings/modules/:moduleId"]],
    [null, ["GET /resource-scopes", "GET /resource-scopes/people"]],
    [
      "knowledge",
      [
        "GET /documents",
        "POST /documents",
        "GET /documents/:documentId",
        "PATCH /documents/:documentId",
        "GET /documents/:documentId/versions/:version",
        "GET /documents/:documentId/revisions",
        "GET /documents/:documentId/revisions/:revision",
        "POST /documents/:documentId/revisions",
        "POST /documents/:documentId/publish",
        "POST /documents/:documentId/restore",
        "POST /documents/:documentId/archive",
        "POST /documents/:documentId/unarchive",
        "POST /documents/:documentId/tasks",
        "DELETE /documents/:documentId/tasks/:taskId",
        "POST /documents/:documentId/attachments",
        "DELETE /documents/:documentId/attachments/:attachmentId",
      ],
    ],
    [
      "workflows",
      [
        "GET /workflows",
        "POST /workflows",
        "GET /workflows/:workflowId",
        "PATCH /workflows/:workflowId",
        "POST /workflows/:workflowId/publish",
        "POST /workflows/:workflowId/archive",
        "POST /workflows/:workflowId/unarchive",
        "GET /workflows/:workflowId/versions/:version",
        "GET /workflow-runs",
        "POST /workflow-runs",
        "GET /workflow-runs/:runId",
        "PATCH /workflow-runs/:runId",
        "GET /workflow-runs/:runId/events",
        "POST /workflow-runs/:runId/transitions",
        "POST /workflow-runs/:runId/steps/:stepId/transitions",
        "PUT /workflow-runs/:runId/steps/:stepId/assignee",
        "PUT /workflow-runs/:runId/steps/:stepId/checks",
        "POST /workflow-runs/:runId/steps/:stepId/evidence",
        "POST /workflow-runs/:runId/evidence/:evidenceId/withdraw",
      ],
    ],
    [
      "clients",
      [
        "GET /clients",
        "POST /clients",
        "GET /clients/:clientId",
        "PATCH /clients/:clientId",
        "POST /clients/:clientId/archive",
        "POST /clients/:clientId/unarchive",
        "POST /clients/:clientId/contacts",
        "PATCH /clients/:clientId/contacts/:contactId",
        "DELETE /clients/:clientId/contacts/:contactId",
        "GET /projects/:projectId/client-record",
        "PUT /projects/:projectId/client-record",
      ],
    ],
    [
      "requests",
      [
        "GET /requests",
        "POST /requests",
        "GET /requests/:requestId",
        "PATCH /requests/:requestId",
        "POST /requests/:requestId/transitions",
        "POST /requests/:requestId/accept",
        "POST /requests/:requestId/scope-changes",
        "POST /scope-changes/:scopeChangeId/decision",
      ],
    ],
    [null, ["GET /saved-views", "POST /saved-views", "PATCH /saved-views/:viewId", "DELETE /saved-views/:viewId", "POST /exports"]],
  ] as const
).flatMap(([module, routes]) => routes.map((route) => [route.replace(" ", " /api/v1"), module] as const));

const CATALOGUE = new Map(ISOLATION_ROUTES.map((entry) => [isolationRouteKey(entry), entry]));

let fixture: IsolationFixture;
beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

/** The catalogued request of `route` with `headers` as its only credential. */
function send(route: string, headers: Record<string, string>, query = ""): Promise<Response> {
  const entry = CATALOGUE.get(route);
  if (entry === undefined) throw new Error(`${route} is not catalogued`);
  const path = entry.path(fixture.shared);
  const { method } = entry;
  return callWorker(query === "" ? path : `${path}${path.includes("?") ? "&" : "?"}${query}`, {
    method,
    headers: {
      ...(method === "GET" ? {} : { Origin: AUTH_ORIGIN, "Content-Type": "application/json", "Idempotency-Key": `routing-${crypto.randomUUID()}` }),
      ...headers,
    },
    body: method === "GET" ? undefined : (entry.body?.(fixture.shared) ?? {}),
  });
}

/** Sends every route and checks that all of them together change no row. */
async function onEveryRoute(check: (route: string) => Promise<unknown>): Promise<void> {
  const before = await everyRow();
  for (const [route] of REGISTER_D) {
    try {
      await check(route);
    } catch (error) {
      throw new Error(`${route}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  expect(await everyRow()).toEqual(before);
}

describe("the 64 routes", () => {
  it("are registered by the nine sub-apps, each once", () => {
    expect(REGISTER_D).toHaveLength(64);
    expect(Object.keys(PROCESS_SUB_APPS)).toHaveLength(9);
    expect(PROCESS_ROUTES.map(({ key }) => key).sort()).toEqual(REGISTER_D.map(([route]) => route).sort());
  });

  it("carry the mark of their module", () => {
    expect(Object.fromEntries(PROCESS_ROUTES.map(({ key, handler }) => [key, moduleOfHandler(handler)]))).toEqual(Object.fromEntries(REGISTER_D));
  });

  it("are handlers only: no sub-app has middleware, which would run for every other one", () => {
    // `use()` and `all()` register the method ALL.
    expect(PROCESS_ROUTES.filter(({ key }) => key.startsWith("ALL ") || key.includes("*"))).toEqual([]);
  });

  it("are mounted after the member gate and the body limit, before the catch-all", () => {
    const gate = workerIndexSource.indexOf('app.use("/api/v1/*", requireActiveMember);');
    const limit = workerIndexSource.indexOf('app.use("/api/v1/*", limitCommandBody);');
    const end = workerIndexSource.indexOf('app.all("/api/*"');
    expect(Math.min(gate, limit)).toBeGreaterThan(-1);
    for (const name of Object.keys(PROCESS_SUB_APPS)) {
      const mount = workerIndexSource.indexOf(`app.route(API_V1_BASE_PATH, ${name});`);
      expect(mount, name).toBeGreaterThan(Math.max(gate, limit));
      expect(mount, name).toBeLessThan(end);
    }
  });
});

describe("the gate in front of them", () => {
  it("answers 401 without a session", async () => {
    await onEveryRoute(async (route) => expectApiError(await send(route, {}), 401, "AUTH_REQUIRED"));
  });

  it("answers 403 to the owner's token with every scope", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES, transportScope: "both" });
    await onEveryRoute(async (route) => expectApiError(await send(route, { Authorization: `Bearer ${token}` }), 403, "FORBIDDEN"));
  });

  it("answers 422 to a dry-run flag of a session and of a token", async () => {
    const { token } = await insertPat({ userId: fixture.owner.userId, scopes: PAT_SCOPES, transportScope: "both" });
    await onEveryRoute(async (route) => {
      for (const credential of [{ Cookie: fixture.owner.cookie }, { Authorization: `Bearer ${token}` }] as Record<string, string>[]) {
        for (const [field, flag, query] of [[DRY_RUN_QUERY_PARAM, {}, `${DRY_RUN_QUERY_PARAM}=1`], [DRY_RUN_HEADER, { [DRY_RUN_HEADER]: "1" }, ""]] as const) {
          await expectApiError(await send(route, { ...credential, ...flag }, query), 422, "VALIDATION_FAILED", {
            reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported,
            fieldErrors: { [field]: [expect.any(String) as string] },
          });
        }
      }
    });
  });
});
