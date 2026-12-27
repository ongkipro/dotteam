import {
  DRY_RUN_HEADER,
  DRY_RUN_QUERY_PARAM,
  DRY_RUN_ROUTES,
  INTEGRATION_REJECTION_REASONS,
  dryRunResponseSchema,
  type DryRunResponse,
} from "@dotteam/shared/contracts/integrations";
import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runGuardedMutation } from "../../src/lib/guarded-mutation";
import { isPlainRead, readOnlyD1 } from "../../src/lib/integrations/dry-run";
import { epochMsToInstant, toWibCalendarDate } from "@dotteam/shared";
import { expectApiError } from "../helpers/api-envelope";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { COORD_PROJECTS, COORD_TASKS, COORD_USERS } from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { resetIsolationRows, setupIsolationFixture, type IsolationFixture } from "../helpers/isolation-fixture";
import { insertPat } from "../helpers/pat-fixture";

// TASK-124 strict dry run (`B05-L1-06`, AC-INT-08): on each of the six routes a
// dry run gives the answer of the real request, and leaves every row of every
// table as it was, for a session and for a token, whether the request would be
// accepted or refused. The dry run always goes first and the real request with
// the same body second, so a rule only one of them knows fails here.

type Persona = "deliveryDirector" | "deliveryStaff" | "dualStaff" | "opsStaff";

interface RouteCase {
  route: (typeof DRY_RUN_ROUTES)[number];
  /** Who may do it: only a leader creates and edits tasks. */
  persona: Persona;
  method: "POST" | "PATCH" | "PUT";
  path: string;
  body: Record<string, unknown>;
  /** Status of the real request. */
  status: 200 | 201;
  wouldWrite: DryRunResponse["wouldWrite"];
  /** `expectedVersion` and `currentVersion` of the answer. */
  version: number | null;
}

const SHARED_TASK = `/api/v1/tasks/${COORD_TASKS.shared}`;
const TODAY = toWibCalendarDate(epochMsToInstant(Date.now()));

/** Dual Staff is the assignee of the Shared task. */
const CASES: readonly RouteCase[] = [
  {
    route: "POST /api/v1/projects/:projectId/tasks",
    persona: "deliveryDirector",
    method: "POST",
    path: `/api/v1/projects/${COORD_PROJECTS.shared}/tasks`,
    body: { title: "  Dry run task ", description: "Synthetic", dueDate: "2099-06-30" },
    status: 201,
    wouldWrite: {
      action: "task.created",
      resourceType: "task",
      resourceId: null,
      changes: [
        { field: "description", value: "Synthetic" },
        { field: "dueDate", value: "2099-06-30" },
        { field: "priority", value: 2 },
        { field: "title", value: "Dry run task" },
      ],
    },
    version: null,
  },
  {
    route: "PATCH /api/v1/tasks/:taskId",
    persona: "deliveryDirector",
    method: "PATCH",
    path: SHARED_TASK,
    body: { expectedVersion: 1, title: "Dry run title", dueDate: null },
    status: 200,
    wouldWrite: {
      action: "task.updated",
      resourceType: "task",
      resourceId: COORD_TASKS.shared,
      changes: [
        { field: "dueDate", value: null },
        { field: "title", value: "Dry run title" },
      ],
    },
    version: 1,
  },
  {
    route: "POST /api/v1/tasks/:taskId/transitions",
    persona: "dualStaff",
    method: "POST",
    path: `${SHARED_TASK}/transitions`,
    body: { expectedVersion: 1, to: "in_review" },
    status: 200,
    wouldWrite: {
      action: "task.transitioned",
      resourceType: "task",
      resourceId: COORD_TASKS.shared,
      changes: [{ field: "status", value: "in_review" }],
    },
    version: 1,
  },
  {
    route: "POST /api/v1/tasks/:taskId/blockers",
    persona: "dualStaff",
    method: "POST",
    path: `${SHARED_TASK}/blockers`,
    body: {
      ownerUserId: COORD_USERS.deliveryDirector,
      impact: "Synthetic impact",
      nextAction: "Synthetic action",
      followUpDate: "2099-06-20",
      critical: true,
    },
    status: 201,
    wouldWrite: {
      action: "blocker.raised",
      resourceType: "blocker",
      resourceId: null,
      changes: [
        { field: "critical", value: true },
        { field: "followUpDate", value: "2099-06-20" },
        { field: "impact", value: "Synthetic impact" },
        { field: "nextAction", value: "Synthetic action" },
        { field: "ownerUserId", value: COORD_USERS.deliveryDirector },
        { field: "required", value: true },
      ],
    },
    version: null,
  },
  {
    route: "POST /api/v1/projects/:projectId/updates",
    persona: "dualStaff",
    method: "POST",
    path: `/api/v1/projects/${COORD_PROJECTS.shared}/updates`,
    body: {
      periodStart: "2026-11-23",
      periodEnd: "2026-11-29",
      summary: "Dry run summary",
      completedTaskIds: [COORD_TASKS.shared],
    },
    status: 201,
    wouldWrite: {
      action: "update.created",
      resourceType: "project_update",
      resourceId: null,
      changes: [
        { field: "activeWork", value: "" },
        { field: "completedTaskIds", value: [COORD_TASKS.shared] },
        { field: "nextSteps", value: "" },
        { field: "periodEnd", value: "2026-11-29" },
        { field: "periodStart", value: "2026-11-23" },
        { field: "summary", value: "Dry run summary" },
      ],
    },
    version: null,
  },
  {
    route: "PUT /api/v1/checkins/today",
    persona: "dualStaff",
    method: "PUT",
    path: "/api/v1/checkins/today",
    body: { note: "Dry run note" },
    status: 201,
    wouldWrite: {
      action: "checkin.submitted",
      resourceType: "daily_checkin",
      resourceId: null,
      changes: [
        { field: "note", value: "Dry run note" },
        { field: "wibDate", value: TODAY },
      ],
    },
    version: null,
  },
];

