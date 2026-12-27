import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createPersonalAccessTokenResponseSchema,
  type PatScope,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, type APIRequestContext } from "@playwright/test";
import { E2E_ORIGIN } from "../../playwright.config";
import { E2E_STATE_PATH } from "./helpers/e2e-instance";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, userIdOf, type Persona } from "./helpers/session-personas";
import {
  addTeamMember,
  commandHeaders,
  createProject,
  createTeam,
  directoryRow,
  shortId,
  type FixtureProject,
} from "./member-admin-fixture";

// TASK-133 `integrations-loop-exit-*` fixture: the cast of the Batch 05 exit
// scenario and its three real transports beside the browser: the `dotteam`
// binary, the official MCP client (through `dotteam mcp serve --stdio` and
// straight to `/mcp`) and a signed GitHub delivery. All of them reach the
// served Worker over HTTP. Tokens and the webhook secret live in variables
// only: a check on them compares booleans, so no failure message prints one.

const execFileAsync = promisify(execFile);
const WEB_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER_BIN = path.join(WEB_ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const CLI_BIN = fileURLToPath(new URL("../../../../packages/cli/bin/dotteam.mjs", import.meta.url));
const CLI_LIMIT_MS = 60_000;
export const MCP_REVISION = "2026-07-28";

export interface IntegrationsLoopCast {
  owner: APIRequestContext;
  director: APIRequestContext;
  staff: APIRequestContext;
  directorPersona: Persona;
  /** Assignee of the task; the token of the story acts as this member. */
  staffPersona: Persona;
  /** Holds a live token until the suspension. */
  leaverPersona: Persona;
  staffId: string;
  directorId: string;
  leaverId: string;
  project: FixtureProject;
  /** A project of another team: the Director must not see it. */
  hiddenProject: FixtureProject;
  dispose(): Promise<void>;
}

/** Two fresh teams; the Director, the assignee and the leaver are in the first one only. */
export async function createIntegrationsLoopCast(): Promise<IntegrationsLoopCast> {
  const directorPersona = await createInvitedMember("director");
  const staffPersona = await createInvitedMember("staff");
  const leaverPersona = await createInvitedMember("staff");
  const owner = await openPersonaApi(OWNER_PERSONA);
  const director = await openPersonaApi(directorPersona);
  const staff = await openPersonaApi(staffPersona);
  const run = shortId();
  let team = await createTeam(owner, `Launch team ${run}`);
  const ids: string[] = [];
  for (const { email } of [directorPersona, staffPersona, leaverPersona]) {
    const { id } = await directoryRow(owner, email);
    team = await addTeamMember(owner, team, id);
    ids.push(id);
  }
  const [directorId, staffId, leaverId] = ids as [string, string, string];
  const hiddenTeam = await createTeam(owner, `Finance team ${run}`);
  return {
    owner,
    director,
    staff,
    directorPersona,
    staffPersona,
    leaverPersona,
    directorId,
    staffId,
    leaverId,
    project: await createProject(owner, { name: `Launch site ${run}`, teamIds: [team.id], ownerUserId: directorId }),
    hiddenProject: await createProject(owner, {
      name: `Billing rework ${run}`,
      teamIds: [hiddenTeam.id],
      ownerUserId: await userIdOf(owner),
    }),
    dispose: async () => {
      await Promise.all([owner.dispose(), director.dispose(), staff.dispose()]);
    },
  };
}

/** A token the owner creates through the API, for the members beside the main story. */
export async function createToken(
  owner: APIRequestContext,
  userId: string,
  label: string,
  scopes: readonly PatScope[],
): Promise<{ token: string; record: PersonalAccessToken }> {
  const response = await owner.post("/api/v1/integrations/tokens", {
    headers: commandHeaders(),
    data: { userId, label, scopes, transportScope: "both", expiresInDays: 30 },
  });
  expect(response.status(), `token ${label}`).toBe(201);
  const { token, personalAccessToken } = createPersonalAccessTokenResponseSchema.parse(await response.json());
  return { token, record: personalAccessToken };
}

// --- CLI -------------------------------------------------------------------

export interface Finished {
  code: number;
  stdout: string;
  stderr: string;
}

/** The whole environment of the CLI: nothing of the test run reaches it. */
const cliEnvironment = (token: string) => ({ DOTTEAM_API_URL: E2E_ORIGIN, DOTTEAM_TOKEN: token });

/** Runs `dotteam <args>` to its end. */
export function dotteam(token: string, ...args: string[]): Promise<Finished> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [CLI_BIN, ...args],
      { env: cliEnvironment(token), timeout: CLI_LIMIT_MS },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : error.code;
        if (typeof code === "number") resolve({ code, stdout, stderr });
        else reject(new Error(`dotteam ${args[0]} did not finish`));
      },
    );
  });
}

