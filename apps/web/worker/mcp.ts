import { Hono } from "hono";
import type { WorkerEnv } from "./auth";

// Remote MCP endpoint. `worker/index.ts` mounts this sub-app at `MCP_BASE_PATH`
// behind `requireMcpToken`, so every handler has a token principal
// (`authKind: "pat"`, transport `mcp`) and never a cookie session; the token's
// scopes still have to be checked for each tool. Pre-mounted without a route
// by TASK-123; TASK-125 adds the handler. An unmatched path gets the neutral
// `/mcp/*` 404.

export const MCP_BASE_PATH = "/mcp" as const;

export const mcpApp = new Hono<WorkerEnv>();