interface Refusal {
  label: string;
  route: RouteCase["route"];
  persona?: Persona;
  path?: string;
  body: Record<string, unknown>;
  status: number;
  /** Run against the database first. */
  given?: string;
}

const TASKS = "POST /api/v1/projects/:projectId/tasks";
const PATCH = "PATCH /api/v1/tasks/:taskId";
const MOVE = "POST /api/v1/tasks/:taskId/transitions";
const BLOCK = "POST /api/v1/tasks/:taskId/blockers";
const UPDATE = "POST /api/v1/projects/:projectId/updates";
const CHECKIN = "PUT /api/v1/checkins/today";
const HIDDEN_TASK = `/api/v1/tasks/${COORD_TASKS.designPrivate}`;
const BLOCKER_BODY = { impact: "I", nextAction: "N", followUpDate: "2099-06-20" };
const UPDATE_BODY = { periodStart: "2026-11-23", periodEnd: "2026-11-29", summary: "S" };
const CLOSE_SHARED = `UPDATE project SET lifecycle = 'completed' WHERE id = '${COORD_PROJECTS.shared}'`;
const BUMP_TASK = `UPDATE task SET version = 4 WHERE id = '${COORD_TASKS.shared}'`;

const REFUSALS: readonly Refusal[] = [
  { label: "an invalid title", route: TASKS, body: { title: " " }, status: 422 },
  { label: "a leader-only field from Staff", route: TASKS, persona: "dualStaff", body: { title: "T", priority: 1 }, status: 403 },
  { label: "a hidden project", route: TASKS, persona: "opsStaff", body: { title: "T" }, status: 404 },
  { label: "a closed project", route: TASKS, body: { title: "T" }, status: 422, given: CLOSE_SHARED },
  { label: "an assignee outside the project", route: TASKS, persona: "deliveryDirector", body: { title: "T", assigneeUserId: COORD_USERS.opsStaff }, status: 422 },
  { label: "a stale version", route: PATCH, body: { expectedVersion: 1, title: "T" }, status: 409, given: BUMP_TASK },
  { label: "a version not reached yet", route: PATCH, body: { expectedVersion: 9, title: "T" }, status: 409 },
  { label: "no changed field", route: PATCH, body: { expectedVersion: 1 }, status: 422 },
  { label: "a hidden task", route: PATCH, persona: "deliveryDirector", path: HIDDEN_TASK, body: { expectedVersion: 1, title: "T" }, status: 404 },
  { label: "a stale version", route: MOVE, body: { expectedVersion: 1, to: "in_review" }, status: 409, given: BUMP_TASK },
  { label: "a move the flow does not have", route: MOVE, body: { expectedVersion: 1, to: "backlog" }, status: 422 },
  { label: "a member who is not the assignee", route: MOVE, persona: "deliveryStaff", body: { expectedVersion: 1, to: "in_review" }, status: 403 },
  { label: "a hidden task", route: MOVE, persona: "opsStaff", body: { expectedVersion: 1, to: "in_review" }, status: 404 },
  { label: "no impact", route: BLOCK, body: { ...BLOCKER_BODY, impact: "" }, status: 422 },
  { label: "a blocker owner outside the project", route: BLOCK, body: { ...BLOCKER_BODY, ownerUserId: COORD_USERS.opsStaff }, status: 422 },
  { label: "a hidden task", route: BLOCK, persona: "opsStaff", body: BLOCKER_BODY, status: 404 },
  { label: "a period that ends before it starts", route: UPDATE, body: { ...UPDATE_BODY, periodEnd: "2026-11-01" }, status: 422 },
  { label: "a completed task of another project", route: UPDATE, body: { ...UPDATE_BODY, completedTaskIds: [COORD_TASKS.delivery] }, status: 422 },
  { label: "a hidden project", route: UPDATE, persona: "opsStaff", body: UPDATE_BODY, status: 404 },
  { label: "a version without a check-in", route: CHECKIN, body: { note: "N", expectedVersion: 3 }, status: 409 },
  { label: "a note that is too long", route: CHECKIN, body: { note: "n".repeat(20_000) }, status: 422 },
];