/** Requires success with nothing on stderr and returns the one JSON document of stdout. */
export function jsonOf<T>({ code, stdout, stderr }: Finished): T {
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
  return JSON.parse(stdout) as T;
}

// --- MCP -------------------------------------------------------------------

/** One member's two MCP connections, open until `close`. */
export interface McpPair {
  stdio: Client;
  http: Client;
  close(): Promise<void>;
}

async function connect(transport: StdioClientTransport | StreamableHTTPClientTransport): Promise<Client> {
  const client = new Client(
    { name: "integrations-loop", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: MCP_REVISION } } },
  );
  await client.connect(transport);
  return client;
}

export async function connectMcp(token: string): Promise<McpPair> {
  const stdio = await connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI_BIN, "mcp", "serve", "--stdio"],
      env: cliEnvironment(token),
      stderr: "ignore",
    }),
  );
  const http = await connect(
    new StreamableHTTPClientTransport(new URL("/mcp", E2E_ORIGIN), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return {
    stdio,
    http,
    close: async () => {
      await Promise.allSettled([stdio.close(), http.close()]);
    },
  };
}

/** The structured answer of one tool call and whether the tool refused. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ refused: boolean; body: Record<string, unknown> }> {
  const result = await client.callTool({ name, arguments: args });
  return { refused: result.isError === true, body: result.structuredContent as Record<string, unknown> };
}

// --- GitHub ----------------------------------------------------------------

export interface PullRequestDelivery {
  webhookUrl: string;
  repo: string;
  /** `X-GitHub-Delivery`; GitHub repeats it when it sends a delivery again. */
  deliveryId: string;
  taskId: string;
  number: number;
}

/** Sends one merged pull request naming the task, signed with `secret` as GitHub does. */
export async function deliverMergedPull(delivery: PullRequestDelivery, secret: string): Promise<{ status: number; body: unknown }> {
  const { webhookUrl, repo, deliveryId, taskId, number } = delivery;
  const body = JSON.stringify({
    action: "closed",
    number,
    repository: { id: 4242, full_name: repo },
    sender: { login: "synthetic-dev" },
    pull_request: {
      number,
      html_url: `https://github.com/${repo}/pull/${number}`,
      title: "Add the pricing page",
      body: `Task ${taskId}`,
      state: "closed",
      merged: true,
      author_association: "MEMBER",
      updated_at: "2026-12-26T02:00:00Z",
      head: { ref: "work/pricing-page", sha: "a".repeat(40) },
    },
  });
  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-GitHub-Event": "pull_request",
      "X-GitHub-Delivery": deliveryId,
      "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
  return { status: response.status, body: await response.json() };
}

/** A signature key that is not the mapping's. */
export const wrongSecret = () => randomUUID();

// --- Stored rows -----------------------------------------------------------

/** Every table a task command, a comment, a delivery or a token command writes. */
const WRITTEN_TABLES = [
  "task",
  "task_activity",
  "task_evidence",
  "task_evidence_provenance",
  "comment",
  "personal_access_token",
  "integration_receipt",
  "mutation_receipt",
  "audit_event",
  "outbox_event",
  "notification",
] as const;

/**
 * Row count of every written table and the version total of the versioned ones,
 * read from the local D1 file. Equal before and after means nothing was written:
 * each guarded write adds an audit event and a receipt.
 */
export async function storedRows(): Promise<Record<string, number>> {
  const columns = [
    ...WRITTEN_TABLES.map((table) => `(SELECT count(*) FROM "${table}") AS "${table}"`),
    `(SELECT sum(version) FROM "task") AS "taskVersions"`,
    `(SELECT sum(version) FROM "task_evidence") AS "evidenceVersions"`,
  ];
  const { stdout } = await execFileAsync(
    process.execPath,
    [WRANGLER_BIN, "d1", "execute", "DB", "--local", "--persist-to", path.join(WEB_ROOT, E2E_STATE_PATH), "--json"].concat(
      "--command",
      `SELECT ${columns.join(", ")}`,
    ),
    { cwd: WEB_ROOT },
  );
  const [answer] = JSON.parse(stdout.slice(stdout.indexOf("["))) as { results: Record<string, number>[] }[];
  const row = answer?.results[0];
  if (row === undefined) throw new Error("the local D1 gave no counts");
  return row;
}
