/// <reference types="vite/client" />
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { blockersApi } from "../../worker/blockers";
import { commentsApi } from "../../worker/comments";
import { inboxApi } from "../../worker/inbox";
import { tasksApi } from "../../worker/tasks";
import { updatesApi } from "../../worker/updates";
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

// TASK-057 Worker mounts: the five Batch 02 module sub-apps are mounted at
// `/api/v1` behind the session and active-member gate, and an unrouted path
// in each module answers the TASK-035 404 envelope. Later lanes register
// routes in these modules, so the paths below are deeper than any planned
// route and the test never asserts that a module is empty.

const MODULES = [
  ["tasks", tasksApi, "/api/v1/tasks/no-route/a/b/c/d/e"],
  ["blockers", blockersApi, "/api/v1/blockers/no-route/a/b/c/d/e"],
  ["comments", commentsApi, "/api/v1/comments/no-route/a/b/c/d/e"],
  ["updates", updatesApi, "/api/v1/updates/no-route/a/b/c/d/e"],
  ["inbox", inboxApi, "/api/v1/inbox/no-route/a/b/c/d/e"],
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
    { ip: "203.0.113.57" },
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

describe("Batch 02 module sub-apps", () => {
  it.each(MODULES)("%s answers an unknown path with the 404 envelope for an active member", async (_name, _module, path) => {
    await expectApiError(await request(path, "GET", true), 404, "NOT_FOUND");
    await expectApiError(await request(path, "POST", true), 404, "NOT_FOUND");
  });

  it.each(MODULES)("%s is behind the session gate", async (_name, _module, path) => {
    await expectApiError(await request(path, "GET", false), 401, "AUTH_REQUIRED");
  });

  it("mounts every module at /api/v1 after the /api/v1/* gate", () => {
    const gate = workerIndexSource.indexOf('app.use("/api/v1/*", requireActiveMember);');
    expect(gate).toBeGreaterThan(-1);
    for (const name of ["tasksApi", "blockersApi", "commentsApi", "updatesApi", "inboxApi"]) {
      const mount = workerIndexSource.indexOf(`app.route(API_V1_BASE_PATH, ${name});`);
      expect(mount, name).toBeGreaterThan(gate);
    }
    expect(workerIndexSource).toContain('const API_V1_BASE_PATH = "/api/v1";');
  });
});
