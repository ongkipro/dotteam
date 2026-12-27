import { addAbortSignal } from "node:stream";
import { apiErrorBodySchema } from "@dotteam/shared/contracts/common";
import { CliError, EXIT } from "./cli-error";
import { exchange, type Connection, type HttpAnswer } from "./connection";

// `dotteam mcp serve --stdio` (`B05-L1-09`, AC-INT-09): each JSON-RPC line from
// stdin is one authenticated POST to `/mcp`, and its answer is one line on
// stdout. Messages pass through as they are: the tools, scopes and protocol
// rules are the Worker's alone. The SDK's `serveStdio` is not used because it
// needs a local server that answers discovery itself, and it drops open
// requests when stdin ends.

const PROTOCOL_VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
/** The SDK's own stdio limit; `/mcp` refuses more than 1 MiB. */
const LINE_MAX_BYTES = 10 * 1024 * 1024;
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const INTERNAL_ERROR = -32603;

type RequestId = string | number;
type JsonObject = Record<string, unknown>;

export interface McpStreams {
  input: NodeJS.ReadStream;
  /** Writes protocol messages, one per line. */
  send: (line: string) => void;
  /** Writes diagnostics to stderr. */
  log: (message: string) => void;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Splits on `\n` only: U+2028, which `readline` also splits on, may stand inside a JSON string. */
async function* readLines(input: NodeJS.ReadStream): AsyncGenerator<string> {
  let chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input as AsyncIterable<Buffer>) {
    let rest = chunk;
    for (;;) {
      const end = rest.indexOf(10);
      const part = end === -1 ? rest : rest.subarray(0, end);
      chunks.push(part);
      size += part.length;
      if (size > LINE_MAX_BYTES) {
        throw new CliError(EXIT.usage, "A message on stdin is larger than 10 MiB.");
      }
      if (end === -1) {
        break;
      }
      yield Buffer.concat(chunks).toString("utf8");
      chunks = [];
      size = 0;
      rest = rest.subarray(end + 1);
    }
  }
  yield Buffer.concat(chunks).toString("utf8");
}

/** A header value; text a header cannot hold is sent in the protocol's Base64 form. */
function headerValue(value: string): string {
  const isPlain = /^[!-~](?:[ -~]*[!-~])?$/.test(value) && !value.startsWith("=?base64?");
  return isPlain ? value : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** The headers the HTTP transport copies from the message, so it can be routed unread. */
function protocolHeaders(method: string, params: unknown): Record<string, string> {
  const fields = isObject(params) ? params : {};
  const version = isObject(fields._meta) ? fields._meta[PROTOCOL_VERSION_KEY] : undefined;
  const name = [fields.name, fields.uri, fields.taskId].find((value) => typeof value === "string");
  return {
    Accept: "application/json, text/event-stream",
    ...(typeof version === "string" ? { "MCP-Protocol-Version": headerValue(version) } : {}),
    "Mcp-Method": headerValue(method),
    ...(name === undefined ? {} : { "Mcp-Name": headerValue(name) }),
  };
}

function errorLine(id: RequestId | null, code: number, message: string, data?: object): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

/** The one line that answers request `id`. */
function answerLine(id: RequestId, { status, json }: HttpAnswer): string {
  const message = json?.value;
  if (isObject(message) && message.jsonrpc === "2.0") {
    if (message.id === id && ("result" in message || "error" in message)) {
      // The server's own text; a line break in JSON is only ever between tokens.
      return (json?.text ?? "").replace(/[\r\n]+/g, " ");
    }
    if (isObject(message.error)) {
      return JSON.stringify({ ...message, id });
    }
  }
  // The token gate answers with the REST error envelope.
  const refusal = apiErrorBodySchema.safeParse(message);
  if (refusal.success) {
    const { error, message: text, requestId, reason } = refusal.data;
    return errorLine(id, INTERNAL_ERROR, text, { error, status, requestId, ...(reason === undefined ? {} : { reason }) });
  }
  return errorLine(id, INTERNAL_ERROR, `The answer of the server is not usable (HTTP ${status}).`);
}

/** Runs until stdin ends and every open request is answered; an interruption or unreadable input ends it with an error. */
export async function serveMcp(connection: Connection, { input, send, log }: McpStreams): Promise<void> {
  const open = new Map<RequestId, AbortController>();
  /** Aborted when stdin fails: no further message is answered. */
  const stopped = new AbortController();

  async function forward(line: string): Promise<void> {
    const message = parse(line);
    if (message === undefined) {
      send(errorLine(null, PARSE_ERROR, "Parse error"));
      return;
    }
    const id = isObject(message) ? message.id : undefined;
    const isRequestId = typeof id === "string" || typeof id === "number";
    if (!isObject(message) || typeof message.method !== "string" || (id !== undefined && !isRequestId)) {
      send(errorLine(isRequestId ? id : null, INVALID_REQUEST, "Invalid Request"));
      return;
    }
    const { method, params } = message;
    if (!isRequestId && method === "notifications/cancelled") {
      // Over HTTP a request is canceled by closing it; it then gets no answer.
      open.get((isObject(params) ? params.requestId : undefined) as RequestId)?.abort();
      return;
    }
    const canceled = new AbortController();
    if (isRequestId) {
      open.set(id, canceled);
    }
    const dropped = AbortSignal.any([canceled.signal, stopped.signal]);
    try {
      const answer = await exchange(
        connection,
        { method: "POST", path: "/mcp", headers: protocolHeaders(method, params), body: line },
        dropped,
      );
      if (dropped.aborted || connection.interrupted.aborted) {
        return; // The abort came between the answer and this line.
      }
      if (isRequestId) {
        send(answerLine(id, answer));
      } else if (answer.status >= 300) {
        log(`A notification was refused (HTTP ${answer.status}).`);
      }
    } catch (error) {
      if (dropped.aborted || connection.interrupted.aborted) {
        return;
      }
      const text = error instanceof CliError ? error.message : "The request could not be forwarded.";
      log(text);
      if (isRequestId) {
        send(errorLine(id, INTERNAL_ERROR, text));
      }
    } finally {
      if (isRequestId && open.get(id) === canceled) {
        open.delete(id);
      }
    }
  }

  const running = new Set<Promise<void>>();
  addAbortSignal(connection.interrupted, input);
  try {
    for await (const line of readLines(input)) {
      if (line.trim() !== "") {
        const task = forward(line).finally(() => running.delete(task));
        running.add(task);
      }
    }
  } catch (error) {
    stopped.abort();
    throw error;
  } finally {
    await Promise.all(running);
  }
  if (connection.interrupted.aborted) {
    // The signal came after stdin ended, so the open requests got no answer.
    throw new CliError(EXIT.transient, "Interrupted.");
  }
}
