import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MCP_TOOLS } from "../../src/lib/mcp/server";
import { AUTH_ORIGIN } from "../helpers/auth-fixtures";
import { REVISION, closing, dotteam, host, parityToken, stopHost, type Failure, type Finished, type Json } from "../helpers/cli-parity";
import { COORD_PROJECTS } from "../helpers/coordination-fixture";
import { resetIntegrationTables } from "../helpers/db-integrations-reset";
import { setupIsolationFixture, type IsolationFixture } from "../helpers/isolation-fixture";

// TASK-127 (AC-INT-01, AC-INT-08, AC-INT-09): what `dotteam mcp serve --stdio`
// writes, line by line, and what the official client negotiates with `/mcp`.
// `host()` fails when a token is in any stdout, stderr, command line or error.

let fixture: IsolationFixture;
let token: string;

beforeAll(async () => {
  await resetIntegrationTables();
  fixture = await setupIsolationFixture();
  ({ token } = await parityToken(fixture.owner));
}, 60_000);

afterAll(() => stopHost());

const SERVE = ["mcp", "serve", "--stdio"];

function rpc(id: number, method: string, params: Json = {}): string {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": REVISION,
    "io.modelcontextprotocol/clientInfo": { name: "raw", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  return JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta } });
}

const callTool = (id: number, name: string, args: Json = {}) => rpc(id, "tools/call", { name, arguments: args });

interface Message {
  jsonrpc: string;
  id: number | null;
  result?: Json;
  error?: { code: number; message: string; data?: Json };
}

/** The result of a tool that worked; a JSON-RPC error is none. */
function expectWorked(answer: { result?: Json; error?: unknown } | undefined, label: string): void {
  expect(answer?.error, label).toBeUndefined();
  expect(answer?.result, label).toEqual(expect.objectContaining({ structuredContent: expect.objectContaining({ ok: true }) }));
  expect(answer?.result?.isError ?? false, label).toBe(false);
}

/** Each line of stdout must be one JSON-RPC answer and nothing else. */
function messages(stdout: string): Message[] {
  expect(stdout === "" || stdout.endsWith("\n")).toBe(true);
  return stdout
    .split("\n")
    .slice(0, -1)
    .map((line) => {
      // No carriage return or padding around it.
      expect([line.at(0), line.at(-1)]).toEqual(["{", "}"]);
      const message = JSON.parse(line) as Message;
      expect(message).toHaveProperty("id");
      expect(message.jsonrpc).toBe("2.0");
      expect("result" in message).not.toBe("error" in message);
      return message;
    });
}

interface Session {
  commandLine: string | null;
  ask: (...lines: string[]) => Promise<Message[]>;
}

/** Serves while `use` runs, then ends the process, whatever happened, and returns all that it wrote. */
async function serving(withToken: string, use: (session: Session) => Promise<void>, processEnv: Record<string, string> = {}): Promise<Finished> {
  const { id, commandLine } = await host<{ id: string; commandLine: string | null }>("open", { args: SERVE, token: withToken, env: processEnv });
  let finished: Finished | undefined;
  const session: Session = {
    commandLine,
    ask: async (...lines) => {
      const reply = await host<{ lines: string[] }>("ask", { id, lines, answers: lines.length });
      return messages(reply.lines.map((line) => `${line}\n`).join(""));
    },
  };
  await closing(
    () => use(session),
    async () => {
      finished = await host<Finished>("close", { id });
    },
  );
  return finished as unknown as Finished;
}

