/// <reference types="vite/client" />
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../../worker/index";
import { coordinationApi } from "../../worker/coordination";
import { handoversApi } from "../../worker/handovers";
import { jobsApi } from "../../worker/jobs";
import { projectPlanApi } from "../../worker/project-plan";
import { searchApi } from "../../worker/search";
import { expectApiError } from "../helpers/api-envelope";
import {
  AUTH_ORIGIN,
  TEST_OWNER,
  bootstrapTestOwner,
  cookieHeaderFrom,
  resetAuthTables,
  signIn,
} from "../helpers/auth-fixtures";
import workerIndexSource from "../../worker/index.ts?raw";

// TASK-078 Worker mounts (`B03-L1-04`, `B03-L1-06`): the five Batch 03 module
// sub-apps are mounted at `/api/v1` behind the session and active-member gate,
// unknown paths answer the TASK-035 404 envelope, and `scheduled()` delegates
// to `worker/scheduled.ts`.

const MODULES = [
  ["projectPlan", projectPlanApi, "/api/v1/projects/no-route/milestones/a/b/c"],
  ["handovers", handoversApi, "/api/v1/handovers/no-route/a/b/c"],
  ["search", searchApi, "/api/v1/search/no-route/a/b/c"],
  ["coordination", coordinationApi, "/api/v1/team-workspaces/no-route/a/b/c"],
  ["jobs", jobsApi, "/api/v1/jobs/no-route/a/b/c"],
] as const;

let cookie: string;

beforeAll(async () => {
  await resetAuthTables();
  const bootstrap = await bootstrapTestOwner();
  if (!bootstrap.ok) {
    throw new Error("owner bootstrap refused");
  }
  const response = await signIn(
    { email: TEST_OWNER.email, password: TEST_OWNER.password },
    { ip: "203.0.113.78" },
  );
  expect(response.status).toBe(200);
  cookie = cookieHeaderFrom(response);
});

function request(path: string, method: "GET" | "POST", withSession: boolean): Promise<Response> {
  const headers = new Headers();
  if (withSession) {
    headers.set("Cookie", cookie);
  }
  if (method === "POST") {
    headers.set("Origin", AUTH_ORIGIN);
    headers.set("Content-Type", "application/json");
  }
  return exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
    method,
    headers,
    body: method === "POST" ? "{}" : undefined,
  });
}

describe("Batch 03 module sub-apps and scheduled entry", () => {
  it.each(MODULES)("%s answers an unknown path with the 404 envelope for an active member", async (_name, _module, path) => {
    await expectApiError(await request(path, "GET", true), 404, "NOT_FOUND");
    await expectApiError(await request(path, "POST", true), 404, "NOT_FOUND");
  });

  it.each(MODULES)("%s is behind the session gate", async (_name, _module, path) => {
    await expectApiError(await request(path, "GET", false), 401, "AUTH_REQUIRED");
  });

  it("mounts every Batch 03 sub-app at /api/v1 after the /api/v1/* gate", () => {
    const gate = workerIndexSource.indexOf('app.use("/api/v1/*", requireActiveMember);');
    expect(gate).toBeGreaterThan(-1);
    for (const name of ["projectPlanApi", "handoversApi", "searchApi", "coordinationApi", "jobsApi"]) {
      const mount = workerIndexSource.indexOf(`app.route(API_V1_BASE_PATH, ${name});`);
      expect(mount, name).toBeGreaterThan(gate);
    }
  });

  it("exports scheduled() and completes cleanly through createScheduledController()", async () => {
    const controller = createScheduledController({ cron: "*/5 * * * *" });
    const ctx = createExecutionContext();
    await worker.scheduled(controller, env, ctx);
    await waitOnExecutionContext(ctx);
  });
});
