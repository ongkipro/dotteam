import { normalizeName, type FieldErrors } from "@dotteam/shared/contracts/common";
import {
  TASK_AUDIENCE_TOO_LARGE_MESSAGE,
  taskAudienceQuerySchema,
  type TaskAudienceResponse,
} from "@dotteam/shared/contracts/conversations";
import {
  TASK_ID_MAX_LENGTH,
  canonicalTaskStatuses,
  taskListFiltersQuerySchema,
  type ProjectDependencyListResponse,
  type ProjectPeopleResponse,
  type TaskActivityResponse,
  type TaskCommandResponse,
  type TaskDetailResponse,
  type TaskItemCommandResponse,
  type TaskListResponse,
} from "@dotteam/shared/contracts/tasks";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { readPageRequest } from "../src/lib/api/page-request";
import { readConversationFlags } from "../src/lib/conversations/conversation-flags";
import { readTaskAudience, readTaskSource } from "../src/lib/conversations/task-source";
import { runCommand } from "../src/lib/integrations/dry-run";
import {
  createChecklistItem,
  deleteChecklistItem,
  updateChecklistItem,
} from "../src/lib/tasks/task-checklist";
import {
  assignTask,
  createTask,
  updateTask,
  type TaskCommandOutcome,
} from "../src/lib/tasks/task-commands";
import { createTaskDependency, deleteTaskDependency } from "../src/lib/tasks/task-dependency-commands";
import {
  PROJECT_DEPENDENCY_RESOURCE,
  PROJECT_DEPENDENCY_SORT,
  listProjectDependencies,
} from "../src/lib/tasks/task-dependency-read";
import { acceptTaskEvidence, addTaskEvidence, withdrawTaskEvidence } from "../src/lib/tasks/task-evidence";
import type { TaskFlowOutcome } from "../src/lib/tasks/task-flow-command";
import {
  PROJECT_PEOPLE_RESOURCE,
  PROJECT_PEOPLE_SORT,
  TASK_ACTIVITY_RESOURCE,
  TASK_ACTIVITY_SORT,
  TASK_LIST_RESOURCE,
  TASK_LIST_SORT,
  findTaskDetail,
  listProjectPeople,
  listProjectTasks,
  listTaskActivity,
  taskListAfter,
  taskListSortValue,
  type TaskListFilters,
} from "../src/lib/tasks/task-read";
import { transitionTaskCommand } from "../src/lib/tasks/task-transition";
import { apiError } from "./api-error";
import type { WorkerEnv } from "./auth";
import { whileFlagOn } from "./conversations";
import { readTextKeyedPage, withActorScope } from "./teams";

// Task routes (`api.tasks`): TASK-060 create, edit, assignment and reads;
// TASK-063 transitions, evidence and checklist; TASK-129 evidence acceptance; TASK-083 finish-to-start
// dependencies (project list, leader create and delete); TASK-115 the audience
// and the source message of a task, both behind `taskLinking` and closed to tokens.
// Pre-mounted by TASK-057 so each API lane edits only this file:
// `worker/index.ts` mounts this sub-app at `/api/v1` after the session and
// active-member gate, so every route registered here is gated and its path
// is relative to `/api/v1` (for example `/tasks/:taskId`). Register routes at
// module top level; `app.route` copies them when `worker/index.ts` loads. An
// unmatched path falls through to the TASK-035 `/api/*` 404 envelope.
// Each request re-reads the actor scope from D1 (TASK-050); reads apply the
// shared visibility predicate (hidden = absent 404) and writes go through the
// TASK-057 guarded create or update. Unexpected errors reach `app.onError` (503).
export const tasksApi = new Hono<WorkerEnv>();

export const PROJECT_TASKS_PATH = "/projects/:projectId/tasks" as const;
export const PROJECT_PEOPLE_PATH = "/projects/:projectId/people" as const;
export const TASK_PATH = "/tasks/:taskId" as const;
export const TASK_ASSIGNEE_PATH = "/tasks/:taskId/assignee" as const;
export const TASK_ACTIVITY_PATH = "/tasks/:taskId/activity" as const;
export const TASK_TRANSITIONS_PATH = "/tasks/:taskId/transitions" as const;
export const TASK_EVIDENCE_PATH = "/tasks/:taskId/evidence" as const;
export const TASK_EVIDENCE_WITHDRAW_PATH = "/tasks/:taskId/evidence/:evidenceId/withdraw" as const;
export const TASK_EVIDENCE_ACCEPT_PATH = "/tasks/:taskId/evidence/:evidenceId/accept" as const;
export const TASK_CHECKLIST_PATH = "/tasks/:taskId/checklist" as const;
export const TASK_CHECKLIST_ITEM_PATH = "/tasks/:taskId/checklist/:itemId" as const;
export const PROJECT_DEPENDENCIES_PATH = "/projects/:projectId/dependencies" as const;
export const TASK_DEPENDENCIES_PATH = "/tasks/:taskId/dependencies" as const;
export const TASK_AUDIENCE_PATH = "/projects/:projectId/task-audience" as const;
export const TASK_SOURCE_PATH = "/tasks/:taskId/source" as const;
export const TASK_DEPENDENCY_PATH = "/tasks/:taskId/dependencies/:dependencyId" as const;

