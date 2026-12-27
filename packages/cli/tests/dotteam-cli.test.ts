import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server as HttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { blockerListResponseSchema } from "@dotteam/shared/contracts/blockers";
import { API_ERROR_STATUS, apiErrorBodySchema, type ApiErrorCode } from "@dotteam/shared/contracts/common";
import {
  WEEKLY_SUMMARY_BASIS,
  weeklySummaryResponseSchema,
} from "@dotteam/shared/contracts/coordination";
import { inboxListResponseSchema, MY_WORK_GROUPS, myWorkResponseSchema } from "@dotteam/shared/contracts/inbox";
import { DRY_RUN_ROUTES, dryRunResponseSchema, meResponseSchema } from "@dotteam/shared/contracts/integrations";
import { projectDetailResponseSchema, projectListResponseSchema } from "@dotteam/shared/contracts/projects";
import {
  taskCommandResponseSchema,
  taskDetailResponseSchema,
  taskListResponseSchema,
} from "@dotteam/shared/contracts/tasks";
import { checkinCommandResponseSchema, updateCommandResponseSchema } from "@dotteam/shared/contracts/updates";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createMcpHandler, Server as McpServer } from "@modelcontextprotocol/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../src/commands";

// TASK-126 `dotteam` (AC-INT-08, AC-INT-09): the real binary as a child
// process against a local HTTP server that answers from the shared contracts.

vi.setConfig({ testTimeout: 30_000 });

const BIN = fileURLToPath(new URL("../bin/dotteam.mjs", import.meta.url));
const TOKEN = `dtp_${"synthetic-Test_token".padEnd(43, "0")}`;
const REVISION = "2026-07-28";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ESC = String.fromCharCode(27);
const CSI = String.fromCharCode(0x9b);
const RIGHT_TO_LEFT = String.fromCharCode(0x202e);

// The API double.

interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
type Handler = (request: Received, response: ServerResponse) => void | Promise<void>;

let server: HttpServer;
let origin: string;
let received: Received[] = [];
let handler: Handler;

beforeAll(async () => {
  server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const request = {
        method: incoming.method ?? "",
        url: incoming.url ?? "",
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      received.push(request);
      void handler(request, response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  received = [];
  handler = (_, response) => {
    response.writeHead(500).end();
  };
});

const children = new Set<ChildProcessWithoutNullStreams>();
afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  children.clear();
});

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
}

/** Answers `METHOD /path` (without the query) with a 200 body, or runs a handler. */
function routes(table: Record<string, unknown>): void {
  handler = (request, response) => {
    const answer = table[`${request.method} ${request.url.split("?")[0]}`];
    if (typeof answer === "function") return (answer as Handler)(request, response);
    json(response, answer === undefined ? 599 : 200, answer ?? null);
  };
}

function refuse(code: ApiErrorCode, extra: object = {}, headers: Record<string, string> = {}): Handler {
  const body = apiErrorBodySchema.parse({ ok: false, error: code, message: "Fixed message.", requestId: "req-1", ...extra });
  return (_, response) => json(response, API_ERROR_STATUS[code], body, headers);
}

// The binary.

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

function start(args: string[], env: Record<string, string | undefined> = {}): ChildProcessWithoutNullStreams {
  const child = spawn(process.execPath, [BIN, ...args], {
    env: { DOTTEAM_API_URL: origin, DOTTEAM_TOKEN: TOKEN, ...env },
  });
  children.add(child);
  return child;
}

async function finish(child: ChildProcessWithoutNullStreams): Promise<Result> {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  const [code] = (await once(child, "close")) as [number | null];
  // Holds for every run of every test.
  expect(stdout + stderr).not.toContain(TOKEN);
  return { code, stdout, stderr };
}

/** Runs a command with stdin left open, so anything that waits for input fails by timeout. */
const dotteam = (args: string[], env?: Record<string, string | undefined>) => finish(start(args, env));