describe("stdout of mcp serve --stdio", () => {
  it("holds one JSON-RPC answer per request and nothing else, whatever the request", async () => {
    const { code, stdout, stderr } = await serving(token, async (session) => {
      if (session.commandLine !== null) {
        expect(session.commandLine.split("\0").slice(2)).toEqual([...SERVE, ""]);
      }
      const answers = await session.ask(
        rpc(1, "server/discover"),
        rpc(2, "tools/list"),
        callTool(3, "get_workspace_context"),
        callTool(4, "create_task", { projectId: COORD_PROJECTS.shared, title: "Line\nbreak \u2028 ünï", idempotencyKey: "stdio-1" }),
        callTool(5, "create_task", { projectId: COORD_PROJECTS.shared }),
        callTool(6, "no_such_tool"),
        rpc(7, "no/such/method"),
        "{ broken",
      );
      const byId = new Map(answers.map((answer) => [answer.id, answer]));
      expect([...byId.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, null]);
      expect((byId.get(2)?.result?.tools as unknown[]).length).toBe(MCP_TOOLS.length);
      expect(byId.get(1)?.result).toMatchObject({ supportedVersions: [REVISION] });
      for (const id of [3, 4]) expectWorked(byId.get(id), String(id));
      for (const id of [5, 6]) expect(byId.get(id)?.result?.isError, String(id)).toBe(true);
      expect(byId.get(7)?.error?.code).toBe(-32601);
      expect(byId.get(null)?.error?.code).toBe(-32700);
    });
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(messages(stdout)).toHaveLength(8);
  });

  it("stays pure when the login fails", async () => {
    const revoked = await parityToken(fixture.owner);
    const { code, stdout } = await serving(revoked.token, async (session) => {
      expect((await session.ask(rpc(1, "tools/list")))[0]?.result).toBeDefined();
      await env.DB.prepare(
        `UPDATE personal_access_token SET status = 'revoked', revoked_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
           revoked_by_user_id = user_id, revoke_reason = 'Synthetic', version = version + 1 WHERE id = ?`,
      )
        .bind(revoked.id)
        .run();
      expect(await session.ask(rpc(2, "tools/list"))).toMatchObject([
        { id: 2, error: { code: -32603, data: { error: "AUTH_REQUIRED", status: 401 } } },
      ]);
    });
    expect(code).toBe(0);
    expect(messages(stdout)).toHaveLength(2);

    // A value that is no token at all never starts a session.
    for (const invalid of ["", "not-a-token", `${token}x`]) {
      expect(await dotteam(invalid, SERVE)).toMatchObject({ code: 3, stdout: "" });
    }
  });

  it("stays pure when the connection is lost, and the open session works again afterwards", async () => {
    const { code, stdout, stderr } = await serving(token, async (session) => {
      expect((await session.ask(rpc(1, "tools/list")))[0]?.result).toBeDefined();
      await host("cut", { on: true });
      const lost = await closing(
        () => session.ask(rpc(2, "tools/list"), callTool(3, "get_workspace_context")),
        () => host("cut", { on: false }),
      );
      expect(lost.map(({ id }) => id).sort()).toEqual([2, 3]);
      for (const { error } of lost) expect(error).toEqual({ code: -32603, message: expect.stringMatching(/^Cannot reach dotteam/) });
      expect((await session.ask(rpc(4, "tools/list")))[0]?.result).toBeDefined();
    });
    expect(code).toBe(0);
    expect(messages(stdout)).toHaveLength(4);
    expect(stderr).toMatch(/^(?:dotteam: Cannot reach dotteam[^\n]*\n){2}$/);
  });

  const DEBUG = { DEBUG: "*", NODE_DEBUG: "http,https,http2,net,tls,stream,timer,module,fetch,undici,websocket" };

  it("stays pure with every debug switch of Node on", async () => {
    const ask = async (session: Session) => expectWorked((await session.ask(callTool(1, "get_workspace_context")))[0], "debug");
    const { code, stdout, stderr } = await serving(token, ask, DEBUG);
    expect(code).toBe(0);
    expect(messages(stdout)).toHaveLength(1);
    // The switches did something, and `host()` found no token in it.
    expect(stderr).toMatch(/UNDICI|FETCH|NET/);

    const command = await dotteam(token, ["whoami", "--json"], DEBUG);
    expect(command.code).toBe(0);
    expect(JSON.parse(command.stdout)).toMatchObject({ ok: true, user: { id: fixture.owner.userId } });
    expect(command.stderr).not.toBe("");
  });

  it("stays empty for a flag that does not exist", async () => {
    for (const flag of ["--debug", "--verbose"]) {
      const { code, stdout, stderr } = await dotteam(token, [...SERVE, flag]);
      expect({ code, stdout }).toEqual({ code: 2, stdout: "" });
      expect(stderr).toMatch(/^dotteam: An option is unknown/);
    }
  });
});

interface Exchange {
  method: string;
  path: string;
  protocolVersion: string | null;
  request: string;
  status: number;
  response: string;
}

interface Opened {
  id?: string;
  revision?: string;
  server?: Json;
  error?: Failure;
}

