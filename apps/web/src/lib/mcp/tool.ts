import type { ApiErrorCode, FieldErrors } from "@dotteam/shared/contracts/common";
import { patRouteAccess, type ApiRoute, type PatScope } from "@dotteam/shared/contracts/integrations";
import type { Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ActorScope } from "../permissions/actor-scope";
import { requestFieldErrors } from "../updates/update-request";

// The shape of one MCP tool (`api.mcp`, TASK-125). A tool names the REST route
// it mirrors and calls that route's service functions; its scope is the
// route's own entry in the shared allowlist (`patRouteAccess`), so a tool can
// never reach further than the same token does over REST.

/** What a tool may use for one request; built by the Worker after the token gate and never kept. */
export interface ToolContext {
  d1: D1Database;
  /** Signs list cursors (`BETTER_AUTH_SECRET`), as the REST lists do. */
  cursorSecret: string | undefined;
  /** The token's member with the role and teams read from D1 for this call; a command re-reads them in its own write. */
  scope: ActorScope;
  /** The `GET /api/v1/me` body of this token. */
  me: () => Promise<object>;
}

export interface ToolFailure {
  ok: false;
  code: ApiErrorCode;
  fieldErrors?: FieldErrors;
  reason?: string;
  /** On `VERSION_CONFLICT`: the version the caller would load now, when they still see the record. */
  currentVersion?: number;
}

export interface ToolSuccess {
  ok: true;
  /** The REST response body. */
  body: object;
  /** The record type the body is about, and its id when the body is about one known record. */
  root: { type: string; id: string | null };
}

export type ToolOutcome = ToolSuccess | ToolFailure;

export interface McpTool {
  name: string;
  description: string;
  route: ApiRoute;
  /** The roles rule of the route's service, when it refuses a role whatever the record. */
  allows?: (scope: ActorScope) => boolean;
  /** `read`, `add` (only creates a record) or `change` (replaces stored values). */
  effect: "read" | "add" | "change";
  /** JSON Schema of the arguments, for `tools/list`. */
  inputSchema: () => Tool["inputSchema"];
  run: (ctx: ToolContext, args: Record<string, unknown>) => Promise<ToolOutcome>;
}

/**
 * The one rule for listing and calling a tool: the token's scopes open its
 * route (a route no token may call is open to nobody) and the member's
 * current role may use it.
 */
export function mayUseTool(tool: McpTool, scopes: readonly PatScope[], scope: ActorScope): boolean {
  const access = patRouteAccess(tool.route);
  return (access === "any" || (access !== null && scopes.includes(access))) && (tool.allows?.(scope) ?? true);
}

export const FORBIDDEN: ToolFailure = { ok: false, code: "FORBIDDEN" };
export const NOT_FOUND: ToolFailure = { ok: false, code: "NOT_FOUND" };

export function invalidFields(fieldErrors: FieldErrors): ToolFailure {
  return { ok: false, code: "VALIDATION_FAILED", fieldErrors };
}

/** Field names and fixed messages only, never a submitted value. */
export function invalidArguments(error: z.ZodError): ToolFailure {
  return invalidFields(requestFieldErrors(error));
}

const ID_MESSAGE = "Use an id of 1 to 128 characters.";
/** An id argument, with the guard's identifier bounds. */
export const idSchema = z.string(ID_MESSAGE).min(1, ID_MESSAGE).max(128, ID_MESSAGE);

/** The advertised arguments: the fields of `schemas` as the caller sends them. */
export function toolInputSchema(...schemas: z.ZodType[]): Tool["inputSchema"] {
  const parts = schemas.map((schema) => z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
  return {
    type: "object",
    properties: Object.assign({}, ...parts.map((part) => part.properties)) as Tool["inputSchema"]["properties"],
    required: parts.flatMap((part) => part.required ?? []),
    additionalProperties: false,
  };
}