/** Independent runs side by side; the order of `received` is then open. */
async function inParallel<Item>(items: readonly Item[], run: (item: Item) => Promise<void>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

const sent = () => received.map(({ method, url }) => `${method} ${url}`);

// Synthetic records.

const AT = "2026-12-01T02:03:04Z";
const ada = { id: "user-ada", name: "Ada Example" };
const task = {
  id: "task-1",
  projectId: "project-1",
  title: "Write the brief",
  status: "ready",
  priority: 1,
  assignee: ada,
  reviewer: null,
  startDate: null,
  dueDate: "2026-12-02",
  blocked: false,
  needsReassignment: false,
  updatedAt: AT,
  version: 3,
};
const taskDetail = {
  ...task,
  projectName: "Launch site",
  description: "First line\nSecond line",
  createdBy: ada,
  statusChangedAt: AT,
  createdAt: AT,
  checklist: [],
  evidence: [],
  blockers: [],
  predecessors: [],
  successors: [],
  milestone: null,
  allowedActions: { edit: [], assign: false, unassign: false, transitions: [], raiseBlocker: false, manageDependencies: false },
};
const project = {
  id: "project-1",
  name: "Example Site",
  lifecycle: "active",
  reportingMode: "retainer",
  needsOwner: false,
  requiresOwnerApproval: false,
  owner: ada,
  teams: [{ id: "team-1", name: "Studio" }],
  startDate: null,
  targetDate: "2026-12-31",
  updatedAt: AT,
  version: 2,
  health: {
    basis: "live",
    effective: "on_track",
    label: "On track",
    computed: { health: "on_track", label: "On track", reason: "No open blocker." },
    override: null,
    computedAt: AT,
    timeZone: "Asia/Jakarta",
  },
  progress: { reportingMode: "retainer", periodKpiCount: 0, unknownActualCount: 0 },
  nextMilestone: null,
  archivedAt: null,
};

const ME = meResponseSchema.parse({
  ok: true,
  user: { id: ada.id, email: "ada@example.test", name: ada.name },
  membership: { role: "staff", status: "active" },
  pat: { scopes: ["tasks:read", "tasks:write"], expiresAt: AT },
});
const TASK = taskDetailResponseSchema.parse({ ok: true, task: taskDetail });
const TASKS = taskListResponseSchema.parse({ ok: true, items: [task], nextCursor: null });
const TASK_WRITTEN = taskCommandResponseSchema.parse({
  ok: true,
  task: { ...taskDetail, status: "in_progress", version: 4 },
  version: 4,
  mutationId: "mutation-1",
});
const WORK = myWorkResponseSchema.parse({
  ok: true,
  today: "2026-12-02",
  groups: MY_WORK_GROUPS.map((group) => ({
    group,
    items: group === "today" || group === "later" ? [{ ...task, id: `task-${group}`, projectName: project.name }] : [],
  })),
  truncated: true,
});
const DRY_RUN = dryRunResponseSchema.parse({
  ok: true,
  dryRun: true,
  wouldWrite: { action: "task.updated", resourceType: "task", resourceId: "task-1", changes: [{ field: "status", value: "in_progress" }] },
  expectedVersion: 3,
  currentVersion: 3,
});
const CHECKIN = checkinCommandResponseSchema.parse({
  ok: true,
  checkin: { id: "checkin-1", user: ada, wibDate: "2026-12-02", note: "Done", tasks: [], createdAt: AT, updatedAt: AT, version: 1 },
  version: 1,
  mutationId: "mutation-2",
});
const UPDATE = updateCommandResponseSchema.parse({
  ok: true,
  update: {
    id: "update-1",
    project: { id: project.id, name: project.name },
    author: ada,
    status: "draft",
    periodStart: "2026-12-01",
    periodEnd: "2026-12-02",
    summary: "Shipped",
    activeWork: "",
    nextSteps: "",
    completedTasks: [],
    postedAt: null,
    amendedAt: null,
    revisionCount: 0,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    revisions: [],
  },
  version: 1,
  mutationId: "mutation-3",
});
const BLOCKERS = blockerListResponseSchema.parse({
  ok: true,
  items: [
    {
      id: "blocker-1",
      task: { id: task.id, title: task.title },
      projectId: project.id,
      status: "open",
      impact: "No access",
      nextAction: "Ask for it",
      followUpDate: "2026-12-03",
      required: true,
      critical: false,
      owner: ada,
      raisedBy: ada,
      resolutionReason: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: AT,
      updatedAt: AT,
      version: 1,
      allowedActions: { edit: false, mitigate: false, resolve: false },
    },
  ],
  nextCursor: "next-page",
});
const INBOX = inboxListResponseSchema.parse({
  ok: true,
  items: [
    {
      id: "notification-1",
      kind: "task_assigned",
      actionRequired: true,
      readAt: null,
      createdAt: AT,
      actor: ada,
      project: { id: project.id, name: project.name },
      task: { id: task.id, title: task.title },
      update: null,
      handover: null,
      blockerId: null,
      commentId: null,
      resolved: false,
    },
  ],
  nextCursor: null,
});
const PROJECTS = projectListResponseSchema.parse({ ok: true, items: [project], nextCursor: null });
const PROJECT = projectDetailResponseSchema.parse({
  ok: true,
  project: {
    ...project,
    brief: "A synthetic brief",
    publicationCadenceDays: 7,
    updateCadenceDays: 7,
    onHoldReviewDate: null,
    createdAt: AT,
    allowedActions: {
      lifecycle: [],
      editTeams: false,
      toggleableTeamIds: [],
      overrideHealth: false,
      createBaseline: false,
      clientJourney: { view: false, editDraft: false, publish: false, manageLinks: false, archive: false, unarchive: false },
    },
  },
});
const SUMMARY = weeklySummaryResponseSchema.parse({
  ok: true,
  summary: {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
    timeZone: "Asia/Jakarta",
    isCurrentWeek: true,
    computedAt: AT,
    basis: WEEKLY_SUMMARY_BASIS,
    projectCount: 1,
    tasks: { completed: 5, created: 6, dueInWeek: 7 },
    updates: { posted: 1 },
    blockers: { raised: 1, resolved: 0 },
    handovers: { offered: 0, acknowledged: 0, escalated: 0 },
    milestones: { verified: 0, dueInWeek: 0 },
    staleProjects: { count: 0, items: [] },
  },
});

const API_TASK = "GET /api/v1/tasks/task-1";
const API_TRANSITION = "POST /api/v1/tasks/task-1/transitions";

describe("commands", () => {
  const reads: [args: string, request: string, body: { ok: true }, shown: string][] = [
    ["whoami", "GET /api/v1/me", ME, "tasks:read, tasks:write"],
    ["priorities", "GET /api/v1/me/work", WORK, "task-later"],
    ["inbox", "GET /api/v1/inbox?tab=action", INBOX, "Write the brief"],
    ["inbox --tab updates --limit 5", "GET /api/v1/inbox?tab=updates&limit=5", INBOX, "Write the brief"],
    ["blockers --project project-1 --status open", "GET /api/v1/projects/project-1/blockers?status=open", BLOCKERS, "No access"],
    ["project list --search site --health at_risk", "GET /api/v1/projects?q=site&health=at_risk", PROJECTS, "Example Site"],
    ["project show project-1", "GET /api/v1/projects/project-1", PROJECT, "A synthetic brief"],
    [
      "task list --project project-1 --status ready --status in_progress --priority 1 --cursor abc",
      "GET /api/v1/projects/project-1/tasks?status=ready&status=in_progress&priority=1&cursor=abc",
      TASKS,
      "Write the brief",
    ],
    ["task show task-1", "GET /api/v1/tasks/task-1", TASK, "First line\\nSecond line"],
    ["summary --weekly --week-start 2026-11-30", "GET /api/v1/weekly-summary?weekStart=2026-11-30", SUMMARY, "Tasks completed"],
  ];

  it.each(reads)("%s", async (args, request, body, shown) => {
    routes({ [request.split("?")[0] ?? ""]: body });
    const asJson = await dotteam([...args.split(" "), "--json"]);
    expect(asJson.code).toBe(0);
    expect(JSON.parse(asJson.stdout)).toEqual(body);
    const asTable = await dotteam(args.split(" "));
    expect(asTable).toMatchObject({ code: 0, stdout: expect.stringContaining(shown) as string });
    expect(sent()).toEqual([request, request]);
    for (const { headers, body: requestBody } of received) {
      expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(headers["idempotency-key"]).toBeUndefined();
      expect(requestBody).toBe("");
    }
  });

  it("shows only reviews, overdue and today's tasks in today, in every format", async () => {
    routes({ "GET /api/v1/me/work": WORK });
    const asJson = await dotteam(["today", "--format", "json"]);
    expect(JSON.parse(asJson.stdout)).toEqual({ ...WORK, groups: WORK.groups.slice(0, 3) });
    expect(asJson.stderr).toBe("dotteam: More work exists than this list shows.\n");
    expect(await dotteam(["today", "--format", "markdown"])).toEqual({
      code: 0,
      stdout:
        "| Group | Id | Title | Project | Status | Priority | Due | Blocked |\n" +
        "| --- | --- | --- | --- | --- | --- | --- | --- |\n" +
        "| today | task-today | Write the brief | Example Site | ready | P1 | 2026-12-02 | no |\n",
      stderr: "dotteam: More work exists than this list shows.\n",
    });
  });

  it("prints a table and sends the next cursor to stderr", async () => {
    routes({ "GET /api/v1/projects/project-1/blockers": BLOCKERS });
    expect(await dotteam(["blockers", "--project", "project-1"])).toEqual({
      code: 0,
      stdout:
        "Follow up   Id         Task             Status  Impact     Next action  Owner        Required  Critical\n" +
        "2026-12-03  blocker-1  Write the brief  open    No access  Ask for it   Ada Example  yes       no\n",
      stderr: "dotteam: More records: repeat the command with --cursor next-page\n",
    });
  });

  it("creates a task with a new idempotency key for each command", async () => {
    routes({ "POST /api/v1/projects/project-1/tasks": TASK_WRITTEN });
    const args = ["task", "create", "--project", "project-1", "--title", "New", "--priority", "0", "--due-date", "2026-12-09", "--json"];
    const result = await dotteam(args);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toEqual(TASK_WRITTEN);
    await dotteam(args);
    expect(JSON.parse(received[0]?.body ?? "")).toEqual({ title: "New", priority: 0, dueDate: "2026-12-09" });
    const keys = received.map(({ headers }) => headers["idempotency-key"]);
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toMatch(UUID);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("creates an update and a check-in", async () => {
    routes({ "POST /api/v1/projects/project-1/updates": UPDATE, "PUT /api/v1/checkins/today": CHECKIN });
    const update = "update create --project project-1 --period-start 2026-12-01 --period-end 2026-12-02 --summary Shipped";
    expect((await dotteam([...update.split(" "), "--completed-task", "task-1", "--completed-task", "task-2"])).code).toBe(0);
    expect((await dotteam(["checkin", "--note", "Done"])).code).toBe(0);
    expect((await dotteam(["checkin", "--expected-version", "2", "--idempotency-key", "mine:1"])).code).toBe(0);
    expect(received.map(({ body }) => JSON.parse(body) as unknown)).toEqual([
      { periodStart: "2026-12-01", periodEnd: "2026-12-02", summary: "Shipped", completedTaskIds: ["task-1", "task-2"] },
      { note: "Done" },
      { expectedVersion: 2 },
    ]);
    const keys = received.map(({ headers }) => headers["idempotency-key"]);
    expect(keys).toEqual([expect.stringMatching(UUID), expect.stringMatching(UUID), "mine:1"]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it.each([
    ["start", "in_progress"],
    ["submit", "in_review"],
  ])("reads the version before task %s and sends it", async (step, to) => {
    routes({ [API_TASK]: TASK, [API_TRANSITION]: TASK_WRITTEN });
    expect((await dotteam(["task", step, "task-1"])).code).toBe(0);
    expect(sent()).toEqual([API_TASK, API_TRANSITION]);
    expect(JSON.parse(received[1]?.body ?? "")).toEqual({ to, expectedVersion: 3 });

    received = [];
    expect((await dotteam(["task", step, "task-1", "--expected-version", "2"])).code).toBe(0);
    expect(sent()).toEqual([API_TRANSITION]);
    expect(JSON.parse(received[0]?.body ?? "")).toEqual({ to, expectedVersion: 2 });
  });

  it("reports a conflict once and does not send another version", async () => {
    routes({ [API_TASK]: TASK, [API_TRANSITION]: refuse("VERSION_CONFLICT") });
    expect(await dotteam(["task", "start", "task-1"])).toEqual({
      code: 4,
      stdout: "",
      stderr: "dotteam: Fixed message. [VERSION_CONFLICT, request req-1]\n",
    });
    expect(sent()).toEqual([API_TASK, API_TRANSITION]);
  });

  it("encodes an id, so it stays one path segment", async () => {
    routes({});
    await dotteam(["task", "show", "../me?x=1#y"]);
    expect(sent()).toEqual(["GET /api/v1/tasks/..%2Fme%3Fx%3D1%23y"]);
  });
});

describe("dry run", () => {
  const writes: [args: string, request: string][] = [
    ["task create --project project-1 --title New", "POST /api/v1/projects/project-1/tasks?dryRun=1"],
    ["task start task-1 --expected-version 3", "POST /api/v1/tasks/task-1/transitions?dryRun=1"],
    ["task submit task-1 --expected-version 3", "POST /api/v1/tasks/task-1/transitions?dryRun=1"],
    [
      "update create --project project-1 --period-start 2026-12-01 --period-end 2026-12-02 --summary Shipped",
      "POST /api/v1/projects/project-1/updates?dryRun=1",
    ],
    ["checkin", "PUT /api/v1/checkins/today?dryRun=1"],
  ];

  it.each(writes)("forwards %s", async (args, request) => {
    routes({ [request.split("?")[0] ?? ""]: DRY_RUN });
    const result = await dotteam([...args.split(" "), "--dry-run", "--json"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toEqual(DRY_RUN);
    expect(sent()).toEqual([request]);
  });

  it("covers every write command, and only routes the server supports", () => {
    const written = COMMANDS.filter(({ route }) => route !== undefined && !route.startsWith("GET "));
    const covered = COMMANDS.filter(({ name }) => writes.some(([args]) => args === name || args.startsWith(`${name} `)));
    expect(covered).toEqual(written);
    for (const { route } of written) expect(DRY_RUN_ROUTES).toContain(route);
  });

  it("shows what would be written", async () => {
    routes({ [API_TRANSITION]: DRY_RUN });
    const { stdout } = await dotteam(["task", "start", "task-1", "--expected-version", "3", "--dry-run", "--format", "markdown"]);
    expect(stdout).toContain("| Dry run | nothing was written |\n");
    expect(stdout).toContain("| Set status | in\\_progress |\n");
  });

  it("is an error when the server answers as if it had written", async () => {
    routes({ [API_TRANSITION]: TASK_WRITTEN });
    const result = await dotteam(["task", "start", "task-1", "--expected-version", "3", "--dry-run"]);
    expect(result).toMatchObject({ code: 1, stdout: "" });
  });

  // Reading the version would record the use of the token, and a dry run writes nothing at all.
  it("is refused without the version that a command would read first, before any request", async () => {
    const reading = COMMANDS.filter((command) => command.route !== undefined && command.currentVersion !== undefined);
    expect(reading.map(({ name }) => name)).toEqual(["task start", "task submit"]);
    for (const { name } of reading) {
      expect(await dotteam([...name.split(" "), "task-1", "--dry-run"])).toEqual({
        code: 2,
        stdout: "",
        stderr:
          'dotteam: --dry-run needs --expected-version <n>, the version the change is based on. "dotteam task show <task-id>" shows it.\n' +
          `Run "dotteam ${name} --help" for the options.\n`,
      });
      expect((await dotteam([...name.split(" "), "--help"])).stdout).toContain("(default: read now; required with --dry-run)");
    }
    expect(received).toEqual([]);
  });

  it("is refused on a read before any request", async () => {
    for (const args of ["whoami", "task list --project project-1", "mcp serve --stdio"]) {
      expect(await dotteam([...args.split(" "), "--dry-run"]), args).toMatchObject({ code: 2, stdout: "" });
    }
    expect(received).toEqual([]);
  });
});

describe("exit codes", () => {
  const refusals: [code: ApiErrorCode, exit: number][] = [
    ["AUTH_REQUIRED", 3],
    ["FORBIDDEN", 3],
    ["NOT_FOUND", 4],
    ["VERSION_CONFLICT", 4],
    ["IDEMPOTENCY_CONFLICT", 4],
    ["PAYLOAD_TOO_LARGE", 2],
    ["VALIDATION_FAILED", 2],
    ["TRANSITION_REJECTED", 2],
    ["RATE_LIMITED", 1],
    ["TEMPORARILY_UNAVAILABLE", 1],
  ];

  it.each(refusals)("%s is %i", async (code, exit) => {
    routes({ "GET /api/v1/me": refuse(code) });
    expect(await dotteam(["whoami", "--json"])).toEqual({
      code: exit,
      stdout: "",
      stderr: `dotteam: Fixed message. [${code}, request req-1]\n`,
    });
    // Only an unavailable service is asked twice.
    expect(received).toHaveLength(code === "TEMPORARILY_UNAVAILABLE" ? 2 : 1);
  });

  it("shows the reason, the field errors and the wait", async () => {
    routes({ "GET /api/v1/me": refuse("VALIDATION_FAILED", { reason: "some_reason", fieldErrors: { title: ["Enter a title."] } }) });
    expect((await dotteam(["whoami"])).stderr).toBe(
      "dotteam: Fixed message. [VALIDATION_FAILED some_reason, request req-1]\n  title: Enter a title.\n",
    );
    routes({ "GET /api/v1/me": refuse("RATE_LIMITED", {}, { "Retry-After": "17" }) });
    expect((await dotteam(["whoami"])).stderr).toBe(
      "dotteam: Fixed message. Try again in 17 seconds. [RATE_LIMITED, request req-1]\n",
    );
  });

  it("is 1 for HTML, broken JSON and an answer outside the contract", async () => {
    const answers: Handler[] = [
      (_, response) => void response.writeHead(200, { "Content-Type": "text/html" }).end("<html>sign in</html>"),
      (_, response) => void response.writeHead(404, { "Content-Type": "text/html" }).end("<html>none</html>"),
      (_, response) => void response.writeHead(200, { "Content-Type": "application/json" }).end("{"),
      (_, response) => json(response, 200, { ...ME, extra: true }),
      (_, response) => json(response, 200, null),
      (_, response) => json(response, 404, { error: "nope" }),
      (_, response) => void response.writeHead(204).end(),
    ];
    for (const answer of answers) {
      received = [];
      routes({ "GET /api/v1/me": answer });
      const result = await dotteam(["whoami", "--json"]);
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toMatch(/^dotteam: The answer (?:is not JSON|does not match this version of dotteam) \(HTTP \d{3}\)\..*\n$/);
      expect(received).toHaveLength(1);
    }
  });

  it("is 1 for a refused connection", async () => {
    const closed = createServer().listen(0, "127.0.0.1");
    await once(closed, "listening");
    const { port } = closed.address() as AddressInfo;
    closed.close();
    await once(closed, "close");
    expect(await dotteam(["whoami"], { DOTTEAM_API_URL: `http://127.0.0.1:${port}` })).toEqual({
      code: 1,
      stdout: "",
      stderr: "dotteam: Cannot reach dotteam (ECONNREFUSED).\n",
    });
  });

  it("is 1 for a timeout, without a second attempt", async () => {
    routes({ "GET /api/v1/me": () => undefined });
    expect(await dotteam(["whoami", "--timeout", "1"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "dotteam: No answer within 1 seconds.\n",
    });
    expect(received).toHaveLength(1);
  });

  it("is 1 for a body that never ends", async () => {
    routes({
      "GET /api/v1/me": (_: Received, response: ServerResponse) =>
        void response.writeHead(200, { "Content-Type": "application/json" }).write('{"ok":'),
    });
    expect(await dotteam(["whoami", "--timeout", "1"])).toMatchObject({ code: 1, stdout: "" });
  });

  it.each(["SIGINT", "SIGTERM"] as const)("is 1 for %s, with the key of an open write", async (signal) => {
    const child = start(["checkin"]);
    routes({ "PUT /api/v1/checkins/today": () => void child.kill(signal) });
    const result = await finish(child);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toBe(
      `dotteam: Interrupted.\nThe change may have been saved. To retry it safely, repeat the command with --idempotency-key ${String(received[0]?.headers["idempotency-key"])}\n`,
    );
  });

  it("is 2 for wrong arguments, before any request and without repeating them", async () => {
    const wrong = [
      "",
      "canary",
      "task",
      "task canary",
      "whoami canary",
      "whoami --canary",
      "whoami --canary=canary",
      "whoami --format canary",
      "whoami --json --format table",
      "whoami --timeout 0",
      "whoami --timeout 301",
      "whoami --timeout canary",
      "whoami --idempotency-key canary",
      "inbox --tab canary",
      "inbox --limit 101",
      "blockers",
      "task list",
      "task list --project project-1 --status canary",
      "task show",
      "task show canary canary",
      "task show .",
      "task show ..",
      `task show ${"x".repeat(129)}`,
      "task create --project project-1",
      "task create --project project-1 --title canary --priority 9",
      "task create --project project-1 --title canary --due-date canary",
      "task start task-1 --expected-version canary",
      "task start task-1 --expected-version 0",
      "checkin --idempotency-key canary/canary",
      "update create --project project-1 --period-start 2026-12-02 --period-end 2026-12-01 --summary canary",
      "summary",
      "summary --weekly --week-start 2026-12-01",
      "mcp serve",
      "mcp serve --stdio --json",
    ];
    await inParallel(wrong, async (args) => {
      const result = await dotteam(args === "" ? [] : args.split(" "));
      expect(result, args).toMatchObject({ code: 2, stdout: "" });
      expect(result.stderr, args).toMatch(/^dotteam: .+\nRun "dotteam .*--help" for the (?:commands|options)\.\n$/s);
      expect(result.stderr, args).not.toContain("canary");
    });
    expect(received).toEqual([]);
  });

  it("names the option of a contract error", async () => {
    const { stderr } = await dotteam("task create --project project-1 --title New --due-date tomorrow".split(" "));
    expect(stderr).toContain("--due-date: Use a calendar date in the form YYYY-MM-DD.");
  });
});

describe("retries", () => {
  it("asks again once after a dropped connection or a 503", async () => {
    let calls = 0;
    routes({
      "GET /api/v1/me": (request: Received, response: ServerResponse) => {
        calls += 1;
        if (calls === 1) response.destroy();
        else if (calls === 3) void refuse("TEMPORARILY_UNAVAILABLE")(request, response);
        else json(response, 200, ME);
      },
    });
    expect((await dotteam(["whoami"])).code).toBe(0);
    expect((await dotteam(["whoami"])).code).toBe(0);
    expect(calls).toBe(4);
  });

  it("repeats a write unchanged, then prints what a manual retry needs", async () => {
    routes({ [API_TASK]: TASK, [API_TRANSITION]: refuse("TEMPORARILY_UNAVAILABLE") });
    const result = await dotteam(["task", "start", "task-1"]);
    expect(sent()).toEqual([API_TASK, API_TRANSITION, API_TRANSITION]);
    const [, first, second] = received;
    expect(second?.headers["idempotency-key"]).toBe(first?.headers["idempotency-key"]);
    expect(second?.body).toBe(first?.body);
    expect(result).toEqual({
      code: 1,
      stdout: "",
      stderr:
        "dotteam: Fixed message. [TEMPORARILY_UNAVAILABLE, request req-1]\n" +
        `The change may have been saved. To retry it safely, repeat the command with --expected-version 3 --idempotency-key ${String(first?.headers["idempotency-key"])}\n`,
    });
  });

  /** A failure that leaves open whether the write happened, how often it is sent, and what stderr says. */
  const unknownOutcomes: [name: string, answer: Handler, attempts: number, message: RegExp][] = [
    ["a timeout", () => undefined, 1, /^No answer within 1 seconds\.$/],
    ["a dropped connection", (_, response) => void response.destroy(), 2, /^Cannot reach dotteam/],
    [
      "a dropped answer",
      (_, response) => {
        response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
        response.write('{"ok":', () => response.destroy());
      },
      2,
      /^Cannot reach dotteam/,
    ],
    ["an HTML 502", (_, response) => void response.writeHead(502, { "Content-Type": "text/html" }).end("<html>"), 2, /not JSON \(HTTP 502\)/],
    ["an HTML 200", (_, response) => void response.writeHead(200, { "Content-Type": "text/html" }).end("<html>"), 1, /not JSON \(HTTP 200\)/],
    ["broken JSON", (_, response) => void response.writeHead(200, { "Content-Type": "application/json" }).end("{"), 1, /not JSON \(HTTP 200\)/],
    ["another contract", (_, response) => json(response, 201, { ok: true }), 1, /does not match this version/],
    ["a redirect", (_, response) => void response.writeHead(307, { Location: origin }).end(), 1, /redirect/],
  ];

  it.each(unknownOutcomes)("keeps one key and prints it when a write ends in %s", async (_, answer, attempts, message) => {
    routes({ "PUT /api/v1/checkins/today": answer });
    const { code, stdout, stderr } = await dotteam(["checkin", "--note", "Done", "--timeout", "1"]);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    const key = String(received[0]?.headers["idempotency-key"]);
    expect(key).toMatch(UUID);
    expect(received.map(({ headers, body }) => [headers["idempotency-key"], body])).toEqual(
      Array.from({ length: attempts }, () => [key, '{"note":"Done"}']),
    );
    const [first, ...rest] = stderr.split("\n");
    expect(first?.replace("dotteam: ", "")).toMatch(message);
    expect(rest).toEqual([
      `The change may have been saved. To retry it safely, repeat the command with --idempotency-key ${key}`,
      "",
    ]);
  });

  it("prints no key when nothing can have been saved", async () => {
    for (const code of ["RATE_LIMITED", "IDEMPOTENCY_CONFLICT", "TRANSITION_REJECTED"] as const) {
      routes({ [API_TRANSITION]: refuse(code) });
      expect((await dotteam(["task", "start", "task-1", "--expected-version", "3"])).stderr).not.toContain("--idempotency-key");
    }
    routes({ [API_TRANSITION]: refuse("TEMPORARILY_UNAVAILABLE") });
    const dryRun = await dotteam(["task", "start", "task-1", "--expected-version", "3", "--dry-run"]);
    expect(dryRun).toMatchObject({ code: 1 });
    expect(dryRun.stderr).not.toContain("--idempotency-key");
  });
});

describe("token and address", () => {
  it("refuses a missing or malformed token at once, without repeating it", async () => {
    const runs = [["whoami"], ["mcp", "serve", "--stdio"]].flatMap((args) =>
      [undefined, "", "canary", `${TOKEN}x`, `${TOKEN}\n`].map((token) => ({ args, token })),
    );
    await inParallel(runs, async ({ args, token }) => {
      const result = await dotteam(args, { DOTTEAM_TOKEN: token });
      expect(result).toMatchObject({ code: 3, stdout: "" });
      expect(result.stderr).toContain("DOTTEAM_TOKEN");
      expect(result.stderr).not.toContain("canary");
    });
    expect(received).toEqual([]);
  });

  it("refuses an argument that looks like a token, wherever it is", async () => {
    const other = `dtp_${"b".repeat(43)}`;
    const partial = other.slice(0, 20);
    const lines = [
      [other],
      ["whoami", other],
      ["whoami", "--token", other],
      ["whoami", `--token=${other}`],
      ["whoami", `--${other}`],
      ["task", "create", "--project", "project-1", "--title", `see ${partial}`],
      ["checkin", "--note", other.toUpperCase()],
      ["mcp", "serve", "--stdio", other],
      ["--help", other],
    ];
    const refusal =
      "dotteam: An argument looks like an access token. Set DOTTEAM_TOKEN instead, and revoke that token if it is real.\n";
    await inParallel(lines, async (args) => {
      expect(await dotteam(args)).toEqual({ code: 2, stdout: "", stderr: refusal });
    });
    // The configured value itself, even when it is no valid token.
    const odd = "canary-canary-canary";
    expect(await dotteam(["checkin", "--note", odd], { DOTTEAM_TOKEN: odd })).toEqual({ code: 2, stdout: "", stderr: refusal });
    expect(received).toEqual([]);
  });

  it("accepts a title that only mentions the public prefix", async () => {
    routes({ "POST /api/v1/projects/project-1/tasks": TASK_WRITTEN });
    expect((await dotteam(["task", "create", "--project", "project-1", "--title", "Rotate dtp_abcdefgh"])).code).toBe(0);
  });

  it("requires https except on this computer", async () => {
    const refused = [
      undefined,
      "",
      "canary",
      "http://canary.example.test",
      "http://localhost.canary.test",
      "http://127.0.0.1.canary.test",
      "http://127.0.0.2:8787",
      "http://0.0.0.0:8787",
      "http://[::2]:8787",
      "ftp://localhost",
      "https://canary:canary@dotteam.example.test",
      "http://localhost@dotteam.example.test",
      "https://dotteam.example.test/canary",
      "https://dotteam.example.test?canary",
      "https://dotteam.example.test/#canary",
      "https://dotteam.example.test?",
    ];
    const runs = [["whoami"], ["mcp", "serve", "--stdio"]].flatMap((args) => refused.map((url) => ({ args, url })));
    await inParallel(runs, async ({ args, url }) => {
      const result = await dotteam(args, { DOTTEAM_API_URL: url });
      expect(result, url).toMatchObject({ code: 2, stdout: "" });
      expect(result.stderr, url).toContain("DOTTEAM_API_URL");
      expect(result.stderr, url).not.toMatch(/canary/);
    });
    expect(received).toEqual([]);
  });

  it("accepts loopback http and any https address", async () => {
    routes({ "GET /api/v1/me": ME });
    const { port } = new URL(origin);
    for (const url of [`${origin}/`, `http://localhost:${port}`]) {
      expect((await dotteam(["whoami"], { DOTTEAM_API_URL: url })).code, url).toBe(0);
    }
    expect(received.map(({ headers }) => headers.host)).toEqual([`127.0.0.1:${port}`, `localhost:${port}`]);
    // Nothing listens there with TLS or on ::1: reaching the network is the proof.
    await inParallel([`https://127.0.0.1:${port}`, `https://localhost:${port}`, "http://[::1]:9"], async (url) => {
      const result = await dotteam(["whoami"], { DOTTEAM_API_URL: url });
      expect(result.code, url).toBe(1);
      expect(result.stderr, url).toMatch(/^dotteam: Cannot reach dotteam/);
    });
  });

  it("does not follow a redirect or name its target", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      received = [];
      routes({
        "GET /api/v1/me": (_: Received, response: ServerResponse) => void response.writeHead(status, { Location: `${origin}/canary?t=${TOKEN}` }).end(),
      });
      const result = await dotteam(["whoami"]);
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("redirect");
      expect(result.stderr).not.toContain("canary");
      expect(sent()).toEqual(["GET /api/v1/me"]);
    }
  });

  it("hides a token the server sends back", async () => {
    routes({ "GET /api/v1/me": refuse("FORBIDDEN", { message: `Bad ${TOKEN}` }) });
    expect((await dotteam(["whoami"])).stderr).toBe("dotteam: Bad [token] [FORBIDDEN, request req-1]\n");
    routes({ "GET /api/v1/tasks/task-1": { ok: true, task: { ...taskDetail, title: TOKEN } } });
    for (const format of ["json", "table", "markdown"]) {
      expect((await dotteam(["task", "show", "task-1", "--format", format])).stdout).toMatch(/\[token\\?\]/);
    }
  });
});

describe("output", () => {
  const hostile = `a${ESC}[2J${CSI}31m${RIGHT_TO_LEFT}\r\n\u2028| [x](https://example.test) \u007f\u0000`;
  // eslint-disable-next-line no-control-regex
  const ACTIVE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;

  it("sends no control or direction character to the terminal in any format", async () => {
    routes({ "GET /api/v1/projects/project-1/tasks": { ...TASKS, items: [{ ...task, title: hostile }] } });
    const list = ["task", "list", "--project", "project-1", "--format"];
    const table = await dotteam([...list, "table"]);
    expect(table.stdout).not.toMatch(ACTIVE);
    expect(table.stdout.split("\n")).toHaveLength(3);
    expect(table.stdout).toContain("a\\u001b[2J\\u009b31m\\u202e\\u000d\\n\\u2028| [x](https://example.test) \\u007f\\u0000");
    const markdown = await dotteam([...list, "markdown"]);
    expect(markdown.stdout).not.toMatch(ACTIVE);
    expect(markdown.stdout.split("\n")).toHaveLength(4);
    expect(markdown.stdout).toContain("\\\\n\\\\u2028\\| \\[x\\]\\(https://example.test\\)");
    const asJson = await dotteam([...list, "json"]);
    expect(asJson.stdout).not.toMatch(ACTIVE);
    expect((JSON.parse(asJson.stdout) as typeof TASKS).items[0]?.title).toBe(hostile);
  });

  it("escapes server text on stderr", async () => {
    routes({ "GET /api/v1/me": refuse("FORBIDDEN", { message: `No${ESC}[31m` }) });
    const { stderr } = await dotteam(["whoami"]);
    expect(stderr).toContain("No\\u001b[31m");
    expect(stderr).not.toContain(ESC);
  });

  it("ends quietly when the reader of the pipe leaves", async () => {
    const many = { ...TASKS, items: Array.from({ length: 5000 }, (_, at) => ({ ...task, id: `task-${at}` })) };
    routes({ "GET /api/v1/projects/project-1/tasks": many });
    const child = start(["task", "list", "--project", "project-1", "--json"]);
    child.stdout.once("data", () => child.stdout.destroy());
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    const [code] = (await once(child, "close")) as [number | null];
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  });

  // Every write to this Linux device fails with ENOSPC, like a full disk.
  it.skipIf(!existsSync("/dev/full"))("is 1 when the result cannot be written", async () => {
    routes({ "GET /api/v1/me": ME });
    const full = openSync("/dev/full", "w");
    const child = spawn(process.execPath, [BIN, "whoami", "--json"], {
      env: { DOTTEAM_API_URL: origin, DOTTEAM_TOKEN: TOKEN },
      stdio: ["ignore", full, "pipe"],
    });
    closeSync(full);
    let stderr = "";
    child.stderr?.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    const [code] = (await once(child, "close")) as [number | null];
    expect({ code, stderr }).toEqual({ code: 1, stderr: "dotteam: The result could not be written (ENOSPC).\n" });
  });

  it("prints help on stdout without a token or an address", async () => {
    const none = { DOTTEAM_TOKEN: undefined, DOTTEAM_API_URL: undefined };
    const general = await dotteam(["--help"], none);
    expect(general).toMatchObject({ code: 0, stderr: "" });
    await inParallel(COMMANDS, async (command) => {
      expect(general.stdout).toContain(`  ${command.name} `);
      const help = await dotteam([...command.name.split(" "), "--help"], none);
      expect(help).toMatchObject({ code: 0, stderr: "" });
      expect(help.stdout).toContain(`Usage: dotteam ${command.name}`);
      for (const option of Object.keys(command.options)) expect(help.stdout).toContain(`  --${option} `);
      expect(help.stdout.includes("--dry-run")).toBe(command.route !== undefined && !command.route.startsWith("GET "));
    });
    expect((await dotteam(["task", "--help"], none)).stdout).toBe(general.stdout);
  });
});

describe("mcp serve --stdio", () => {
  const SERVE = ["mcp", "serve", "--stdio"];
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": REVISION,
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const rpc = (id: unknown, method: string, params: object = {}) => ({ jsonrpc: "2.0", id, method, params: { ...params, _meta } });

  /** The SDK's own HTTP handler, as the Worker mounts it. */
  function serveRealMcp(): void {
    const mcp = createMcpHandler(
      () => {
        const instance = new McpServer({ name: "remote", version: "9.9.9" }, { capabilities: { tools: {} }, instructions: "Remote rules" });
        instance.setRequestHandler("tools/list", async () => ({
          tools: [{ name: "remote_tool", description: "Only the server knows it", inputSchema: { type: "object" as const } }],
        }));
        instance.setRequestHandler("tools/call", async (request) => ({
          content: [{ type: "text" as const, text: `ran ${request.params.name}` }],
        }));
        return instance;
      },
      { legacy: "reject", maxSubscriptions: 0 },
    );
    handler = async ({ method, url, headers, body }, response) => {
      const answer = await mcp.fetch(new Request(`${origin}${url}`, { method, headers: headers as Record<string, string>, body }));
      response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text());
    };
  }

  async function serve(lines: readonly string[], args: string[] = []): Promise<Result & { messages: Record<string, unknown>[] }> {
    const child = start([...SERVE, ...args]);
    const done = finish(child);
    child.stdin.end(lines.join("\n"));
    const result = await done;
    return { ...result, messages: result.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) };
  }

  it("connects the real client to the remote server at 2026-07-28", async () => {
    serveRealMcp();
    const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: { pin: REVISION } } });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, ...SERVE],
      env: { DOTTEAM_API_URL: origin, DOTTEAM_TOKEN: TOKEN },
      stderr: "pipe",
    });
    const errors: Error[] = [];
    client.onerror = (error) => errors.push(error);
    let stderr = "";
    transport.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    try {
      await client.connect(transport);
      expect(client.getNegotiatedProtocolVersion()).toBe(REVISION);
      expect(client.getServerVersion()).toMatchObject({ name: "remote", version: "9.9.9" });
      expect(client.getInstructions()).toBe("Remote rules");
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["remote_tool"]);
      expect((await client.callTool({ name: "naïve tool", arguments: {} })).content).toEqual([{ type: "text", text: "ran naïve tool" }]);
    } finally {
      await client.close();
    }
    expect({ errors, stderr }).toEqual({ errors: [], stderr: "" });
    expect(received.length).toBeGreaterThanOrEqual(3);
    for (const { method, url, headers } of received) {
      expect(`${method} ${url}`).toBe("POST /mcp");
      expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(headers["mcp-protocol-version"]).toBe(REVISION);
    }
    expect(received.at(-1)?.headers).toMatchObject({
      "mcp-method": "tools/call",
      "mcp-name": `=?base64?${Buffer.from("naïve tool").toString("base64")}?=`,
    });
  });

  it("passes the server's refusal of an older client through", async () => {
    serveRealMcp();
    const { code, messages, stderr } = await serve([
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {} } }),
    ]);
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(messages).toMatchObject([{ jsonrpc: "2.0", id: 7, error: { code: -32022, data: { supported: [REVISION] } } }]);
  });

  // Revision 2026-07-28 has no handshake and requires the version in `_meta` of
  // every request (basic/index, "Per-request protocol fields"), so a client
  // cannot negotiate it with `initialize` and leave it out afterwards. Adding
  // the header for such a client would not help it either.
  it("adds no version to a request that names none, which the server refuses with or without the header", async () => {
    serveRealMcp();
    const bare = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
    const { messages } = await serve([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: REVISION, capabilities: {} } }),
      JSON.stringify(bare),
    ]);
    expect(messages).toHaveLength(2);
    for (const message of messages) expect(message).toMatchObject({ error: { code: -32022 } });
    expect(received.map(({ headers }) => headers["mcp-protocol-version"])).toEqual([undefined, undefined]);

    const withHeader = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": REVISION,
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify(bare),
    });
    expect(withHeader.status).toBe(400);
    expect(await withHeader.json()).toMatchObject({ error: { code: -32602, data: { envelope: { missing: ["_meta"] } } } });
  });

  it("sends each message unchanged and answers out of order, also after stdin ends", async () => {
    const child = start(SERVE);
    const answered = once(child.stdout, "data");
    handler = async ({ body }, response) => {
      const { id } = JSON.parse(body) as { id: unknown };
      // The last line has no line break, so "1" is only sent once stdin has
      // ended, and 1 is held until the answer to "1" is out.
      if (id === 1) await answered;
      response.writeHead(200, { "Content-Type": "application/json" }).end(`{"jsonrpc":"2.0",\n"id":${JSON.stringify(id)},"result":{"n":12345678901234567890}}`);
    };
    const first = `{"jsonrpc":"2.0", "id":1,"method":"a","params":{"n":12345678901234567890,"t":"\u2028é"}}`;
    const done = finish(child);
    child.stdin.end([first, "", JSON.stringify(rpc("1", "b"))].join("\n"));
    expect(await done).toEqual({
      code: 0,
      stdout:
        '{"jsonrpc":"2.0", "id":"1","result":{"n":12345678901234567890}}\n{"jsonrpc":"2.0", "id":1,"result":{"n":12345678901234567890}}\n',
      stderr: "",
    });
    expect(received.map(({ body }) => body)).toContain(first);
  });

  it("reads a message split across chunks", async () => {
    const { promise: arrived, resolve } = Promise.withResolvers<void>();
    handler = ({ body }, response) => {
      resolve();
      json(response, 200, { jsonrpc: "2.0", id: (JSON.parse(body) as { id: number }).id, result: {} });
    };
    const child = start(SERVE);
    const done = finish(child);
    const lines = Buffer.from(`${JSON.stringify(rpc(1, "a"))}\n${JSON.stringify(rpc(2, "b", { t: "é" }))}\n`);
    const cut = lines.indexOf(0xc3) + 1;
    child.stdin.write(lines.subarray(0, cut));
    // Message 1 arrived, so the half character written with it was read too.
    await arrived;
    child.stdin.end(lines.subarray(cut));
    const { code, stdout } = await done;
    expect(code).toBe(0);
    expect(stdout.split("\n").filter(Boolean)).toHaveLength(2);
    expect(received.map(({ body }) => (JSON.parse(body) as { params: { t?: string } }).params.t)).toEqual([undefined, "é"]);
  });

  it("turns a failed call into an error with the same id", async () => {
    const answers: Record<string, Handler> = {
      gate: refuse("AUTH_REQUIRED"),
      html: (_, response) => void response.writeHead(502, { "Content-Type": "text/html" }).end("<html>canary</html>"),
      redirect: (_, response) => void response.writeHead(307, { Location: `${origin}/canary` }).end(),
      dropped: (_, response) => void response.destroy(),
      silent: () => undefined,
      foreign: (_, response) => json(response, 200, { jsonrpc: "2.0", id: "other", result: { canary: true } }),
      accepted: (_, response) => void response.writeHead(202).end(),
      empty: (_, response) => void response.writeHead(204).end(),
      anonymous: (_, response) => json(response, 413, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "Too large" } }),
    };
    handler = (request, response) => answers[(JSON.parse(request.body) as { id: string }).id]?.(request, response);
    const { code, messages, stdout, stderr } = await serve(
      Object.keys(answers).map((id) => JSON.stringify(rpc(id, "tools/list"))),
      ["--timeout", "2"],
    );
    expect(code).toBe(0);
    expect(stdout + stderr).not.toContain("canary");
    expect(stderr.split("\n").sort()).toEqual([
      "",
      expect.stringMatching(/^dotteam: Cannot reach dotteam(?: \([A-Z_]+\))?\.$/),
      "dotteam: No answer within 2 seconds.",
    ]);
    expect(messages).toHaveLength(Object.keys(answers).length);
    expect(Object.fromEntries(messages.map(({ id, error }) => [id, error]))).toEqual({
      gate: { code: -32603, message: "Fixed message.", data: { error: "AUTH_REQUIRED", status: 401, requestId: "req-1" } },
      html: { code: -32603, message: "The answer of the server is not usable (HTTP 502)." },
      redirect: { code: -32603, message: "The answer of the server is not usable (HTTP 307)." },
      dropped: { code: -32603, message: expect.stringMatching(/^Cannot reach dotteam/) as string },
      silent: { code: -32603, message: "No answer within 2 seconds." },
      foreign: { code: -32603, message: "The answer of the server is not usable (HTTP 200)." },
      accepted: { code: -32603, message: "The answer of the server is not usable (HTTP 202)." },
      empty: { code: -32603, message: "The answer of the server is not usable (HTTP 204)." },
      anonymous: { code: -32000, message: "Too large" },
    });
    // A tool call may write, so the proxy never repeats one by itself.
    expect(received).toHaveLength(Object.keys(answers).length);
  });

  it("answers a line that is no request without sending it", async () => {
    const { code, messages } = await serve(["{", "[]", "1", "{}", JSON.stringify({ jsonrpc: "2.0", id: null, method: "a" }), '{"id":5}']);
    expect(code).toBe(0);
    expect(messages.map(({ id, error }) => [id, (error as { code: number }).code])).toEqual([
      [null, -32700],
      [null, -32600],
      [null, -32600],
      [null, -32600],
      [null, -32600],
      [5, -32600],
    ]);
    expect(received).toEqual([]);
  });

  it("cancels one open request and answers nothing for it or for a notification", async () => {
    // The timeout is longer than the test's, so only the cancellation can close request 1.
    const child = start([...SERVE, "--timeout", "300"]);
    const { promise: closed, resolve } = Promise.withResolvers<void>();
    const write = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    handler = ({ body }, response) => {
      const { id } = JSON.parse(body) as { id?: number };
      if (id === 1) {
        response.on("close", resolve);
        write({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
      } else if (id === undefined) response.writeHead(202).end();
      else json(response, 200, { jsonrpc: "2.0", id, result: {} });
    };
    const done = finish(child);
    write(rpc(1, "tools/call", { name: "slow" }));
    await closed;
    // Closed by the running proxy, not by its exit.
    expect(child.exitCode).toBeNull();
    write({ jsonrpc: "2.0", method: "notifications/other" });
    write(rpc(2, "tools/list"));
    child.stdin.end();
    expect(await done).toEqual({ code: 0, stdout: '{"jsonrpc":"2.0","id":2,"result":{}}\n', stderr: "" });
    expect(received.map(({ headers }) => headers["mcp-method"]).sort()).toEqual(["notifications/other", "tools/call", "tools/list"]);
  });

  it("ends quietly when the client closes stdout while stdin stays open", async () => {
    const child = start(SERVE);
    handler = async (_, response) => {
      child.stdout.destroy();
      await once(child.stdout, "close");
      json(response, 200, { jsonrpc: "2.0", id: 1, result: {} });
    };
    child.stdin.write(`${JSON.stringify(rpc(1, "tools/list"))}\n`);
    expect(await finish(child)).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("forwards a line of 10 MiB, and stops at once on a longer one without answering open requests", async () => {
    const max = 10 * 1024 * 1024;
    const child = start([...SERVE, "--timeout", "300"]);
    const { promise: closed, resolve } = Promise.withResolvers<void>();
    handler = (_, response) => {
      response.on("close", resolve);
      // One byte too long, with its line break in the same write; stdin stays open.
      child.stdin.write(Buffer.concat([Buffer.alloc(max + 1, " "), Buffer.from("\n")]));
    };
    // The proxy stops reading, so the rest of the line cannot be delivered.
    child.stdin.on("error", () => undefined);
    const done = finish(child);
    child.stdin.write(`${JSON.stringify(rpc(1, "tools/list")).padEnd(max)}\n`);
    expect(await done).toEqual({ code: 2, stdout: "", stderr: "dotteam: A message on stdin is larger than 10 MiB.\n" });
    await closed;
    expect(received.map(({ body }) => body.length)).toEqual([max]);
  });

  it("hides a token the server sends back", async () => {
    handler = (_, response) => json(response, 200, { jsonrpc: "2.0", id: 1, result: { text: TOKEN } });
    expect((await serve([JSON.stringify(rpc(1, "tools/list"))])).messages).toEqual([{ jsonrpc: "2.0", id: 1, result: { text: "[token]" } }]);
  });

  it.each(["SIGINT", "SIGTERM"] as const)("stops with exit 1 on %s and answers nothing, also after stdin ended", async (signal) => {
    for (const ended of [false, true]) {
      const child = start(SERVE);
      handler = () => void child.kill(signal);
      const line = JSON.stringify(rpc(1, "tools/list"));
      // Without a line break the message is only sent once stdin has ended.
      if (ended) child.stdin.end(line);
      else child.stdin.write(`${line}\n`);
      expect(await finish(child)).toEqual({ code: 1, stdout: "", stderr: "dotteam: Interrupted.\n" });
    }
  });
});
