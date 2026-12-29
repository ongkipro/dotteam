import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  workflowListQuerySchema,
  type WorkflowCommandResponse,
  type WorkflowDetailResponse,
  type WorkflowListResponse,
  type WorkflowVersionResponse,
} from "@dotteam/shared/contracts/workflows";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  archiveWorkflow,
  createWorkflow,
  publishWorkflow,
  unarchiveWorkflow,
  updateWorkflow,
  type WorkflowCommand,
  type WorkflowCreateCommand,
  type WorkflowOutcome,
} from "../src/lib/workflows/template-commands";
import {
  WORKFLOW_LIST_RESOURCE,
  WORKFLOW_LIST_SORT,
  listWorkflows,
  readWorkflow,
  readWorkflowVersion,
} from "../src/lib/workflows/template-read";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { withModule, type ModuleRouteHandler } from "./module-gate";
import { readTextKeyedPage } from "./teams";

// Workflow template routes (`api.workflows`, TASK-139, FR-08, AC-10), mounted
// by TASK-137 at `/api/v1` after the member gate. Every handler is wrapped by
// `withModule("workflows", ...)`; none calls `use()`, and none is in
// `PAT_SCOPE_ROUTES`. Then each answers in the order of `KP-R2`: request `422`,
// template `404`. The statements of `template-read.ts` decide what the actor
// reads, and each command is one guarded write (`template-commands.ts`).

export const workflowsApi = new Hono<WorkerEnv>();

export const WORKFLOWS_PATH = "/workflows" as const;
export const WORKFLOW_PATH = "/workflows/:workflowId" as const;
export const WORKFLOW_PUBLISH_PATH = "/workflows/:workflowId/publish" as const;
export const WORKFLOW_ARCHIVE_PATH = "/workflows/:workflowId/archive" as const;
export const WORKFLOW_UNARCHIVE_PATH = "/workflows/:workflowId/unarchive" as const;
export const WORKFLOW_VERSION_PATH = "/workflows/:workflowId/versions/:version" as const;

/** `GET /api/v1/workflows?scopeType&teamId&archived&q&cursor&limit`: the templates the actor reads, by the name they see. */
workflowsApi.get(
  WORKFLOWS_PATH,
  withModule("workflows", async (c) => {
    // `readTextKeyedPage` reads these two; every other field is judged by the strict schema.
    const filters = { ...c.req.query() };
    delete filters.limit;
    delete filters.cursor;
    const parsed = workflowListQuerySchema.safeParse(filters);
    if (!parsed.success) {
      return apiError(c, "VALIDATION_FAILED", { fieldErrors: z.flattenError(parsed.error).fieldErrors as FieldErrors });
    }
    const query = parsed.data;
    const { scopeType, teamId, archived, q } = query;
    const actorId = c.get("principal").user.id;
    const page = await readTextKeyedPage(c, {
      actorId,
      resource: WORKFLOW_LIST_RESOURCE,
      filters: { scopeType, teamId, archived, q: q === undefined ? undefined : normalizeName(q) },
      sort: WORKFLOW_LIST_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listWorkflows(c.env.DB, actorId, query, { after: page.after, fetchLimit: page.page.fetchLimit });
    const listed = await page.page.toPage(rows, ({ position }) => position);
    const body: WorkflowListResponse = { ...listed, items: listed.items.map(({ item }) => item) };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/workflows/:workflowId`: the published version, and the draft for a leader of its scope. */
workflowsApi.get(
  WORKFLOW_PATH,
  withModule("workflows", async (c) => {
    const workflow = await readWorkflow(c.env.DB, c.get("principal").user.id, c.req.param("workflowId") ?? "");
    if (workflow === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: WorkflowDetailResponse = { ok: true, workflow };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/workflows/:workflowId/versions/:version`: one published version; anything but its number is absent. */
workflowsApi.get(
  WORKFLOW_VERSION_PATH,
  withModule("workflows", async (c) => {
    const number = c.req.param("version") ?? "";
    const version = /^[1-9]\d{0,8}$/.test(number)
      ? await readWorkflowVersion(c.env.DB, c.get("principal").user.id, c.req.param("workflowId") ?? "", Number(number))
      : null;
    if (version === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: WorkflowVersionResponse = { ok: true, version };
    return c.json(body, 200);
  }),
);

async function commandOf(c: Context<WorkerEnv>): Promise<WorkflowCreateCommand> {
  return {
    actorId: c.get("principal").user.id,
    transport: "web",
    idempotencyKey: c.req.header("Idempotency-Key"),
    bodyText: await c.req.text(),
  };
}

function outcomeResponse(c: Context<WorkerEnv>, outcome: WorkflowOutcome, status: 200 | 201): Response {
  if (outcome.ok) {
    const body: WorkflowCommandResponse = outcome;
    return c.json(body, status);
  }
  switch (outcome.code) {
    case "VALIDATION_FAILED":
      return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
    case "IDEMPOTENCY_CONFLICT":
    case "TRANSITION_REJECTED":
      return apiError(c, outcome.code, { reason: outcome.reason });
    default:
      return apiError(c, outcome.code);
  }
}

/** `POST /api/v1/workflows` with `{ scope, name, description? }`: `201`, also for a replay. */
workflowsApi.post(
  WORKFLOWS_PATH,
  withModule("workflows", async (c) => outcomeResponse(c, await createWorkflow(c.env.DB, await commandOf(c)), 201)),
);

const templateCommand = (run: (d1: D1Database, command: WorkflowCommand) => Promise<WorkflowOutcome>): ModuleRouteHandler =>
  withModule("workflows", async (c) =>
    outcomeResponse(c, await run(c.env.DB, { ...(await commandOf(c)), workflowId: c.req.param("workflowId") ?? "" }), 200),
  );

/** `PATCH /api/v1/workflows/:workflowId` with `{ name?, description?, draftSteps?, expectedVersion }`. */
workflowsApi.patch(WORKFLOW_PATH, templateCommand(updateWorkflow));

/** `POST /api/v1/workflows/:workflowId/publish` with `{ changeNote?, expectedVersion }`. */
workflowsApi.post(WORKFLOW_PUBLISH_PATH, templateCommand(publishWorkflow));

/** `POST /api/v1/workflows/:workflowId/archive` with `{ expectedVersion }`. */
workflowsApi.post(WORKFLOW_ARCHIVE_PATH, templateCommand(archiveWorkflow));

/** `POST /api/v1/workflows/:workflowId/unarchive` with `{ expectedVersion }`. */
workflowsApi.post(WORKFLOW_UNARCHIVE_PATH, templateCommand(unarchiveWorkflow));