let fixture: IsolationFixture;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
}, 60_000);

beforeEach(async () => {
  await resetIntegrationTables();
  await resetIsolationRows(fixture);
});

/** Every row of every table, so a write to any column of any table shows. */
async function wholeDatabase(): Promise<Record<string, unknown[]>> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name",
  ).all<{ name: string }>();
  const rows = await env.DB.batch(tables.map(({ name }) => env.DB.prepare(`SELECT * FROM "${name}"`)));
  return Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]?.results ?? []]));
}

type Credential = "a session" | "a token";

/** Headers of one persona, for a session or for a fresh token of theirs. */
async function credentialOf(kind: Credential, persona: Persona): Promise<Record<string, string>> {
  if (kind === "a session") {
    return { Cookie: fixture[persona].cookie, Origin: AUTH_ORIGIN };
  }
  const pat = await insertPat({ userId: fixture[persona].userId });
  return { Authorization: `Bearer ${pat.token}` };
}

function send(
  credential: Record<string, string>,
  entry: Pick<RouteCase, "method" | "path">,
  body: unknown,
  options: { query?: string; headers?: Record<string, string>; key?: string } = {},
): Promise<Response> {
  const { query = "", headers = {}, key = "dry-run-key" } = options;
  return exports.default.fetch(`${AUTH_ORIGIN}${entry.path}${query}`, {
    method: entry.method,
    headers: { ...credential, "Content-Type": "application/json", "Idempotency-Key": key, ...headers },
    body: JSON.stringify(body),
  });
}

const DRY = { query: "?dryRun=1" };

function caseOf(route: RouteCase["route"]): RouteCase {
  const found = CASES.find((entry) => entry.route === route);
  if (found === undefined) throw new Error(`no case for ${route}`);
  return found;
}

/** Sends the dry run and asserts that no row of any table changed. */
async function dryRunWithoutWrite(run: () => Promise<Response>): Promise<Response> {
  const before = await wholeDatabase();
  const response = await run();
  expect(await wholeDatabase()).toEqual(before);
  return response;
}

