import { parseArgs } from "node:util";
import { DRY_RUN_ROUTES } from "@dotteam/shared/contracts/integrations";
import { CliError, EXIT } from "./cli-error";
import { COMMANDS, type Command, type Option, type RestCommand } from "./commands";
import { OUTPUT_FORMATS, type OutputFormat } from "./output";

// Turns the arguments into one command and its values, and writes `--help`
// from the same table. A refusal never repeats what was typed: a mistyped
// argument can be a secret.

const TIMEOUT_SECONDS_DEFAULT = 30;
const TIMEOUT_SECONDS_MAX = 300;
/** What the server accepts (`guarded-mutation.ts`). */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const PATH_ID_MAX_LENGTH = 128;

type HelpOption = Pick<Option, "help" | "value" | "required">;

export type Values = Readonly<Record<string, unknown>>;

export interface Invocation {
  command: Command;
  timeoutSeconds: number;
  format: OutputFormat;
  dryRun: boolean;
  idempotencyKey?: string;
  path: Readonly<Record<string, string>>;
  query: Values;
  body: Values;
}

export type Parsed = { help: string } | Invocation;

export function isWrite(command: Command): command is RestCommand {
  return command.route !== undefined && !command.route.startsWith("GET ");
}

export function hasDryRun(command: Command): boolean {
  return (DRY_RUN_ROUTES as readonly (string | undefined)[]).includes(command.route);
}

/** The options every command of a kind has, next to its own. */
function commonOptions(command: Command): Record<string, HelpOption> {
  return {
    ...(command.route === undefined
      ? {}
      : {
          format: { value: OUTPUT_FORMATS.join("|"), help: "Output format (default table)" },
          json: { help: "Same as --format json" },
        }),
    ...(hasDryRun(command) ? { "dry-run": { help: "Check the change on the server without writing it" } } : {}),
    ...(isWrite(command) ? { "idempotency-key": { value: "key", help: "Key of an earlier attempt, to retry it safely" } } : {}),
    timeout: { value: "seconds", help: `Longest wait for an answer, 1 to ${TIMEOUT_SECONDS_MAX} (default ${TIMEOUT_SECONDS_DEFAULT})` },
    help: { help: "Show this help" },
  };
}

function columns(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}\n`).join("");
}

export function generalHelp(): string {
  return `Usage: dotteam <command> [options]

Commands:
${columns(COMMANDS.map(({ name, summary }) => [name, summary]))}
Run "dotteam <command> --help" for the options of a command.

Environment:
${columns([
  ["DOTTEAM_API_URL", "Address of dotteam; https, or http on this computer"],
  ["DOTTEAM_TOKEN", "Personal access token; never pass it as an argument"],
])}
Exit codes:
${columns([
  ["0", "Success"],
  ["1", "No usable answer: network, timeout, interruption, rate limit or server error"],
  ["2", "Wrong arguments or settings, or an invalid request"],
  ["3", "The token is missing, refused or lacks access"],
  ["4", "Record not found, or a version or idempotency conflict"],
])}`;
}

function commandHelp(command: Command): string {
  const options: Record<string, HelpOption> = { ...command.options, ...commonOptions(command) };
  return `Usage: dotteam ${command.name}${command.argument ? ` <${command.argument.value}>` : ""} [options]

${command.summary}.

