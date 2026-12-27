import { sha256Hex } from "@dotteam/shared";
import type { ApiRoute } from "@dotteam/shared/contracts/integrations";
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { AUTH_ORIGIN } from "./auth-fixtures";
import {
  COORD_PROJECTS,
  COORD_TASKS,
  COORD_TEAMS,
  COORD_UPDATES,
  COORD_USERS,
  type CoordinationApiMember,
} from "./coordination-fixture";
import { ISOLATION_IDS, resetIsolationRows, type IsolationFixture } from "./isolation-fixture";
import { insertPat } from "./pat-fixture";

// TASK-127: one table of commands and the four ways to send each of them.
// - `web`: HTTP with the member's session, as the browser does.
// - `cli`: the `dotteam` binary, one process per command.
// - `stdio`: the official MCP client in front of `dotteam mcp serve --stdio`.
// - `mcp`: the official MCP client over Streamable HTTP.
// All reach the one Worker and D1 of the test file (cli-host.ts).

export type Json = Record<string, unknown>;
export const REVISION = "2026-07-28";

// A test starts several processes, which takes seconds while the whole suite
// runs beside it. A test that timed out would go on writing under the next one.
vi.setConfig({ testTimeout: 60_000 });

// The Node side.

const tokens = new Set<string>();

/** Calls cli-host.ts. No answer, whatever process or client it comes from, may hold a token. */
export async function host<Reply = Json>(operation: string, input: object = {}): Promise<Reply> {
  const response = await env.CLI_HOST.fetch(`${AUTH_ORIGIN}/${operation}`, { method: "POST", body: JSON.stringify(input) });
  const text = await response.text();
  expect(response.status, text).toBe(200);
  for (const token of tokens) expect(text.includes(token), `a token in the answer of ${operation}`).toBe(false);
  return JSON.parse(text) as Reply;
}

