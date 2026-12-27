import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Client } from "@modelcontextprotocol/client";
import type { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// Node side of the TASK-127 parity tests. Integration tests run inside
// workerd, which cannot start a process, so vitest.config.ts binds this
// function as `CLI_HOST`: the tests call it like a service (cli-parity.ts), and
// it starts the real `dotteam` binary and the official MCP client in Node.
//
// They reach the Worker over real HTTP on a free loopback port that forwards
// each request to the workerd instance that asked, as the edge would: same
// Worker, same D1 as the test. So there is no second state to seed, no fixed
// port and no build. Nothing runs until the first call. A child ends with its
// stdin, after `CHILD_LIMIT_MS` at the latest, and on `stop`.

const CLI = fileURLToPath(new URL("../../../../packages/cli/bin/dotteam.mjs", import.meta.url));
const MODULES = new URL("../../node_modules/", import.meta.url);
const EVIDENCE = fileURLToPath(new URL("../../../../docs/evidence/task-127/", import.meta.url));
const CHILD_LIMIT_MS = 90_000;
const HOP_HEADERS = ["host", "connection", "keep-alive", "transfer-encoding", "content-length", "accept-encoding"];

/** The part of Miniflare this needs: a request to the Worker of the calling test file. */
interface WorkerUnderTest {
  dispatchFetch(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: Buffer; redirect: "manual" },
  ): Promise<{ status: number; headers: Iterable<[string, string]>; arrayBuffer(): Promise<ArrayBuffer> }>;
}

interface Program {
  args: string[];
  token: string;
  /** Added to the two settings of the CLI, which otherwise starts with an empty environment. */
  env?: Record<string, string>;
}

interface Running {
  child: ChildProcessWithoutNullStreams;
  stdout: string;
  stderr: string;
  code: Promise<number | null>;
}

interface McpSession {
  client: Client;
  transport: { close(): Promise<void> };
  stdio: StdioClientTransport | null;
  /** What the client reports beside its answers, such as a line that is no JSON-RPC. */
  errors: string[];
  stderr: string;
}

interface Exchange {
  method: string;
  path: string;
  protocolVersion: string | null;
  request: string;
  status: number;
  response: string;
}

function described(error: unknown): object {
  const { name, message, code, data } = error as { name: string; message: string; code?: unknown; data?: unknown };
  return { name, message, code, data };
}

/** The arguments of a process as the system shows them; `null` where there is no `/proc`. */
function commandLineOf(pid: number | undefined): string | null {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Waits a moment for a process that was told to end, and tells whether it still runs. */
async function stillRuns(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 100 && isAlive(pid); tries += 1) await delay(20);
  return isAlive(pid);
}

const lineCount = (text: string) => text.split("\n").length - 1;

function installed(name: string): string {
  return (JSON.parse(readFileSync(new URL(`${name}/package.json`, MODULES), "utf8")) as { version: string }).version;
}

/** The `workerd` that the test plugin itself loads, found the way Node finds it. */
function workerdVersion(): string {
  const plugin = createRequire(realpathSync(new URL("@cloudflare/vitest-plugin/package.json", MODULES)));
  const { version } = createRequire(plugin.resolve("miniflare"))("workerd/package.json") as { version: string };
  return version;
}