it("covers every route with a dry run", () => {
  expect(CASES.map(({ route }) => route).sort()).toEqual([...DRY_RUN_ROUTES].sort());
});

describe.each(["a session", "a token"] as const)("a dry run with %s", (kind) => {
  it.each(CASES)("of an accepted $route writes nothing and names the write", async (entry) => {
    const credential = await credentialOf(kind, entry.persona);
    const response = await dryRunWithoutWrite(() => send(credential, entry, entry.body, DRY));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const answer = dryRunResponseSchema.parse(await response.json());
    expect({
      ...answer,
      wouldWrite: {
        ...answer.wouldWrite,
        changes: [...answer.wouldWrite.changes].sort((a, b) => a.field.localeCompare(b.field)),
      },
    }).toEqual({
      ok: true,
      dryRun: true,
      wouldWrite: entry.wouldWrite,
      expectedVersion: entry.version,
      currentVersion: entry.version,
    });

    // The same key and body then commit: the dry run stored no receipt.
    const real = await send(credential, entry, entry.body);
    expect(real.status).toBe(entry.status);
    const { mutationId } = await real.json<{ mutationId: string }>();
    const audit = await env.DB.prepare("SELECT action, resource_type, transport FROM audit_event WHERE mutation_id = ?")
      .bind(mutationId)
      .all();
    expect(audit.results).toEqual([
      {
        action: entry.wouldWrite.action,
        resource_type: entry.wouldWrite.resourceType,
        transport: kind === "a token" ? "cli" : "web",
      },
    ]);
  });

  it.each(REFUSALS)("of a refused $route ($label) gives the real refusal and writes nothing", async (refusal) => {
    if (refusal.given !== undefined) {
      await env.DB.prepare(refusal.given).run();
    }
    const entry = { ...caseOf(refusal.route), ...(refusal.path === undefined ? {} : { path: refusal.path }) };
    const credential = await credentialOf(kind, refusal.persona ?? entry.persona);
    const dry = await dryRunWithoutWrite(() => send(credential, entry, refusal.body, DRY));
    const real = await send(credential, entry, refusal.body);
    expect(dry.status).toBe(refusal.status);
    expect(real.status).toBe(refusal.status);
    const realBody = await real.json<Record<string, unknown>>();
    expect(realBody.ok).toBe(false);
    expect(await dry.json()).toEqual({ ...realBody, requestId: expect.any(String) });
  });

  it.each(CASES)("of $route that replays a committed request names it without a change", async (entry) => {
    const credential = await credentialOf(kind, entry.persona);
    const real = await send(credential, entry, entry.body);
    expect(real.status).toBe(entry.status);
    const { mutationId } = await real.json<{ mutationId: string }>();
    const receipt = await env.DB.prepare("SELECT resource_id, resource_version FROM mutation_receipt WHERE mutation_id = ?")
      .bind(mutationId)
      .first<{ resource_id: string; resource_version: number }>();
    const dry = await dryRunWithoutWrite(() => send(credential, entry, entry.body, DRY));
    expect(dry.status).toBe(200);
    expect(dryRunResponseSchema.parse(await dry.json())).toEqual({
      ok: true,
      dryRun: true,
      wouldWrite: { ...entry.wouldWrite, resourceId: receipt?.resource_id, changes: [] },
      expectedVersion: entry.version,
      currentVersion: receipt?.resource_version,
    });
  });

  it("refuses a reused key with another body as the real request does", async () => {
    const entry = caseOf(TASKS);
    const credential = await credentialOf(kind, entry.persona);
    expect((await send(credential, entry, entry.body)).status).toBe(201);
    const dry = await dryRunWithoutWrite(() => send(credential, entry, { title: "Another task" }, DRY));
    await expectApiError(dry, 409, "IDEMPOTENCY_CONFLICT", { reason: "PAYLOAD_MISMATCH" });
  });

  it("needs an Idempotency-Key, like the real request", async () => {
    const entry = caseOf(TASKS);
    const credential = await credentialOf(kind, entry.persona);
    const dry = await dryRunWithoutWrite(() => send(credential, entry, entry.body, { ...DRY, key: "" }));
    const real = await send(credential, entry, entry.body, { key: "" });
    expect(dry.status).toBe(422);
    expect(real.status).toBe(422);
  });

  it.each(DRY_RUN_ROUTES)("asked for by header on %s writes nothing", async (route) => {
    const entry = caseOf(route);
    const credential = await credentialOf(kind, entry.persona);
    const dry = await dryRunWithoutWrite(() =>
      send(credential, entry, entry.body, { headers: { [DRY_RUN_HEADER]: "1" } }),
    );
    expect(dry.status).toBe(200);
    expect(await dry.json()).toMatchObject({ dryRun: true });
  });

  it.each(["true", "0", "", "2"])("never commits when the flag is %j", async (value) => {
    for (const entry of CASES) {
      const credential = await credentialOf(kind, entry.persona);
      for (const options of [{ query: `?dryRun=${value}` }, { headers: { [DRY_RUN_HEADER]: value } }]) {
        const response = await dryRunWithoutWrite(() => send(credential, entry, entry.body, options));
        const field = "query" in options ? DRY_RUN_QUERY_PARAM : DRY_RUN_HEADER;
        await expectApiError(response, 422, "VALIDATION_FAILED", {
          fieldErrors: { [field]: [expect.any(String)] },
          reason: INTEGRATION_REJECTION_REASONS.dryRunInvalid,
        });
      }
    }
  });
});