Options:
${columns(
  Object.entries(options).map(([name, { value, help, required }]) => [
    `--${name}${value === undefined ? "" : ` <${value}>`}`,
    `${help}${required ? " (required)" : ""}`,
  ]),
)}`;
}

function usageError(command: Command, message: string): CliError {
  return new CliError(EXIT.usage, `${message}\nRun "dotteam ${command.name} --help" for the options.`);
}

function parseOptions(command: Command, args: string[]) {
  const own = Object.entries(command.options).map(([name, option]) => [name, option.value === undefined, option.kind === "list"] as const);
  const common = Object.entries(commonOptions(command)).map(([name, option]) => [name, option.value === undefined, false] as const);
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: Object.fromEntries(
        [...own, ...common].map(([name, isFlag, multiple]) => [name, { type: isFlag ? "boolean" : "string", multiple } as const]),
      ),
    });
  } catch {
    // The parser's own message quotes the argument.
    throw usageError(command, "An option is unknown or its value is missing. Write --option=value when a value starts with a dash.");
  }
}

function integer(command: Command, name: string, value: string): number {
  const number = /^\d{1,15}$/.test(value) ? Number(value) : NaN;
  if (Number.isNaN(number)) {
    throw usageError(command, `--${name}: Use a whole number.`);
  }
  return number;
}

function pathId(command: Command, label: string, value: string): string {
  // `.` and `..` would be resolved as path segments and reach another route.
  if (value === "" || value.length > PATH_ID_MAX_LENGTH || value === "." || value === "..") {
    throw usageError(command, `${label}: Use the id of a record.`);
  }
  return value;
}

export function parseCommandLine(args: readonly string[]): Parsed {
  const command = COMMANDS.find(({ name }) => name.split(" ").every((word, at) => args[at] === word));
  if (command === undefined) {
    if (args.includes("--help")) {
      return { help: generalHelp() };
    }
    throw new CliError(EXIT.usage, `${args.length === 0 ? "Choose a command." : "Unknown command."}\nRun "dotteam --help" for the commands.`);
  }
  const { values, positionals } = parseOptions(command, args.slice(command.name.split(" ").length));
  if (values.help) {
    return { help: commandHelp(command) };
  }

  const { argument } = command;
  if (positionals.length !== (argument ? 1 : 0)) {
    throw usageError(command, argument ? `Give exactly one <${argument.value}>.` : "This command takes only options.");
  }
  const path: Record<string, string> = {};
  if (argument) {
    path[argument.field] = pathId(command, `<${argument.value}>`, positionals[0] ?? "");
  }
  const query: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};
  for (const [name, option] of Object.entries(command.options)) {
    const value = values[name] ?? option.default;
    if (value === undefined) {
      if (option.required) {
        throw usageError(command, `--${name} is required.`);
      }
    } else if (option.in === "path") {
      path[option.field] = pathId(command, `--${name}`, String(value));
    } else if (option.in !== "flag") {
      (option.in === "query" ? query : body)[option.field] =
        option.kind === "integer" ? integer(command, name, String(value)) : value;
    }
  }

  const dryRun = values["dry-run"] === true;
  if (dryRun && command.route !== undefined && command.currentVersion !== undefined && body.expectedVersion === undefined) {
    throw usageError(
      command,
      `--dry-run needs --expected-version <n>, the version the change is based on. "dotteam ${command.currentVersion.shownBy}" shows it.`,
    );
  }

  const format = values.format ?? (values.json ? "json" : "table");
  if (!(OUTPUT_FORMATS as readonly unknown[]).includes(format) || (values.json && format !== "json")) {
    throw usageError(command, `--format: Use one of ${OUTPUT_FORMATS.join(", ")}.`);
  }
  const idempotencyKey = values["idempotency-key"] as string | undefined;
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw usageError(command, "--idempotency-key: Use 1 to 128 letters, digits, dots, underscores, colons or dashes.");
  }
  const timeoutSeconds =
    values.timeout === undefined ? TIMEOUT_SECONDS_DEFAULT : integer(command, "timeout", String(values.timeout));
  if (timeoutSeconds < 1 || timeoutSeconds > TIMEOUT_SECONDS_MAX) {
    throw usageError(command, `--timeout: Use 1 to ${TIMEOUT_SECONDS_MAX} seconds.`);
  }
  return {
    command,
    timeoutSeconds,
    format: format as OutputFormat,
    dryRun,
    idempotencyKey,
    path,
    query,
    body,
  };
}

/** Checks the values against the command's shared contract before anything is sent. */
export function checkRequest(command: RestCommand, values: Values): void {
  const checked = command.request?.safeParse(values);
  if (checked === undefined || checked.success) {
    return;
  }
  const lines = checked.error.issues.map(({ path: [field], message }) => {
    const name = Object.entries(command.options).find(([, option]) => option.field === field)?.[0];
    return `${name === undefined ? "" : `--${name}: `}${message}`;
  });
  throw usageError(command, lines.join("\n"));
}