export interface Finished {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface Failure {
  name: string;
  message: string;
  code?: unknown;
  data?: unknown;
}

/** A token of `member` for both transports, with every scope. */
export async function parityToken(member: CoordinationApiMember): Promise<{ id: string; token: string }> {
  const pat = await insertPat({ userId: member.userId });
  tokens.add(pat.token);
  return pat;
}

export const dotteam = (token: string, args: readonly string[], processEnv: Record<string, string> = {}) =>
  host<Finished>("run", { args, token, env: processEnv });

/** Ends what the file started, also after a failed set-up; a process or client a test left open fails here. */
export async function stopHost(callers: Readonly<Record<string, Caller>> = {}): Promise<void> {
  const closed = await Promise.allSettled(Object.values(callers).map((caller) => caller.close()));
  const stopped = await host("stop");
  expect(closed.filter(({ status }) => status === "rejected")).toEqual([]);
  expect(stopped).toEqual({ left: 0 });
}

/** Runs `use`, then `close` with its checks; after a failure `close` only cleans up, and the failure is the one reported. */
export async function closing<Result>(use: () => Promise<Result>, close: () => Promise<unknown>): Promise<Result> {
  let result: Result;
  try {
    result = await use();
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
  await close();
  return result;
}

// The table.

export type Persona = "owner" | "deliveryDirector" | "dualStaff" | "opsStaff" | "deliveryStaff";

export interface Command {
  route: ApiRoute;
  /** Name in `dotteam`; absent when the CLI has no such command. */
  cli?: string;
  /** Name of the MCP tool; absent when there is none. */
  tool?: string;
  as: Persona;
  /** Values of the `:param`s of the route. */
  params?: Record<string, string>;
  /** Query of a read, body of a write. */
  input?: Json;
  /** Body fields that the CLI command and the tool set themselves. */
  fixed?: Json;
}

const { shared } = COORD_PROJECTS;
const PERIOD = { periodStart: "2026-11-23", periodEnd: "2026-11-29" };

export const WRITES: readonly Command[] = [
  {
    route: "POST /api/v1/projects/:projectId/tasks",
    cli: "task create",
    tool: "create_task",
    as: "deliveryDirector",
    params: { projectId: shared },
    input: {
      title: "  Parity task ",
      description: "First line\nSecond — line",
      priority: 1,
      startDate: "2099-06-01",
      dueDate: "2099-06-30",
      assigneeUserId: COORD_USERS.dualStaff,
      reviewerUserId: COORD_USERS.deliveryDirector,
    },
  },
  {
    route: "PATCH /api/v1/tasks/:taskId",
    tool: "update_task",
    as: "deliveryDirector",
    params: { taskId: COORD_TASKS.shared },
    input: { expectedVersion: 1, title: "Parity title", dueDate: null },
  },
  {
    route: "PUT /api/v1/tasks/:taskId/assignee",
    tool: "assign_task",
    as: "deliveryDirector",
    params: { taskId: COORD_TASKS.shared },
    input: { expectedVersion: 1, assigneeUserId: COORD_USERS.deliveryStaff },
  },
  {
    route: "POST /api/v1/tasks/:taskId/transitions",
    cli: "task start",
    tool: "start_task",
    as: "dualStaff",
    params: { taskId: COORD_TASKS.delivery },
    input: { expectedVersion: 1 },
    fixed: { to: "in_progress" },
  },
  {
    route: "POST /api/v1/tasks/:taskId/transitions",
    cli: "task submit",
    tool: "submit_for_review",
    as: "dualStaff",
    params: { taskId: COORD_TASKS.shared },
    input: { expectedVersion: 1 },
    fixed: { to: "in_review" },
  },
  {
    route: "POST /api/v1/tasks/:taskId/blockers",
    tool: "raise_blocker",
    as: "dualStaff",
    params: { taskId: COORD_TASKS.shared },
    input: { impact: "Parity impact", nextAction: "Ask", followUpDate: "2099-06-20", critical: true },
  },
  {
    route: "PATCH /api/v1/blockers/:blockerId",
    tool: "update_blocker",
    as: "dualStaff",
    params: { blockerId: ISOLATION_IDS.sharedBlocker },
    input: { expectedVersion: 1, status: "mitigating" },
  },
  {
    route: "POST /api/v1/tasks/:taskId/comments",
    tool: "comment_on_task",
    as: "dualStaff",
    params: { taskId: COORD_TASKS.shared },
    input: { body: "Parity comment" },
  },
  {
    route: "POST /api/v1/tasks/:taskId/evidence",
    tool: "add_task_evidence",
    as: "dualStaff",
    params: { taskId: COORD_TASKS.shared },
    input: { url: "https://example.test/proof", label: "Proof" },
    fixed: { kind: "external_url" },
  },
  {
    route: "POST /api/v1/projects/:projectId/updates",
    cli: "update create",
    tool: "draft_project_update",
    as: "dualStaff",
    params: { projectId: shared },
    input: { ...PERIOD, summary: "Parity summary", nextSteps: "Ship", completedTaskIds: [COORD_TASKS.shared] },
  },
  {
    route: "PATCH /api/v1/updates/:updateId",
    tool: "edit_project_update",
    as: "deliveryDirector",
    params: { updateId: COORD_UPDATES.deliveryDraft },
    input: { expectedVersion: 1, summary: "Parity edit" },
  },
  {
    route: "POST /api/v1/updates/:updateId/post",
    tool: "post_project_update",
    as: "deliveryDirector",
    params: { updateId: COORD_UPDATES.deliveryDraft },
    input: { expectedVersion: 1 },
  },
  {
    route: "PUT /api/v1/checkins/today",
    cli: "checkin",
    tool: "submit_daily_checkin",
    as: "dualStaff",
    input: { note: "Parity note" },
  },
  {
    route: "POST /api/v1/updates/:updateId/comments",
    tool: "comment_on_update",
    as: "dualStaff",
    params: { updateId: COORD_UPDATES.sharedPosted },
    input: { body: "Parity comment" },
  },
];

const inShared = { projectId: shared };
export const READS: readonly Command[] = [
  { route: "GET /api/v1/me", cli: "whoami", tool: "get_workspace_context", as: "dualStaff" },
  { route: "GET /api/v1/me/work", cli: "today", tool: "get_my_priorities", as: "dualStaff" },
  { route: "GET /api/v1/me/work", cli: "priorities", tool: "get_my_priorities", as: "dualStaff" },
  { route: "GET /api/v1/inbox", cli: "inbox", as: "dualStaff", input: { tab: "action", limit: 2 } },
  { route: "GET /api/v1/projects/:projectId/blockers", cli: "blockers", tool: "list_blockers", as: "dualStaff", params: inShared, input: { status: "open" } },
  { route: "GET /api/v1/projects", cli: "project list", tool: "list_projects", as: "dualStaff", input: { q: " ORBIT ", limit: 2 } },
  { route: "GET /api/v1/projects/:projectId", cli: "project show", tool: "get_project_context", as: "dualStaff", params: inShared },
  {
    route: "GET /api/v1/projects/:projectId/tasks",
    cli: "task list",
    tool: "list_tasks",
    as: "dualStaff",
    params: inShared,
    input: { status: ["ready", "in_progress"], limit: 1 },
  },
  { route: "GET /api/v1/tasks/:taskId", cli: "task show", tool: "get_task", as: "dualStaff", params: { taskId: COORD_TASKS.shared } },
  { route: "GET /api/v1/weekly-summary", cli: "summary", tool: "get_weekly_summary", as: "dualStaff", input: { weekStart: "2026-12-07" } },
  { route: "GET /api/v1/projects/summary", tool: "get_project_summary", as: "dualStaff" },
  { route: "GET /api/v1/projects/:projectId/health", tool: "get_project_health", as: "dualStaff", params: inShared },
  { route: "GET /api/v1/projects/:projectId/milestones", tool: "list_project_milestones", as: "dualStaff", params: inShared },
  { route: "GET /api/v1/team-workspaces/:teamId", tool: "get_team_workload", as: "dualStaff", params: { teamId: COORD_TEAMS.delivery } },
  { route: "GET /api/v1/tasks/:taskId/comments", tool: "list_task_comments", as: "dualStaff", params: { taskId: COORD_TASKS.shared } },
  { route: "GET /api/v1/projects/:projectId/people", tool: "list_project_people", as: "dualStaff", params: inShared },
  { route: "GET /api/v1/projects/:projectId/updates", tool: "list_project_updates", as: "dualStaff", params: inShared },
  { route: "GET /api/v1/updates/:updateId", tool: "get_project_update", as: "dualStaff", params: { updateId: COORD_UPDATES.sharedPosted } },
  { route: "GET /api/v1/updates/:updateId/comments", tool: "list_update_comments", as: "dualStaff", params: { updateId: COORD_UPDATES.sharedPosted } },
  { route: "GET /api/v1/checkins/today", tool: "get_daily_checkin", as: "dualStaff" },
  { route: "GET /api/v1/checkins/missing", tool: "get_missing_checkins", as: "deliveryDirector", input: { date: "2026-11-25" } },
  { route: "GET /api/v1/projects/:projectId/client/preview", tool: "preview_client_update", as: "deliveryDirector", params: inShared },
];

export const nameOf = ({ cli, tool }: Command) => cli ?? tool ?? "";

export function writeNamed(name: string): Command {
  const found = WRITES.find((command) => nameOf(command) === name);
  if (found === undefined) throw new Error(`no write ${name}`);
  return found;
}

// The four ways.

export const LANES = ["web", "cli", "stdio", "mcp"] as const;
export type Lane = (typeof LANES)[number];
/** `audit_event.transport` of a write. */
export const TRANSPORT_OF: Readonly<Record<Lane, string>> = { web: "web", cli: "cli", stdio: "mcp", mcp: "mcp" };

/** The lanes a command has. */
export const lanesOf = ({ cli, tool }: Command): Lane[] =>
  LANES.filter((lane) => lane === "web" || (lane === "cli" ? cli !== undefined : tool !== undefined));

export interface Answer {
  /** The body of a success; for a refusal the error body without its `requestId`. */
  body: Json;
  ok: boolean;
  /** Web only. */
  status?: number;
  /** CLI only: a refusal is text there. */
  finished?: Finished;
  /** MCP only: the version a stale write is told. */
  currentVersion?: unknown;
  /** MCP only: the body as sent, with its marks of untrusted text. */
  marked?: Json;
}

/** The arguments of `dotteam` by field, written out so a renamed or swapped option of the CLI fails. */
const OPTION_OF: Readonly<Record<string, string>> = {
  projectId: "project",
  title: "title",
  description: "description",
  priority: "priority",
  startDate: "start-date",
  dueDate: "due-date",
  assigneeUserId: "assignee",
  reviewerUserId: "reviewer",
  expectedVersion: "expected-version",
  periodStart: "period-start",
  periodEnd: "period-end",
  summary: "summary",
  nextSteps: "next-steps",
  completedTaskIds: "completed-task",
  note: "note",
  tab: "tab",
  limit: "limit",
  cursor: "cursor",
  status: "status",
  q: "search",
  weekStart: "week-start",
};
/** Commands whose record id is an argument, not an option. */
const TAKES_ID: readonly string[] = ["project show", "task show", "task start", "task submit"];

/** Arguments of `dotteam` for a command. */
export function cliArguments({ cli, params = {}, input = {} }: Command): string[] {
  if (cli === undefined) throw new Error("no CLI command");
  const args = cli.split(" ");
  if (cli === "summary") args.push("--weekly");
  const takesId = TAKES_ID.includes(cli);
  if (takesId) args.push(...Object.values(params));
  for (const [field, value] of Object.entries({ ...(takesId ? {} : params), ...input })) {
    const name = OPTION_OF[field];
    if (name === undefined) throw new Error(`no option for ${field}`);
    for (const item of Array.isArray(value) ? value : [value]) args.push(`--${name}=${String(item)}`);
  }
  return args;
}

const isWrite = ({ route }: Command) => !route.startsWith("GET ");

/** The HTTP request of a command, without a credential. */
export function restRequest(command: Command, key: string, query: Json = {}): { path: string; init: { method: string; headers: Record<string, string>; body?: string } } {
  const { route, params = {}, input = {}, fixed = {} } = command;
  const [method = "", pattern = ""] = route.split(" ");
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...query, ...(isWrite(command) ? {} : input) })) {
    for (const item of Array.isArray(value) ? value : [value]) search.append(name, String(item));
  }
  const path = pattern.replace(/:(\w+)/g, (_, name: string) => params[name] ?? "") + (search.size === 0 ? "" : `?${search}`);
  return isWrite(command)
    ? {
        path,
        init: {
          method,
          headers: { "Content-Type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({ ...input, ...fixed }),
        },
      }
    : { path, init: { method, headers: {} } };
}

