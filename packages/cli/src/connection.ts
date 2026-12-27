import { PAT_TOKEN_PATTERN, PAT_TOKEN_PREFIX } from "@dotteam/shared/contracts/integrations";
import { CliError, EXIT } from "./cli-error";

// Where and as whom the CLI calls the API. Both values come from the
// environment only, and one HTTP exchange is the only place the token is used.

const LOOPBACK_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];
/** More than the public `dtp_` + 8 display prefix of a token. */
const TOKEN_LIKE = new RegExp(`${PAT_TOKEN_PREFIX}[A-Za-z0-9_-]{9,}`, "i");

export interface Connection {
  /** Scheme, host and port, without a trailing slash. */
  origin: string;
  token: string;
  timeoutSeconds: number;
  /** Aborted by Ctrl+C or a termination signal. */
  interrupted: AbortSignal;
}

/** Refuses a token in the arguments, where the process list and the shell history would keep it. */
export function refuseTokenArguments(args: readonly string[], env: NodeJS.ProcessEnv): void {
  const token = env.DOTTEAM_TOKEN;
  if (args.some((arg) => TOKEN_LIKE.test(arg) || (token !== undefined && token.length >= 16 && arg.includes(token)))) {
    throw new CliError(
      EXIT.usage,
      "An argument looks like an access token. Set DOTTEAM_TOKEN instead, and revoke that token if it is real.",
    );
  }
}

function readOrigin(value: string | undefined): string {
  if (!value) {
    throw new CliError(EXIT.usage, "Set DOTTEAM_API_URL to the address of dotteam, for example https://dotteam.example.test.");
  }
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || /[?#@]/.test(value) || url.pathname !== "/") {
    throw new CliError(
      EXIT.usage,
      "DOTTEAM_API_URL must be only a scheme, host and port, without credentials, path, query or fragment.",
    );
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname))) {
    throw new CliError(EXIT.usage, "DOTTEAM_API_URL must use https; http is accepted only for localhost, 127.0.0.1 and [::1].");
  }
  return url.origin;
}

export function readConnection(env: NodeJS.ProcessEnv, timeoutSeconds: number, interrupted: AbortSignal): Connection {
  const origin = readOrigin(env.DOTTEAM_API_URL);
  const token = env.DOTTEAM_TOKEN;
  if (!token) {
    throw new CliError(EXIT.auth, "Set DOTTEAM_TOKEN to a personal access token. The owner creates one in dotteam.");
  }
  if (!PAT_TOKEN_PATTERN.test(token)) {
    throw new CliError(EXIT.auth, "DOTTEAM_TOKEN is not a complete personal access token.");
  }
  return { origin, token, timeoutSeconds, interrupted };
}

export interface HttpRequest {
  method: string;
  /** Absolute path with its query. */
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpAnswer {
  status: number;
  retryAfter: string | null;
  /** The body when it is JSON, else `null`: a proxy page or an empty body. */
  json: { text: string; value: unknown } | null;
}

function parseJson(text: string): HttpAnswer["json"] {
  try {
    return { text, value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** One request and its whole answer. `canceled` lets a caller drop this request alone. */
export async function exchange(connection: Connection, request: HttpRequest, canceled?: AbortSignal): Promise<HttpAnswer> {
  const { origin, token, timeoutSeconds, interrupted } = connection;
  const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
  try {
    const response = await fetch(`${origin}${request.path}`, {
      method: request.method,
      headers: {
        Accept: "application/json",
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...request.headers,
        Authorization: `Bearer ${token}`,
      },
      body: request.body,
      // A redirect could carry the token or the body to another place.
      redirect: "manual",
      signal: AbortSignal.any([timeout, interrupted, ...(canceled === undefined ? [] : [canceled])]),
    });
    const isJson = /^application\/json\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "");
    if (!isJson) {
      await response.body?.cancel();
    }
    return {
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      // An answer that repeats the token must not bring it to the terminal or a log.
      json: isJson ? parseJson((await response.text()).replaceAll(token, "[token]")) : null,
    };
  } catch (error) {
    if (interrupted.aborted) {
      throw new CliError(EXIT.transient, "Interrupted.", true);
    }
    if (timeout.aborted) {
      throw new CliError(EXIT.transient, `No answer within ${timeoutSeconds} seconds.`, true);
    }
    // Only a system error code: the error's own text can name the address.
    const code = error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined;
    const detail = typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : "";
    throw new NetworkError(`Cannot reach dotteam${detail}.`);
  }
}

/** The connection failed, so the same request may be sent once more. */
export class NetworkError extends CliError {
  constructor(message: string) {
    super(EXIT.transient, message, true);
  }
}