describe("the client matrix", () => {
  const observed: Json[] = [];

  /** Runs one row and keeps what was seen, on the wire and by the client. */
  async function row(client: string, over: string, mode: unknown, run: () => Promise<Json>): Promise<{ seen: Json; wire: Exchange[]; methods: string[] }> {
    await host("exchanges");
    const seen = await run();
    const wire = await host<Exchange[]>("exchanges");
    expect(wire.length).toBeGreaterThan(0);
    for (const { method, path } of wire) expect(`${method} ${path}`).toBe("POST /mcp");
    const requests = wire.map(({ request }) => JSON.parse(request) as { method: string; params?: { protocolVersion?: string } });
    const methods = requests.map(({ method }) => method);
    observed.push({
      client,
      over,
      mode,
      ...seen,
      wire: wire.map(({ protocolVersion, status, response }, at) => ({
        method: methods[at],
        protocolVersion,
        requested: requests[at]?.params?.protocolVersion,
        status,
        supportedVersions: (JSON.parse(response) as Message).result?.supportedVersions,
      })),
    });
    return { seen, wire, methods };
  }

  /** What every row that passes has on the wire. */
  function expectNegotiated({ wire, methods }: { wire: Exchange[]; methods: string[] }): void {
    expect(methods).toEqual(["server/discover", "tools/list", "tools/call"]);
    for (const { protocolVersion, status } of wire) expect({ protocolVersion, status }).toEqual({ protocolVersion: REVISION, status: 200 });
    expect(JSON.parse(wire[0]?.response ?? "")).toMatchObject({ result: { supportedVersions: [REVISION] } });
  }

  const viaClient = (over: "http" | "stdio", mode: unknown) =>
    row("@modelcontextprotocol/client", over, mode ?? "client default", async () => {
      const opened = await host<Opened>("connect", { over, token, mode });
      const { id, revision = null, server = null, error = null } = opened;
      if (id === undefined) return { revision, server, error, tools: null };
      const tools = await closing(
        async () => {
          const listed = await host<string[]>("tools", { id });
          expectWorked(await host<{ result?: Json; error?: Failure }>("call", { id, name: "get_workspace_context", args: {} }), over);
          return listed.length;
        },
        async () => expect(await host("disconnect", { id })).toEqual({ errors: [], stderr: "", stillRuns: false }),
      );
      return { revision, server, error, tools };
    });

  it.each([
    ["http", { pin: REVISION }],
    ["http", "auto"],
    ["stdio", { pin: REVISION }],
    ["stdio", "auto"],
  ] as const)("negotiates 2026-07-28 over %s with %j", async (over, mode) => {
    const ran = await viaClient(over, mode);
    expect(ran.seen).toMatchObject({ revision: REVISION, server: { name: "dotteam" }, error: null, tools: MCP_TOOLS.length });
    expectNegotiated(ran);
  });

  // The client's own default is still the handshake of 2025, which `/mcp` refuses.
  it.each(["http", "stdio"] as const)("refuses the client's own default over %s", async (over) => {
    const { seen, wire, methods } = await viaClient(over, undefined);
    const refused = { code: -32022, data: { supported: [REVISION], requested: "2025-11-25" } };
    expect(seen).toMatchObject({ revision: null, tools: null });
    const error = seen.error as Failure;
    if (over === "stdio") {
      expect(error).toMatchObject(refused);
    } else {
      const { status, text } = error.data as { status: number; text: string };
      expect(status).toBe(400);
      expect(JSON.parse(text)).toMatchObject({ error: refused });
    }
    expect(methods).toEqual(["initialize"]);
    expect(wire[0]?.status).toBe(400);
    expect(JSON.parse(wire[0]?.request ?? "")).toMatchObject({ params: { protocolVersion: "2025-11-25" } });
    expect(JSON.parse(wire[0]?.response ?? "")).toMatchObject({ error: refused });
  });

  it("negotiates 2026-07-28 with raw JSON-RPC lines", async () => {
    const ran = await row("raw JSON-RPC lines", "stdio", `_meta ${REVISION}`, async () => {
      const seen: Json = {};
      await serving(token, async (session) => {
        const [discovered] = await session.ask(rpc(1, "server/discover"));
        expect(discovered?.result).toMatchObject({ supportedVersions: [REVISION] });
        const [listed] = await session.ask(rpc(2, "tools/list"));
        expectWorked((await session.ask(callTool(3, "get_workspace_context")))[0], "raw");
        seen.revision = REVISION;
        seen.error = discovered?.error ?? null;
        seen.tools = (listed?.result?.tools as unknown[]).length;
      });
      return seen;
    });
    expect(ran.seen.tools).toBe(MCP_TOOLS.length);
    expectNegotiated(ran);
  });

  it("is kept with the versions that ran", async () => {
    expect(observed).toHaveLength(7);
    const versions = await host("versions");
    // The pins of `DEC-032` (9) and `B05-L1-01`.
    expect(versions).toMatchObject({ client: "2.6.0", server: "2.6.0", core: "2.6.0", workerd: expect.stringMatching(/^1\.\d+\.\d+$/) });
    await host("evidence", { versions, observed });
  });
});

// Last, because it ends the Node side that the tests above use.
it("ends what a test left open, and starts afresh afterwards", async () => {
  // Both wait for an answer that never comes: a command, and a client in its handshake.
  await host("gate", { size: 99 });
  const command = dotteam(token, ["whoami"]);
  const client = host<Opened>("connect", { over: "stdio", token, mode: { pin: REVISION } });
  const { id } = await host<{ id: string }>("open", { args: SERVE, token });
  await host("held", { count: 2 });
  expect(await host("stop")).toEqual({ left: 3 });
  expect((await command).code).toBeNull();
  expect((await client).error).toBeDefined();
  // The new Node side knows none of them, and neither its door nor its port is the old one.
  const response = await env.CLI_HOST.fetch(`${AUTH_ORIGIN}/close`, { method: "POST", body: JSON.stringify({ id }) }).catch(() => null);
  expect(response?.ok ?? false).toBe(false);
  expect((await dotteam(token, ["whoami"])).code).toBe(0);
});
