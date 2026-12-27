import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { deriveWebhookSecret } from "../../src/lib/integrations/github-signature";
import { Hono } from "hono";
import type { Router } from "hono/router";
import worker from "../../worker/index";
import { AUTH_ORIGIN } from "./auth-fixtures";

// What the three TASK-132 suites (`integrations-security`, `openapi-parity`,
// `client-leakage-github`) share: raw requests to the real Worker, deliveries
// signed as GitHub signs them, raw MCP messages, the routes the Worker's root
// app registers and a copy of every table and stored file.

// The root app is not exported, so each router records what it is given while a
// second copy of `worker/index.ts` (the query makes it one) registers its routes.
const registrations = new Map<unknown, { method: string; path: string }[]>();
const routers = Object.getPrototypeOf(new Hono().router) as Router<unknown>;
const add = Object.getOwnPropertyDescriptor(routers, "add")?.value as Router<unknown>["add"];
routers.add = function (this: Router<unknown>, method, path, handler) {
  registrations.set(this, [...(registrations.get(this) ?? []), { method, path }]);
  add.call(this, method, path, handler);
};
await import("../../worker/index?routes" as string);
routers.add = add;

/** Every `METHOD /path` of the root app, mounted sub-apps, middleware and catch-alls (`ALL`) included, each once. */
export const ROOT_ROUTES: readonly string[] = (() => {
  const root = [...registrations.values()].find((routes) => routes.some(({ path }) => path === "/api/health"));
  if (root === undefined) throw new Error("the Worker registered no routes");
  return [...new Set(root.map(({ method, path }) => `${method} ${path}`))].sort();
})();

/** Gates, header middleware and catch-alls of `worker/index.ts`; none of them is an operation. */
const ROOT_CATCH_ALLS = ["/*", "/.well-known/*", "/api/*", "/api/v1/*", "/files/*", "/mcp/*", "/p/*"].map((path) => `ALL ${path}`);
/** Better Auth serves its own paths below this one. */
const AUTH_ROUTES = ["GET /api/auth/*", "POST /api/auth/*"];

/** What is left is an operation, also a handler for every method (`ALL /mcp`). */
export const OPERATION_ROUTES: readonly string[] = ROOT_ROUTES.filter((route) => ![...ROOT_CATCH_ALLS, ...AUTH_ROUTES].includes(route));

export interface WorkerRequest {
  method?: string;
  headers?: Record<string, string>;
  /** Bytes and text are sent as they are, anything else as JSON. */
  body?: unknown;
  workerEnv?: typeof env;
  /** Another host than the app's own. */
  origin?: string;
}

/** Sends one request through the Worker entry and waits for its background work. */
export async function callWorker(path: string, options: WorkerRequest = {}): Promise<Response> {
  const { method = "GET", headers, body, workerEnv = env, origin = AUTH_ORIGIN } = options;
  const raw = body === undefined || body instanceof Uint8Array || typeof body === "string";
  const request = new Request(`${origin}${path}`, { method, headers, body: raw ? (body as BodyInit | undefined) : JSON.stringify(body) });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/** Every row of every table and every stored file, so a write to any column or to R2 shows. */
export async function everyRow(): Promise<Record<string, unknown[]>> {
  const { results: tables } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name",
  ).all<{ name: string }>();
  if (!tables.some(({ name }) => name === "audit_event")) throw new Error("no tables to compare");
  const { objects, truncated } = await env.FILES.list();
  if (truncated) throw new Error("more files than one listing holds");
  const rows = await env.DB.batch(tables.map(({ name }) => env.DB.prepare(`SELECT * FROM "${name}" ORDER BY rowid`)));
  return {
    ...Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]?.results ?? []])),
    "R2 objects": objects.map(({ key, etag }) => ({ key, etag })),
  };
}

// --- GitHub ---------------------------------------------------------------

export interface GithubPull {
  repo: string;
  /** Text that names the task; GitHub's `pull_request.body`. */
  body: string;
  number?: number;
  title?: string;
  branch?: string;
  sha?: string;
  /** Path after `https://github.com/<repo>/`. */
  page?: string;
  sender?: string;
  author?: string;
  association?: string;
  merged?: boolean;
}