const TEXT_OR_NULL = expect.toBeOneOf([null, expect.any(String)]);

/** The value with each text that MCP marks as untrusted replaced by the text: the REST body again. A mark must be whole. */
function unmarked(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unmarked);
  if (typeof value !== "object" || value === null) return value;
  if ("untrustedContent" in value) {
    expect(value).toEqual({
      untrustedContent: true,
      source: { resourceType: expect.any(String), resourceId: TEXT_OR_NULL, authorId: TEXT_OR_NULL, at: TEXT_OR_NULL },
      text: expect.any(String),
    });
    return (value as unknown as { text: string }).text;
  }
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, unmarked(item)]));
}

function refusal({ requestId, ...body }: Json): Json {
  expect(requestId).toEqual(expect.any(String));
  return body;
}

/** What the CLI tells people beside a complete answer, on stderr; anything else there is a failure. */
function cliNote({ nextCursor, truncated }: Json): string {
  if (typeof nextCursor === "string") return `dotteam: More records: repeat the command with --cursor ${nextCursor}\n`;
  return truncated === true ? "dotteam: More work exists than this list shows.\n" : "";
}

interface ToolReply {
  result?: { isError?: boolean; content: unknown; structuredContent: Json };
  error?: Failure;
}

/** One member with a session, a token and two connected MCP clients. */
export interface Caller {
  member: CoordinationApiMember;
  patId: string;
  token: string;
  /** Ids of the two MCP clients in cli-host.ts. */
  clients: Readonly<Record<"stdio" | "mcp", string>>;
  send(lane: Lane, command: Command, key: string): Promise<Answer>;
  /** Closes both clients, which must have seen no message outside the protocol but these errors of the HTTP one. */
  close(httpErrors?: unknown[]): Promise<void>;
}