const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** A path id the guard could store (1-128 characters); anything else names no row. */
function pathId(c: Context<WorkerEnv>, name: string): string | null {
  const value = c.req.param(name) ?? "";
  return value.length > 0 && value.length <= TASK_ID_MAX_LENGTH ? value : null;
}

function commandResponse(c: Context<WorkerEnv>, outcome: TaskCommandOutcome, status: 200 | 201): Response {
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors, reason: outcome.reason });
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  const body: TaskCommandResponse = {
    ok: true,
    task: outcome.task,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  // A replay answers exactly like the original command.
  return c.json(body, status);
}

function commandBase(c: Context<WorkerEnv>, bodyText: string) {
  return {
    actorId: c.get("principal").user.id,
    transport: c.get("principal").transport,
    idempotencyKey: c.req.header(IDEMPOTENCY_KEY_HEADER),
    bodyText,
  };
}

/**
 * `POST /api/v1/projects/:projectId/tasks` with an `Idempotency-Key` header; has a dry run.
 * A web session may add `sourceMessageId` and `audienceRevision` while `taskLinking` is on.
 */
tasksApi.post(PROJECT_TASKS_PATH, async (c) => {
  const command = {
    ...commandBase(c, await c.req.text()),
    projectId: c.req.param("projectId"),
    taskLinking: readConversationFlags(c.env.HYBRID_MESSAGES).has("taskLinking"),
  };
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    createTask(d1, command),
  );
  return "dryRun" in result ? c.json(result.dryRun, 200) : commandResponse(c, result.outcome, 201);
});