export function githubPullPayload(pull: GithubPull): Record<string, unknown> {
  const { repo, number = 7, sha = "1".repeat(40), merged = false } = pull;
  const repository = { id: 4_501, full_name: repo, private: true };
  return {
    action: merged ? "closed" : "opened",
    number,
    pull_request: {
      id: 1_000 + number,
      number,
      html_url: `https://github.com/${repo}/${pull.page ?? `pull/${number}`}`,
      state: merged ? "closed" : "open",
      merged,
      title: pull.title ?? "Add the synthetic page",
      body: pull.body,
      author_association: pull.association ?? "MEMBER",
      updated_at: "2026-12-20T10:00:00Z",
      user: { login: pull.author ?? "octo-author", email: "author@example.test" },
      head: { ref: pull.branch ?? "feature/page", sha, repo: repository },
      base: { ref: "main", sha: "0".repeat(40), repo: repository },
    },
    repository,
    sender: { login: pull.sender ?? "octo-dev" },
  };
}

export interface GithubCheck {
  repo: string;
  /** Head branch; it names the task. */
  branch: string;
  id?: number;
  name?: string;
  sha?: string;
  page?: string;
  sender?: string;
  outputTitle?: string;
}

export function githubCheckPayload(check: GithubCheck): Record<string, unknown> {
  const { repo, id = 555_000_111, sha = "1".repeat(40) } = check;
  return {
    action: "completed",
    check_run: {
      id,
      name: check.name ?? "unit tests",
      head_sha: sha,
      status: "completed",
      conclusion: "success",
      started_at: "2026-12-20T10:00:00Z",
      completed_at: "2026-12-20T11:00:00Z",
      html_url: `https://github.com/${repo}/runs/${id}`,
      details_url: `https://github.com/${repo}/${check.page ?? `actions/runs/1/job/${id}`}`,
      output: { title: check.outputTitle ?? null },
      pull_requests: [],
      check_suite: { id: 77, head_branch: check.branch, head_sha: sha, pull_requests: [] },
    },
    repository: { id: 4_501, full_name: repo, private: true },
    sender: { login: check.sender ?? "github-actions[bot]" },
  };
}

/** `X-Hub-Signature-256` of `body` for the secret of `mappingId`. */
export async function githubSignature(mappingId: string, body: string): Promise<string> {
  const secret = await deriveWebhookSecret(env.GITHUB_WEBHOOK_MASTER_SECRET, mappingId);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `sha256=${[...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** A signed delivery; `headers` replaces, adds or (`null`) removes one in any case, `workerEnv` replaces the bindings. */
export async function deliverGithub(
  mappingId: string,
  event: string,
  payload: unknown,
  options: { headers?: Record<string, string | null>; workerEnv?: typeof env } = {},
): Promise<Response> {
  const body = JSON.stringify(payload);
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-GitHub-Event": event,
    "X-GitHub-Delivery": crypto.randomUUID(),
    "X-Hub-Signature-256": await githubSignature(mappingId, body),
  });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  return callWorker(`/api/webhooks/github/${mappingId}`, {
    method: "POST",
    body,
    workerEnv: options.workerEnv,
    headers: Object.fromEntries(headers),
  });
}

// --- MCP --------------------------------------------------------------------

const MCP_REVISION = "2026-07-28";

/** Headers and body of one raw MCP request; `name` is the tool of a `tools/call`. */
export function mcpMessage(method: string, params: Record<string, unknown> = {}): Required<Pick<WorkerRequest, "headers" | "body">> {
  return {
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_REVISION,
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
    },
    body: {
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MCP_REVISION,
          "io.modelcontextprotocol/clientInfo": { name: "raw", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    },
  };
}

export function mcpCall(token: string, name: string, args: Record<string, unknown> = {}, extra: Record<string, string> = {}): Promise<Response> {
  const { headers, body } = mcpMessage("tools/call", { name, arguments: args });
  return callWorker("/mcp", { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}`, ...extra }, body });
}
