import { randomUUID } from "node:crypto";
import { DRY_RUN_QUERY_PARAM, DRY_RUN_VALUE, dryRunResponseSchema } from "@dotteam/shared/contracts/integrations";
import { callApi } from "./api-client";
import { checkRequest, isWrite, parseCommandLine, type Invocation } from "./arguments";
import { CliError, EXIT } from "./cli-error";
import { dryRunView, type RestCommand } from "./commands";
import { readConnection, refuseTokenArguments, type Connection } from "./connection";
import { serveMcp } from "./mcp-proxy";
import { renderResult, safeLines } from "./output";

// `dotteam`: stdout carries only the result (or JSON-RPC for `mcp serve`),
// everything else goes to stderr, and nothing ever waits for typed input.

interface Io {
  out: (text: string) => void;
  log: (message: string) => void;
}

/** The URL path of a `METHOD /path/:param` route. */
function requestPath(route: string, path: Invocation["path"], query: Invocation["query"], dryRun: boolean): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      search.append(name, String(item));
    }
  }
  if (dryRun) {
    search.append(DRY_RUN_QUERY_PARAM, DRY_RUN_VALUE);
  }
  const pathname = route.slice(route.indexOf(" ") + 1).replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(path[name] ?? ""));
  return search.size === 0 ? pathname : `${pathname}?${search}`;
}

async function runRead(connection: Connection, command: RestCommand, { path, query, format }: Invocation, io: Io): Promise<void> {
  checkRequest(command, query);
  const request = { method: "GET", path: requestPath(command.route, path, query, false) };
  const answer = await callApi(connection, request, command.response);
  const result = command.select ? command.select(answer) : answer;
  io.out(renderResult(format, result, command.view(result)));
  const note = command.note?.(result);
  if (note) {
    io.log(note);
  }
}

async function runWrite(connection: Connection, command: RestCommand, invocation: Invocation, io: Io): Promise<void> {
  const { path, format, dryRun, idempotencyKey = randomUUID() } = invocation;
  const { currentVersion } = command;
  const body: Record<string, unknown> = { ...invocation.body, ...command.fixed };
  if (currentVersion !== undefined && body.expectedVersion === undefined) {
    // Everything else is checked first, so a wrong argument sends nothing.
    checkRequest(command, { ...body, expectedVersion: 1 });
    const request = { method: "GET", path: requestPath(currentVersion.route, path, {}, false) };
    body.expectedVersion = currentVersion.versionOf(await callApi(connection, request, currentVersion.response));
  }
  checkRequest(command, body);
  const request = {
    method: command.route.slice(0, command.route.indexOf(" ")),
    path: requestPath(command.route, path, {}, dryRun),
    headers: { "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  };
  if (dryRun) {
    const result = await callApi(connection, request, dryRunResponseSchema);
    io.out(renderResult(format, result, dryRunView(result)));
    return;
  }
  try {
    const result = await callApi(connection, request, command.response);
    io.out(renderResult(format, result, command.view(result)));
  } catch (error) {
    if (error instanceof CliError && error.outcomeUnknown) {
      // The version belongs to the request: with another one the key is refused.
      const version = body.expectedVersion === undefined ? "" : ` --expected-version ${String(body.expectedVersion)}`;
      throw new CliError(
        error.exitCode,
        `${error.message}\nThe change may have been saved. To retry it safely, repeat the command with${version} --idempotency-key ${idempotencyKey}`,
      );
    }
    throw error;
  }
}

async function run(args: readonly string[], env: NodeJS.ProcessEnv, io: Io, interrupted: AbortSignal): Promise<void> {
  refuseTokenArguments(args, env);
  const parsed = parseCommandLine(args);
  if ("help" in parsed) {
    io.out(parsed.help);
    return;
  }
  const { command, timeoutSeconds } = parsed;
  const connection = readConnection(env, timeoutSeconds, interrupted);
  if (command.route === undefined) {
    await serveMcp(connection, { input: process.stdin, send: (line) => io.out(`${line}\n`), log: io.log });
  } else if (isWrite(command)) {
    await runWrite(connection, command, parsed, io);
  } else {
    await runRead(connection, command, parsed, io);
  }
}

export async function main(args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  process.stdout.on("error", ({ code }: NodeJS.ErrnoException) => {
    // The reader of a pipe left (`| head`): nobody is waiting for the rest.
    if (code === "EPIPE") {
      process.exit(EXIT.ok);
    }
    io.log(`The result could not be written (${code ?? "unknown"}).`);
    process.exit(EXIT.transient);
  });
  process.stderr.on("error", () => undefined);
  const interruption = new AbortController();
  // Once: a second signal ends the process at once.
  process.once("SIGINT", () => interruption.abort());
  process.once("SIGTERM", () => interruption.abort());

  const io: Io = {
    out: (text) => process.stdout.write(text),
    log: (message) => process.stderr.write(`dotteam: ${safeLines(message)}\n`),
  };
  try {
    await run(args, env, io, interruption.signal);
  } catch (error) {
    if (interruption.signal.aborted && !(error instanceof CliError)) {
      io.log("Interrupted.");
      process.exitCode = EXIT.transient;
      return;
    }
    // An unexpected error's text could hold a value; its name cannot.
    io.log(error instanceof CliError ? error.message : `Unexpected failure (${error instanceof Error ? error.name : "unknown"}).`);
    process.exitCode = error instanceof CliError ? error.exitCode : EXIT.transient;
  }
}