export async function connectCaller(member: CoordinationApiMember): Promise<Caller> {
  const { id: patId, token } = await parityToken(member);
  const connect = async (over: "http" | "stdio") => {
    const opened = await host<{ id: string; revision: string }>("connect", { over, token, mode: { pin: REVISION } });
    expect(opened).toMatchObject({ id: expect.any(String), revision: REVISION, server: { name: "dotteam" } });
    return opened.id;
  };
  const clients = { stdio: await connect("stdio"), mcp: await connect("http") };

  const send = async (lane: Lane, command: Command, key: string): Promise<Answer> => {
    if (lane === "web") {
      const { path, init } = restRequest(command, key);
      const response = await exports.default.fetch(`${AUTH_ORIGIN}${path}`, {
        ...init,
        headers: { ...init.headers, Cookie: member.cookie, Origin: AUTH_ORIGIN },
      });
      const body = await response.json<Json>();
      return { ok: response.ok, status: response.status, body: response.ok ? body : refusal(body) };
    }
    if (lane === "cli") {
      const args = [...cliArguments(command), "--json", ...(isWrite(command) ? ["--idempotency-key", key] : [])];
      const finished = await dotteam(token, args);
      const ok = finished.code === 0;
      if (!ok) expect(finished.stdout).toBe("");
      const body = ok ? (JSON.parse(finished.stdout) as Json) : {};
      if (ok) expect(finished.stderr).toBe(cliNote(body));
      return { ok, finished, body };
    }
    const { params, input, tool: name } = command;
    const args = { ...params, ...input, ...(isWrite(command) ? { idempotencyKey: key } : {}) };
    const { result, error } = await host<ToolReply>("call", { id: clients[lane], name, args });
    if (result === undefined) throw new Error(`${name} over ${lane}: ${error?.message}`);
    const marked = result.structuredContent;
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(marked) }]);
    if (!result.isError) return { ok: true, body: unmarked(marked) as Json, marked };
    const { currentVersion, ...body } = result.structuredContent;
    return { ok: false, body: refusal(body), currentVersion };
  };

  return {
    member,
    patId,
    token,
    clients,
    send,
    close: async (httpErrors = []) => {
      const stdio = await host("disconnect", { id: clients.stdio });
      const mcp = await host("disconnect", { id: clients.mcp });
      expect(stdio).toEqual({ errors: [], stderr: "", stillRuns: false });
      expect(mcp).toEqual({ errors: httpErrors, stderr: "", stillRuns: false });
    },
  };
}