describe.each(["a session", "a token"] as const)("a dry run of an amended check-in with %s", (kind) => {
  const entry = caseOf(CHECKIN);
  const put = async (credential: Record<string, string>, body: unknown, key: string, status: number) =>
    expect((await send(credential, entry, body, { key })).status).toBe(status);

  it("names the version it was sent and the one the row has now, also on a replay", async () => {
    const credential = await credentialOf(kind, entry.persona);
    await put(credential, { note: "First" }, "checkin-1", 201);
    await put(credential, { note: "Second", expectedVersion: 1 }, "checkin-2", 200);
    const row = await env.DB.prepare("SELECT id, version FROM daily_checkin WHERE user_id = ? AND wib_date = ?")
      .bind(fixture.dualStaff.userId, TODAY)
      .first<{ id: string; version: number }>();
    expect(row?.version).toBe(2);
    const dry = async (body: unknown, key: string) => {
      const response = await dryRunWithoutWrite(() => send(credential, entry, body, { ...DRY, key }));
      expect(response.status).toBe(200);
      return dryRunResponseSchema.parse(await response.json());
    };
    const amended = { action: "checkin.amended", resourceType: "daily_checkin", resourceId: row?.id };
    expect(await dry({ note: "Third", expectedVersion: 2 }, "checkin-3")).toEqual({
      ok: true,
      dryRun: true,
      wouldWrite: { ...amended, changes: [{ field: "note", value: "Third" }] },
      expectedVersion: 2,
      currentVersion: 2,
    });
    await put(credential, { note: "Third", expectedVersion: 2 }, "checkin-3", 200);
    // Replays of the first amendment and of the create, two versions later.
    expect(await dry({ note: "Second", expectedVersion: 1 }, "checkin-2")).toEqual({
      ok: true,
      dryRun: true,
      wouldWrite: { ...amended, changes: [] },
      expectedVersion: 1,
      currentVersion: 3,
    });
    expect(await dry({ note: "First" }, "checkin-1")).toMatchObject({
      wouldWrite: { action: "checkin.submitted", changes: [] },
      expectedVersion: null,
      currentVersion: 3,
    });
  });

  it.each([
    ["a stale version", { note: "Late", expectedVersion: 1 }],
    ["a version not reached yet", { note: "Early", expectedVersion: 7 }],
    ["no version", { note: "Blind" }],
  ])("gives the real 409 for %s", async (_label, body) => {
    const credential = await credentialOf(kind, entry.persona);
    await put(credential, { note: "First" }, "checkin-1", 201);
    await put(credential, { note: "Second", expectedVersion: 1 }, "checkin-2", 200);
    const dry = await dryRunWithoutWrite(() => send(credential, entry, body, DRY));
    const real = await send(credential, entry, body);
    expect(dry.status).toBe(409);
    expect(real.status).toBe(409);
    expect(await dry.json()).toEqual({ ...(await real.json<object>()), requestId: expect.any(String) });
  });
});