/** `GET /api/v1/projects/:projectId/task-audience?sourceMessageId`: counts and a digest, never a member list. */
tasksApi.get(
  TASK_AUDIENCE_PATH,
  whileFlagOn("taskLinking", async (c) => {
    const query = taskAudienceQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return apiError(c, "VALIDATION_FAILED", {
        fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
      });
    }
    const audience = await readTaskAudience(
      c.env.DB,
      c.get("principal").user.id,
      c.req.param("projectId") ?? "",
      query.data.sourceMessageId,
    );
    if (audience === null) {
      return apiError(c, "NOT_FOUND");
    }
    if (!audience.ok) {
      return apiError(c, "VALIDATION_FAILED", { fieldErrors: { sourceMessageId: [TASK_AUDIENCE_TOO_LARGE_MESSAGE] } });
    }
    const body: TaskAudienceResponse = {
      ok: true,
      project: audience.project,
      projectViewerCount: audience.snapshot.projectViewerIds.length,
      source: audience.source,
      sourceMemberCount: audience.snapshot.sourceMemberIds.length,
      audienceRevision: audience.revision,
    };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/tasks/:taskId/source`: a link without text, or `null` alike for no source and one out of reach. */
tasksApi.get(
  TASK_SOURCE_PATH,
  whileFlagOn("taskLinking", async (c) => {
    const source = await readTaskSource(c.env.DB, c.get("principal").user.id, c.req.param("taskId") ?? "");
    return source === null ? apiError(c, "NOT_FOUND") : c.json(source, 200);
  }),
);

/** `PATCH /api/v1/tasks/:taskId` with `{ expectedVersion, …fields }`; has a dry run. */
tasksApi.patch(TASK_PATH, async (c) => {
  const command = { ...commandBase(c, await c.req.text()), taskId: c.req.param("taskId") };
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    updateTask(d1, command),
  );
  return "dryRun" in result ? c.json(result.dryRun, 200) : commandResponse(c, result.outcome, 200);
});

/** `PUT /api/v1/tasks/:taskId/assignee` with `{ assigneeUserId, expectedVersion }`. */
tasksApi.put(TASK_ASSIGNEE_PATH, async (c) => {
  const outcome = await assignTask(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
  });
  return commandResponse(c, outcome, 200);
});

/** `GET /api/v1/projects/:projectId/tasks?status&assigneeUserId&priority&q&cursor&limit`. */
tasksApi.get(
  PROJECT_TASKS_PATH,
  withActorScope(async (c, db, scope) => {
    const projectId = pathId(c, "projectId");
    if (projectId === null) {
      return apiError(c, "NOT_FOUND");
    }
    const query = taskListFiltersQuerySchema.safeParse({
      status: c.req.queries("status"),
      assigneeUserId: c.req.query("assigneeUserId"),
      priority: c.req.query("priority"),
      q: c.req.query("q"),
    });
    if (!query.success) {
      return apiError(c, "VALIDATION_FAILED", {
        fieldErrors: z.flattenError(query.error).fieldErrors as FieldErrors,
      });
    }
    const { status, assigneeUserId, priority, q } = query.data;
    const normalizedQ = q === undefined ? "" : normalizeName(q);
    const statuses = canonicalTaskStatuses(status ?? []);
    const filters: TaskListFilters = {
      status: statuses.length === 0 ? undefined : statuses,
      assigneeUserId,
      priority,
      q: normalizedQ === "" ? undefined : normalizedQ,
    };

    const page = await readPageRequest(
      c.env.BETTER_AUTH_SECRET,
      { limit: c.req.query("limit"), cursor: c.req.query("cursor") },
      {
        actorId: scope.userId,
        resource: TASK_LIST_RESOURCE,
        filters: { projectId, ...filters },
        sort: TASK_LIST_SORT,
      },
    );
    if (!page.ok) {
      return page.code === "VALIDATION_FAILED"
        ? apiError(c, page.code, { fieldErrors: page.fieldErrors })
        : apiError(c, page.code);
    }
    const { after, fetchLimit } = page.page;
    const afterRow = after === null ? null : taskListAfter(after);
    // A signed task cursor always carries the `[priority, dueDate]` tuple of its row.
    if (after !== null && afterRow === null) {
      throw new Error("task list cursor without a sort tuple");
    }
    const rows = await listProjectTasks(db, scope, projectId, filters, { after: afterRow, fetchLimit });
    if (rows === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: TaskListResponse = await page.page.toPage(rows, (row) => ({
      sortValue: taskListSortValue(row),
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/projects/:projectId/people?cursor&limit`: names only, never an email. */
tasksApi.get(
  PROJECT_PEOPLE_PATH,
  withActorScope(async (c, db, scope) => {
    const projectId = pathId(c, "projectId");
    if (projectId === null) {
      return apiError(c, "NOT_FOUND");
    }
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: PROJECT_PEOPLE_RESOURCE,
      filters: { projectId },
      sort: PROJECT_PEOPLE_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listProjectPeople(db, scope, projectId, {
      after: page.after,
      fetchLimit: page.page.fetchLimit,
    });
    if (rows === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: ProjectPeopleResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.name,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/tasks/:taskId`: hidden and absent tasks are the same 404. */
tasksApi.get(
  TASK_PATH,
  withActorScope(async (c, db, scope) => {
    const taskId = pathId(c, "taskId");
    const found = taskId === null ? null : await findTaskDetail(db, scope, taskId);
    if (found === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: TaskDetailResponse = { ok: true, task: found };
    return c.json(body, 200);
  }),
);

/** `GET /api/v1/tasks/:taskId/activity?cursor&limit`: newest first. */
tasksApi.get(
  TASK_ACTIVITY_PATH,
  withActorScope(async (c, db, scope) => {
    const taskId = pathId(c, "taskId");
    if (taskId === null) {
      return apiError(c, "NOT_FOUND");
    }
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: TASK_ACTIVITY_RESOURCE,
      filters: { taskId },
      sort: TASK_ACTIVITY_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listTaskActivity(db, scope, taskId, {
      after: page.after,
      fetchLimit: page.page.fetchLimit,
    });
    if (rows === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: TaskActivityResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.createdAt,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/**
 * Answers a TASK-063 task-flow command: a write of the task itself as
 * `TaskCommandResponse`, a write of an evidence or checklist row as
 * `TaskItemCommandResponse`. A replay answers exactly like the original.
 */
function flowResponse(c: Context<WorkerEnv>, outcome: TaskFlowOutcome, status: 200 | 201): Response {
  if (!outcome.ok) {
    switch (outcome.code) {
      case "VALIDATION_FAILED":
        return apiError(c, outcome.code, { fieldErrors: outcome.fieldErrors });
      case "TRANSITION_REJECTED":
      case "IDEMPOTENCY_CONFLICT":
        return apiError(c, outcome.code, { reason: outcome.reason });
      default:
        return apiError(c, outcome.code);
    }
  }
  if (outcome.itemId === null) {
    const body: TaskCommandResponse = {
      ok: true,
      task: outcome.task,
      version: outcome.version,
      mutationId: outcome.mutationId,
    };
    return c.json(body, status);
  }
  const body: TaskItemCommandResponse = {
    ok: true,
    task: outcome.task,
    itemId: outcome.itemId,
    version: outcome.version,
    mutationId: outcome.mutationId,
  };
  return c.json(body, status);
}

/** `POST /api/v1/tasks/:taskId/transitions` with `{ to, reason?, expectedVersion }`; has a dry run. */
tasksApi.post(TASK_TRANSITIONS_PATH, async (c) => {
  const command = { ...commandBase(c, await c.req.text()), taskId: c.req.param("taskId") };
  const result = await runCommand(c.env.DB, c.get("dryRun"), (d1) =>
    transitionTaskCommand(d1, command),
  );
  return "dryRun" in result ? c.json(result.dryRun, 200) : flowResponse(c, result.outcome, 200);
});

/** `POST /api/v1/tasks/:taskId/evidence` with an external URL or an own file revision. */
tasksApi.post(TASK_EVIDENCE_PATH, async (c) => {
  const outcome = await addTaskEvidence(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
  });
  return flowResponse(c, outcome, 201);
});

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw` with `{ expectedVersion }`. */
tasksApi.post(TASK_EVIDENCE_WITHDRAW_PATH, async (c) => {
  const outcome = await withdrawTaskEvidence(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
    evidenceId: c.req.param("evidenceId"),
  });
  return flowResponse(c, outcome, 200);
});

/** `POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept` with `{ expectedVersion }`; never for a token. */
tasksApi.post(TASK_EVIDENCE_ACCEPT_PATH, async (c) => {
  const outcome = await acceptTaskEvidence(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
    evidenceId: c.req.param("evidenceId"),
  });
  return flowResponse(c, outcome, 200);
});

/** `POST /api/v1/tasks/:taskId/checklist` with `{ label, required?, position? }` (leaders). */
tasksApi.post(TASK_CHECKLIST_PATH, async (c) => {
  const outcome = await createChecklistItem(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
  });
  return flowResponse(c, outcome, 201);
});

/** `PATCH /api/v1/tasks/:taskId/checklist/:itemId` with `{ expectedVersion, …changes }`. */
tasksApi.patch(TASK_CHECKLIST_ITEM_PATH, async (c) => {
  const outcome = await updateChecklistItem(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
    itemId: c.req.param("itemId"),
  });
  return flowResponse(c, outcome, 200);
});

/** `DELETE /api/v1/tasks/:taskId/checklist/:itemId` with the TASK's `{ expectedVersion }` (leaders). */
tasksApi.delete(TASK_CHECKLIST_ITEM_PATH, async (c) => {
  const outcome = await deleteChecklistItem(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
    itemId: c.req.param("itemId"),
  });
  return flowResponse(c, outcome, 200);
});

/** `GET /api/v1/projects/:projectId/dependencies?cursor&limit`: oldest link first. */
tasksApi.get(
  PROJECT_DEPENDENCIES_PATH,
  withActorScope(async (c, db, scope) => {
    const projectId = pathId(c, "projectId");
    if (projectId === null) {
      return apiError(c, "NOT_FOUND");
    }
    const page = await readTextKeyedPage(c, {
      actorId: scope.userId,
      resource: PROJECT_DEPENDENCY_RESOURCE,
      filters: { projectId },
      sort: PROJECT_DEPENDENCY_SORT,
    });
    if (!page.ok) {
      return page.response;
    }
    const rows = await listProjectDependencies(db, scope, projectId, {
      after: page.after,
      fetchLimit: page.page.fetchLimit,
    });
    if (rows === null) {
      return apiError(c, "NOT_FOUND");
    }
    const body: ProjectDependencyListResponse = await page.page.toPage(rows, (row) => ({
      sortValue: row.createdAt,
      id: row.id,
    }));
    return c.json(body, 200);
  }),
);

/** `POST /api/v1/tasks/:taskId/dependencies` with `{ predecessorTaskId, expectedVersion }` (leaders). */
tasksApi.post(TASK_DEPENDENCIES_PATH, async (c) => {
  const outcome = await createTaskDependency(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
  });
  return flowResponse(c, outcome, 201);
});

/** `DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId` with the successor's `{ expectedVersion }` (leaders). */
tasksApi.delete(TASK_DEPENDENCY_PATH, async (c) => {
  const outcome = await deleteTaskDependency(c.env.DB, {
    ...commandBase(c, await c.req.text()),
    taskId: c.req.param("taskId"),
    dependencyId: c.req.param("dependencyId"),
  });
  return flowResponse(c, outcome, 200);
});