/** The personas of the table that send commands, connected. */
export async function connectCallers<Name extends Persona>(
  fixture: IsolationFixture,
  names: readonly Name[],
): Promise<Record<Name, Caller>> {
  const connecting = names.map(async (name) => [name, await connectCaller(fixture[name])] as const);
  // After a failure too, all have ended their set-up before `stopHost` cleans up.
  await Promise.allSettled(connecting);
  // So `effectOf` can tell what the set-up stored from what a write stores.
  await scheduler.wait(1000);
  return Object.fromEntries(await Promise.all(connecting)) as Record<Name, Caller>;
}

export type Answers = Partial<Record<Lane, Answer>>;

/** Sends on each of `lanes` at once. When one fails, waits for the others too, so none runs on into the next test. */
export async function onLanes(lanes: readonly Lane[], send: (lane: Lane) => Promise<Answer>): Promise<Answers> {
  const sending = lanes.map(async (lane) => [lane, await send(lane)] as const);
  await Promise.allSettled(sending);
  return Object.fromEntries(await Promise.all(sending));
}

/** What `dotteam` must print for the refusal that REST gives as `body`. */
export function cliRefusal(body: Json): string {
  const { error, message, reason, fieldErrors = {} } = body as {
    error: string;
    message: string;
    reason?: string;
    fieldErrors?: Record<string, string[]>;
  };
  const fields = Object.entries(fieldErrors).map(([field, messages]) => `\n  ${field}: ${messages.join(" ")}`);
  return `dotteam: ${message} [${error}${reason === undefined ? "" : ` ${reason}`}, request <id>]${fields.join("")}\n`;
}