it("checks a token's scope before the dry run", async () => {
  const readOnly = await insertPat({ userId: fixture.dualStaff.userId, scopes: ["tasks:read"] });
  const entry = caseOf(BLOCK);
  const noScope = await dryRunWithoutWrite(() => send({ Authorization: `Bearer ${readOnly.token}` }, entry, entry.body, DRY));
  await expectApiError(noScope, 403, "FORBIDDEN");
});

it.each(["a session", "a token"] as const)("refuses the flag on routes without a dry run for %s and writes nothing", async (kind) => {
  // The token holds every scope; the assignee route is one it may call.
  const owner: Record<string, string> =
    kind === "a session"
      ? { Cookie: fixture.owner.cookie, Origin: AUTH_ORIGIN }
      : { Authorization: `Bearer ${(await insertPat({ userId: fixture.owner.userId })).token}` };
  const routes: [Pick<RouteCase, "method" | "path">, unknown][] = [
    [
      { method: "POST", path: "/api/v1/integrations/github-mappings" },
      { projectId: COORD_PROJECTS.shared, repoFullName: "synthetic-org/dry-run" },
    ],
    [
      { method: "POST", path: "/api/v1/integrations/tokens" },
      { userId: fixture.dualStaff.userId, label: "Dry", scopes: ["tasks:read"], transportScope: "cli" },
    ],
    [{ method: "PUT", path: `${SHARED_TASK}/assignee` }, { assigneeUserId: null, expectedVersion: 1 }],
  ];
  for (const [entry, body] of routes) {
    for (const options of [DRY, { headers: { [DRY_RUN_HEADER]: "1" } }]) {
      const response = await dryRunWithoutWrite(() => send(owner, entry, body, options));
      await expectApiError(response, 422, "VALIDATION_FAILED", {
        fieldErrors: { ["query" in options ? DRY_RUN_QUERY_PARAM : DRY_RUN_HEADER]: [expect.any(String)] },
        reason: INTEGRATION_REJECTION_REASONS.dryRunUnsupported,
      });
    }
  }
});

