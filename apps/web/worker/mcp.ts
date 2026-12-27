import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { readDryRun } from "../src/lib/auth/pat-token";
import { createMcpServer } from "../src/lib/mcp/server";
import { apiError, requestIdOf } from "./api-error";
import { handleMe, type WorkerEnv } from "./auth";

// Remote MCP endpoint (`api.mcp`, TASK-125; AC-INT-01, AC-INT-02, AC-INT-07,
// AC-INT-08): stateless JSON-RPC, protocol revision 2026-07-28 only.
// `worker/index.ts` mounts this sub-app at `MCP_BASE_PATH` behind
// `requireMcpToken`, so the handler has a token principal (`authKind: "pat"`,
// transport `mcp`), re-read from D1 for this request, and never a cookie
// session. No session, no GET stream and no subscription: each POST is
// answered on its own. An unmatched path gets the neutral `/mcp/*` 404.

export const MCP_BASE_PATH = "/mcp" as const;

/** Checked before the body is parsed; a larger one is `413`. */
const MCP_BODY_MAX_BYTES = 1024 * 1024;

export const mcpApp = new Hono<WorkerEnv>();

// `all`, so the SDK answers 405 to any method but POST.
mcpApp.all("/", async (c) => {
  const principal = c.get("principal");
  if (principal.authKind !== "pat") {
    return apiError(c, "FORBIDDEN");
  }
  // No tool has a dry run, and a flag is never silently ignored (`B05-L1-06`).
  const dryRun = readDryRun(new URL(c.req.url).searchParams, c.req.raw.headers, null);
  if (dryRun.kind === "refused") {
    return apiError(c, "VALIDATION_FAILED", {
      fieldErrors: { [dryRun.field]: ["This endpoint has no dry run."] },
      reason: dryRun.reason,
    });
  }
  // The name only: an error message can carry stored or submitted text.
  const logError = (label: string, error: unknown) =>
    console.error(label, requestIdOf(c), error instanceof Error ? error.name : "unknown error");
  const handler = createMcpHandler(
    () =>
      createMcpServer({
        d1: c.env.DB,
        cursorSecret: c.env.BETTER_AUTH_SECRET,
        actorId: principal.user.id,
        scopes: principal.pat.scopes,
        me: () => handleMe(c).json(),
        errorBody: (code, details) => apiError(c, code, details).json(),
        logFailure: (error) => logError("mcp tool failed", error),
      }),
    {
      legacy: "reject",
      maxRequestBodySize: MCP_BODY_MAX_BYTES,
      maxSubscriptions: 0,
      onerror: (error) => logError("mcp request refused", error),
    },
  );
  return handler.fetch(c.req.raw);
});