export const withoutRequestId = (stderr: string) => stderr.replace(/request [\w-]+\]/, "request <id>]");

/** Exit code of each HTTP refusal (`B05-L1-09`), written out so the CLI's own map is tested. */
export const EXIT_OF_STATUS: Readonly<Record<number, number>> = { 401: 3, 403: 3, 404: 4, 409: 4, 422: 2 };

/**
 * Requires one refusal on every lane: the HTTP status and body of the web, the
 * same body over MCP with exactly `currentVersion` added or nothing, and the
 * exit code and only the message in the CLI.
 */
export function expectRefusedAlike(
  answers: Answers,
  { status, body, currentVersion, stderr = cliRefusal }: { status: number; body: Json; currentVersion?: number; stderr?: (body: Json) => string },
): void {
  const { web, cli, ...tools } = answers;
  expect(web).toMatchObject({ ok: false, status, body: { ok: false, ...body } });
  const refused = web?.body ?? {};
  for (const [lane, answer] of Object.entries(tools)) {
    expect({ ok: answer.ok, body: answer.body, currentVersion: answer.currentVersion }, lane).toEqual({ ok: false, body: refused, currentVersion });
  }
  if (cli?.finished === undefined) return;
  expect({ ...cli.finished, stderr: withoutRequestId(cli.finished.stderr) }).toEqual({
    code: EXIT_OF_STATUS[status],
    stdout: "",
    stderr: stderr(refused),
  });
}

// The database.

type Tables = Record<string, Json[]>;

/** Every row of every table, in the order of insertion. */
async function allRows(): Promise<Tables> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name",
  ).all<{ name: string }>();
  const rows = await env.DB.batch<Json>(tables.map(({ name }) => env.DB.prepare(`SELECT * FROM "${name}" ORDER BY rowid`)));
  return Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]?.results ?? []]));
}

/** The rows without the last use of a token, which any request but a dry run may record. */
const withoutTokenUse = (tables: Tables): Tables => ({
  ...tables,
  personal_access_token: (tables.personal_access_token ?? []).map((row) => ({ ...row, last_used_at: "<any>" })),
});

export type Fingerprint = Record<string, { rows: number; sha256: string }>;

async function hashed(tables: Tables): Promise<Fingerprint> {
  const entries = Object.entries(tables).map(
    async ([name, rows]) => [name, { rows: rows.length, sha256: await sha256Hex(JSON.stringify(rows)) }] as const,
  );
  return Object.fromEntries(await Promise.all(entries));
}