describe("the read-only binding", () => {
  const INSERT = `INSERT INTO team (id, name, name_normalized) VALUES ('dry-team', 'Dry', 'dry')`;

  it("reads, alone and batched", async () => {
    const { d1, planned } = readOnlyD1(env.DB);
    const select = d1.prepare("SELECT id FROM project WHERE id = ?").bind(COORD_PROJECTS.shared);
    expect(await select.first("id")).toBe(COORD_PROJECTS.shared);
    expect((await select.all()).results).toEqual([{ id: COORD_PROJECTS.shared }]);
    expect(await select.raw()).toEqual([[COORD_PROJECTS.shared]]);
    expect((await d1.batch([select, select])).map(({ results }) => results.length)).toEqual([1, 1]);
    expect(planned()).toBeNull();
  });

  it("has no way to write", async () => {
    const before = await wholeDatabase();
    const { d1, planned } = readOnlyD1(env.DB);
    const returning = `${INSERT} RETURNING id`;
    const attempts: (() => unknown)[] = [
      () => d1.prepare(INSERT).run(),
      () => d1.prepare("SELECT 1").run(),
      () => d1.prepare(returning).all(),
      () => d1.prepare(returning).first(),
      () => d1.prepare(returning).raw(),
      () => d1.exec(INSERT),
      () => d1.dump(),
      () => d1.withSession(),
      () => d1.batch([d1.prepare(INSERT)]),
      () => d1.batch([d1.prepare("SELECT 1"), d1.prepare(INSERT)]),
      () => d1.batch([env.DB.prepare(INSERT)]),
    ];
    for (const attempt of attempts) {
      await expect((async () => attempt())()).rejects.toThrow("a dry run cannot");
    }
    expect(planned()).toBeNull();
    expect(await wholeDatabase()).toEqual(before);
  });

  it("takes one guarded write, exactly as its audit row records it, and refuses a second", async () => {
    const command = {
      actorId: fixture.owner.userId,
      transport: "web",
      idempotencyKey: "planned-write",
      operation: "task.updated",
      resourceTable: "task",
      resourceId: COORD_TASKS.shared,
      expectedVersion: 1,
      changes: { title: "Planned title", title_normalized: "planned title" },
    } as const;
    const before = await wholeDatabase();
    const { d1, planned } = readOnlyD1(env.DB);
    expect(await runGuardedMutation(d1, command)).toMatchObject({ ok: false, reason: "replay_window_expired" });
    const plan = planned();
    await expect(runGuardedMutation(d1, { ...command, idempotencyKey: "second-write" })).rejects.toThrow("a dry run cannot");
    expect(planned()).toEqual(plan);
    expect(await wholeDatabase()).toEqual(before);

    // Every value read by its position is the one the real statement stores under that column.
    expect((await runGuardedMutation(env.DB, command)).ok).toBe(true);
    const row = await env.DB.prepare(
      "SELECT action, resource_type, resource_id, payload_json FROM audit_event WHERE resource_id = ?",
    )
      .bind(COORD_TASKS.shared)
      .first<{ action: string; resource_type: string; resource_id: string; payload_json: string }>();
    expect(plan).toEqual({
      action: row?.action,
      resourceType: row?.resource_type,
      resourceId: row?.resource_id,
      payload: JSON.parse(row?.payload_json ?? "null"),
    });
    expect(plan).toMatchObject({ action: "task.updated", payload: { expectedVersion: 1 } });
  });

  it.each([
    "WITH x AS (SELECT 1) /* ' */ DELETE FROM team /* ' */",
    "WITH x AS (SELECT 1) -- '\nDELETE FROM team -- '",
    "WITH x AS (SELECT 1 AS [']) DELETE FROM team WHERE 1 = (SELECT 1 AS ['])",
    "WITH x AS (SELECT 1 AS `'`) DELETE FROM team WHERE 1 = (SELECT 1 AS `'`)",
    "SELECT 1 /* ' */ ; DELETE FROM team /* ' */",
    `WITH x AS (SELECT 1 AS "a")DELETE FROM team`,
    `SELECT 'a' "b"DELETE FROM team`,
    "SELECT 'open",
    `SELECT "open`,
    "SELECT 1 -- a comment",
    "SELECT [id] FROM team",
  ])("refuses what it cannot read for certain: %s", async (sql) => {
    expect(isPlainRead(sql)).toBe(false);
    const before = await wholeDatabase();
    const { d1 } = readOnlyD1(env.DB);
    await expect((async () => d1.prepare(sql).all())()).rejects.toThrow("a dry run cannot");
    expect(await wholeDatabase()).toEqual(before);
  });

  it.each([
    [`SELECT 1`, true],
    [`SELECT 'it''s a delete' AS "x""y"`, true],
    [`SELECT 1 WHERE 'a--b' GLOB '*[^/*]*'`, true],
    [`  with "x" as (select 1) select * from "x"`, true],
    [`select "update", 'delete it' from "t"`, true],
    [`WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x`, false],
    [`WITH x AS (SELECT 1) DELETE FROM t`, false],
    [`SELECT 1; DROP TABLE t`, false],
    [`PRAGMA user_version = 3`, false],
    [`UPDATE t SET a = 1 RETURNING a`, false],
    [`REPLACE INTO t VALUES (1)`, false],
  ])("judges %s", (sql, isRead) => {
    expect(isPlainRead(sql)).toBe(isRead);
  });
});