class CliHost {
  readonly #worker: WorkerUnderTest;
  readonly #workerOrigin: string;
  readonly #server = createServer((request, response) => {
    this.#forward(request, response).catch(() => response.destroy());
  });
  readonly #running = new Map<string, Running>();
  readonly #sessions = new Map<string, McpSession>();
  #exchanges: Exchange[] = [];
  #isCut = false;
  #gate: { size: number; waiting: (() => void)[] } | null = null;
  /** Tells of each arrival at the gate. */
  readonly #door = new EventEmitter();
  #origin: Promise<string> | null = null;

  constructor(worker: WorkerUnderTest, workerOrigin: string) {
    this.#worker = worker;
    this.#workerOrigin = workerOrigin;
  }

  #listen(): Promise<string> {
    this.#origin ??= (async () => {
      this.#server.listen(0, "127.0.0.1");
      await once(this.#server, "listening");
      return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    })();
    return this.#origin;
  }

  async #forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (this.#isCut) {
      request.socket.destroy();
      return;
    }
    await this.#pass();
    const { method = "GET", url = "/" } = request;
    const headers = Object.entries(request.headers).filter(([name]) => !HOP_HEADERS.includes(name)) as [string, string][];
    const answer = await this.#worker.dispatchFetch(`${this.#workerOrigin}${url}`, {
      method,
      headers: Object.fromEntries(headers),
      ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }),
      redirect: "manual",
    });
    const body = Buffer.from(await answer.arrayBuffer());
    this.#exchanges.push({
      method,
      path: url,
      protocolVersion: request.headers["mcp-protocol-version"]?.toString() ?? null,
      request: Buffer.concat(chunks).toString("utf8"),
      status: answer.status,
      response: body.toString("utf8"),
    });
    const kept = [...answer.headers].filter(([name]) => !HOP_HEADERS.includes(name.toLowerCase()));
    response.writeHead(answer.status, Object.fromEntries(kept)).end(body);
  }

  /** With a gate, holds each request until all `size` of them have arrived, then lets them go together. */
  async #pass(): Promise<void> {
    const gate = this.#gate;
    if (gate === null) return;
    await new Promise<void>((resolve) => {
      gate.waiting.push(resolve);
      this.#door.emit("arrival");
      if (gate.waiting.length === gate.size) {
        this.#gate = null;
        for (const release of gate.waiting) release();
      }
    });
  }

  async #environment({ token, env = {} }: Pick<Program, "token" | "env">): Promise<Record<string, string>> {
    return { ...env, DOTTEAM_API_URL: await this.#listen(), DOTTEAM_TOKEN: token };
  }

  /** Starts `dotteam`; it counts as left open until its id is deleted. */
  async #start(program: Program): Promise<{ id: string; running: Running }> {
    const child = spawn(process.execPath, [CLI, ...program.args], {
      env: await this.#environment(program),
      timeout: CHILD_LIMIT_MS,
      killSignal: "SIGKILL",
    });
    const running: Running = {
      child,
      stdout: "",
      stderr: "",
      code: once(child, "close").then(([code]) => code as number | null),
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => (running.stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (running.stderr += text));
    // A process that already ended cannot take more input; its exit code tells.
    child.stdin.on("error", () => undefined);
    const id = randomUUID();
    this.#running.set(id, running);
    return { id, running };
  }

  #get(id: string): Running {
    const running = this.#running.get(id);
    if (running === undefined) throw new Error("no such process");
    return running;
  }

  #session(id: string): McpSession {
    const session = this.#sessions.get(id);
    if (session === undefined) throw new Error("no such session");
    return session;
  }

  readonly operations = {
    /** Runs one command to its end; its stdin stays open, so waiting for input shows as a timeout. */
    run: async (program: Program) => {
      const { id, running } = await this.#start(program);
      const code = await running.code;
      this.#running.delete(id);
      return { code, stdout: running.stdout, stderr: running.stderr };
    },

    open: async (program: Program) => {
      const { id, running } = await this.#start(program);
      return { id, commandLine: commandLineOf(running.child.pid) };
    },

    /** Writes `lines` and returns the next `answers` lines of stdout, fewer when the process ends first. */
    ask: async ({ id, lines, answers }: { id: string; lines: string[]; answers: number }) => {
      const running = this.#get(id);
      const before = lineCount(running.stdout);
      running.child.stdin.write(lines.map((line) => `${line}\n`).join(""));
      let ended = false;
      const end = running.code.then(() => {
        ended = true;
      });
      while (lineCount(running.stdout) < before + answers && !ended) {
        await Promise.race([once(running.child.stdout, "data"), end]);
      }
      return { lines: running.stdout.split("\n").slice(before, -1) };
    },

    /** Ends stdin, as a client does that is done, and returns everything the process wrote. */
    close: async ({ id }: { id: string }) => {
      const running = this.#get(id);
      running.child.stdin.end();
      const code = await running.code;
      this.#running.delete(id);
      return { code, stdout: running.stdout, stderr: running.stderr };
    },

    /** Connects the official client, over Streamable HTTP or through `dotteam mcp serve --stdio`. */
    connect: async ({ over, mode, ...program }: Omit<Program, "args"> & { over: "http" | "stdio"; mode: unknown }) => {
      const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
      const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio");
      const env = await this.#environment(program);
      const client = new Client(
        { name: "dotteam-parity", version: "1.0.0" },
        mode === undefined ? {} : { versionNegotiation: { mode: mode as "auto" } },
      );
      const stdio =
        over === "stdio"
          ? new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "serve", "--stdio"], env, stderr: "pipe" })
          : null;
      const transport =
        stdio ??
        new StreamableHTTPClientTransport(new URL("/mcp", env.DOTTEAM_API_URL), {
          requestInit: { headers: { Authorization: `Bearer ${program.token}` } },
        });
      const session: McpSession = { client, transport, stdio, errors: [], stderr: "" };
      client.onerror = (error) => session.errors.push(error.message);
      stdio?.stderr?.on("data", (chunk: Buffer) => (session.stderr += chunk.toString("utf8")));
      // Before the handshake, so `stop` also ends a client that hangs in it.
      const id = randomUUID();
      this.#sessions.set(id, session);
      try {
        await client.connect(transport);
      } catch (error) {
        await transport.close();
        this.#sessions.delete(id);
        return { error: described(error) };
      }
      return { id, revision: client.getNegotiatedProtocolVersion(), server: client.getServerVersion() };
    },

    tools: async ({ id }: { id: string }) => (await this.#session(id).client.listTools()).tools.map(({ name }) => name),

    call: async ({ id, name, args }: { id: string; name: string; args: Record<string, unknown> }) => {
      try {
        return { result: await this.#session(id).client.callTool({ name, arguments: args }) };
      } catch (error) {
        return { error: described(error) };
      }
    },

    disconnect: async ({ id }: { id: string }) => {
      const { client, stdio, errors, stderr } = this.#session(id);
      const pid = stdio?.pid ?? null;
      await client.close();
      this.#sessions.delete(id);
      return { errors, stderr, stillRuns: pid !== null && (await stillRuns(pid)) };
    },

    /** Drops every connection until it is called with `false`. */
    cut: ({ on }: { on: boolean }) => {
      this.#isCut = on;
      return {};
    },

    gate: ({ size }: { size: number }) => {
      this.#gate = { size, waiting: [] };
      return {};
    },

    /** Returns once `count` requests are held at the gate, which must be larger. */
    held: async ({ count }: { count: number }) => {
      while ((this.#gate?.waiting.length ?? 0) < count) await once(this.#door, "arrival");
      return {};
    },

    /** Waits at the gate like a request, for a caller in the test file itself. */
    arrive: async () => {
      await this.#pass();
      return {};
    },

    /** What went over HTTP since the last call. */
    exchanges: () => {
      const seen = this.#exchanges;
      this.#exchanges = [];
      return seen;
    },

    versions: () => ({
      node: process.versions.node,
      client: installed("@modelcontextprotocol/client"),
      server: installed("@modelcontextprotocol/server"),
      core: installed("@modelcontextprotocol/core"),
      workerd: workerdVersion(),
      vitestPlugin: installed("@cloudflare/vitest-plugin"),
    }),

    /** Keeps the observations behind `mcp-client-matrix.md`, only when a person asks for new evidence. */
    evidence: (observed: object) => {
      if (process.env.DOTTEAM_PARITY_EVIDENCE === "1") {
        mkdirSync(EVIDENCE, { recursive: true });
        writeFileSync(`${EVIDENCE}observed.json`, `${JSON.stringify(observed, null, 2)}\n`);
      }
      return {};
    },

    /** Ends everything, whatever fails on the way; the answer counts what a test left open. A later call starts afresh. */
    stop: async () => {
      const left = this.#running.size + this.#sessions.size;
      hosts.delete(this.#worker);
      for (const { child } of this.#running.values()) child.kill("SIGKILL");
      await Promise.allSettled([...this.#running.values()].map(({ code }) => code));
      await Promise.allSettled([...this.#sessions.values()].map(({ transport }) => transport.close()));
      this.#running.clear();
      this.#sessions.clear();
      this.#server.closeAllConnections();
      this.#server.close();
      return { left };
    },
  };
}

const hosts = new WeakMap<object, CliHost>();

/** The `CLI_HOST` service: `POST <Worker origin>/<operation>` with JSON in and out. */
export async function cliHost(request: { url: string; json(): Promise<unknown> }, worker: WorkerUnderTest) {
  const { origin, pathname } = new URL(request.url);
  let host = hosts.get(worker);
  if (host === undefined) {
    host = new CliHost(worker, origin);
    hosts.set(worker, host);
  }
  const operation = host.operations[pathname.slice(1) as keyof typeof host.operations] as (input: unknown) => unknown;
  return Response.json(await operation(await request.json()));
}