/** Row count and content hash of every table. */
export const fingerprint = async () => hashed(await allRows());
/** The same without the last use of a token. */
export const fingerprintButTokenUse = async () => hashed(withoutTokenUse(await allRows()));

/**
 * Moves rows the fixture stamped with its own insert time into the past. A row
 * written in the same second would otherwise tie with them, and lists ordered by
 * time then fall back to the random id.
 */
async function backdateRowsSince(resetAt: number): Promise<void> {
  const stamped = Object.entries(await allRows()).filter(([, rows]) =>
    rows.some((row) => typeof row.created_at === "string" && Date.parse(row.created_at) >= resetAt),
  );
  expect(stamped.map(([table]) => table)).toContain("task_evidence");
  const since = new Date(resetAt).toISOString().replace(".000Z", "Z");
  await env.DB.batch(
    stamped.map(([table]) =>
      env.DB.prepare(`UPDATE "${table}" SET created_at = '2026-01-01T00:00:00Z' WHERE created_at >= ?`).bind(since),
    ),
  );
}

/** An instant with a fraction of a second is no match, so it stays and shows as a difference. */
const UUID_OR_INSTANT = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;

export interface Effect {
  /** Per table the rows that are new or changed, as they are now, and the old ones that are gone or changed. */
  written: Record<string, { rows: Json[]; replaced: Json[] }>;
  body: Json;
  /** MCP only. */
  marked?: Json;
}

/**
 * Resets the rows, runs one write and returns its answer with everything it stored, comparable
 * between lanes: each id made by this write becomes `<id n>` in order of
 * appearance, in rows and answer alike, and the time since the reset `<now>`. The
 * transports of the audit rows, the one intended difference, are returned
 * apart. Only a receipt's digest is left out, because it can cover the time of
 * the write: that all lanes digest each write alike is proven where every lane
 * replays the key of every other (cli-mcp-parity-safety.test.ts).
 */
export async function effectOf(
  fixture: IsolationFixture,
  run: () => Promise<Answer>,
): Promise<{ answer: Answer; effect: Effect; transports: unknown[] }> {
  // Stored instants are whole seconds.
  const resetAt = Math.floor(Date.now() / 1000) * 1000;
  await resetIsolationRows(fixture);
  await backdateRowsSince(resetAt);
  const before = withoutTokenUse(await allRows());
  const known = JSON.stringify(before);
  const answer = await run();
  const after = withoutTokenUse(await allRows());
  const isNow = (instant: string) => Date.parse(instant) >= resetAt && Date.parse(instant) <= Date.now() + 1000;
  const transports: unknown[] = [];
  const written: Effect["written"] = {};
  for (const [table, rows] of Object.entries(after)) {
    const previous = before[table] ?? [];
    const old = new Set(previous.map((row) => JSON.stringify(row)));
    const current = new Set(rows.map((row) => JSON.stringify(row)));
    const fresh = rows.filter((row) => !old.has(JSON.stringify(row)));
    const replaced = previous.filter((row) => !current.has(JSON.stringify(row)));
    if (fresh.length === 0 && replaced.length === 0) continue;
    written[table] = {
      rows: fresh.map((row) => {
        if (table === "mutation_receipt") return { ...row, payload_digest: "<digest>" };
        if (table !== "audit_event") return row;
        transports.push(row.transport);
        return { ...row, transport: "<lane>" };
      }),
      replaced,
    };
  }
  const ids = new Map<string, string>();
  const effect = JSON.stringify({ written, body: answer.body, marked: answer.marked }).replace(UUID_OR_INSTANT, (value) => {
    if (value.endsWith("Z")) return isNow(value) ? "<now>" : value;
    if (known.includes(value)) return value;
    if (!ids.has(value)) ids.set(value, `<id ${ids.size + 1}>`);
    return ids.get(value) ?? "";
  });
  return { answer, effect: JSON.parse(effect) as Effect, transports };
}
